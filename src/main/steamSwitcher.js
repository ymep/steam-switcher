'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { parseVdf, stringifyVdf, getKey, findKey, setKey } = require('./vdf');
const { findSteamExe, readRegistryValue } = require('./steamLocator');
const { normalizeSteamId } = require('./sda');
const { hasSteamToken, writeSteamToken, ensureConfigAccount } = require('./steamLogin');
const { canObtainRefreshToken, isUsableRefreshToken, obtainSteamRefreshToken } = require('./steamToken');

const STEAM_REG_KEY = 'HKCU\\Software\\Valve\\Steam';

function registryDisabled() {
  return process.env.STEAM_SWITCHER_NO_REGISTRY === '1' || process.platform !== 'win32';
}

function readRegistryAutoLoginUser() {
  if (registryDisabled()) return '';
  return readRegistryValue(STEAM_REG_KEY, 'AutoLoginUser');
}

function writeRegistryAutoLoginUser(login) {
  if (registryDisabled()) return true;
  const value = String(login || '').trim();
  if (!value) return false;
  try {
    execFileSync('reg', ['add', STEAM_REG_KEY, '/v', 'AutoLoginUser', '/t', 'REG_SZ', '/d', value, '/f'], {
      timeout: 5000,
      windowsHide: true,
      stdio: 'ignore',
    });
    // Steam учитывает сохранённый вход только при RememberPassword=1 в реестре.
    try {
      execFileSync('reg', ['add', STEAM_REG_KEY, '/v', 'RememberPassword', '/t', 'REG_DWORD', '/d', '1', '/f'], {
        timeout: 5000,
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch { /* не критично */ }
    return true;
  } catch {
    return false;
  }
}

function readSteamProcesses() {
  // Изоляция для e2e/портативных тестов: не сканировать реальные процессы Steam.
  if (process.env.STEAM_SWITCHER_NO_PROCESS_SCAN === '1') return [];
  if (process.platform !== 'win32') {
    try {
      const out = execFileSync('pgrep', ['-x', 'steam'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      return out.trim() ? out.trim().split(/\r?\n/) : [];
    } catch {
      return [];
    }
  }
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq steam.exe', '/NH', '/FO', 'CSV'], {
      encoding: 'latin1', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split(/\r?\n/).filter((line) => /"steam\.exe"/i.test(line));
  } catch {
    return [];
  }
}

function isSteamRunning() {
  return readSteamProcesses().length > 0;
}

function formatBackupStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function createBackup(backupRoot, loginUsersFile, meta = {}) {
  if (!backupRoot) return null;
  fs.mkdirSync(backupRoot, { recursive: true });
  let stamp = formatBackupStamp();
  let dir = path.join(backupRoot, `switch-${stamp}`);
  if (fs.existsSync(dir)) dir = path.join(backupRoot, `switch-${stamp}-${Date.now() % 100000}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(loginUsersFile, path.join(dir, 'loginusers.vdf'));
  const manifest = {
    createdAt: new Date().toISOString(),
    targetLogin: meta.targetLogin || '',
    source: meta.steamDir || '',
    files: ['loginusers.vdf'],
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return dir;
}

function pruneBackups(backupRoot, keep = 20) {
  try {
    const entries = fs.readdirSync(backupRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('switch-'))
      .map((entry) => ({ name: entry.name, full: path.join(backupRoot, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    while (entries.length > keep) {
      const item = entries.shift();
      fs.rmSync(item.full, { recursive: true, force: true });
    }
  } catch {
    // очистка не критична
  }
}

function atomicWrite(file, content) {
  const tmp = `${file}.switcher.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.copyFileSync(tmp, file);
      fs.unlinkSync(tmp);
    } catch {
      throw err;
    }
  }
}

function findUsersRoot(root) {
  const key = findKey(root, 'users');
  if (key) {
    if (!root[key] || typeof root[key] !== 'object') root[key] = {};
    return root[key];
  }
  root.users = {};
  return root.users;
}

function findEntryByAccount(users, account) {
  const login = String(account.login || '').trim().toLowerCase();
  const idInfo = normalizeSteamId(account.steamId64 || account.accountId);

  if (login) {
    for (const [steamId, info] of Object.entries(users)) {
      if (!info || typeof info !== 'object') continue;
      const accountName = String(getKey(info, 'AccountName', '') || '').trim().toLowerCase();
      if (accountName === login) return { steamId, info };
    }
  }
  if (idInfo) {
    const info = users[idInfo.steamId64];
    if (info && typeof info === 'object') return { steamId: idInfo.steamId64, info };
  }
  return null;
}

function findCurrentAutoLogin(users) {
  let current = null;
  let bestTime = -1;
  for (const [steamId, info] of Object.entries(users)) {
    if (!info || typeof info !== 'object') continue;
    if (String(getKey(info, 'AutoLogin', '0')) !== '1') continue;
    const login = String(getKey(info, 'AccountName', '') || '');
    const time = Number.parseInt(getKey(info, 'timestamp', '0'), 10) || 0;
    if (login && time >= bestTime) {
      bestTime = time;
      current = { steamId, login, time };
    }
  }
  return current;
}

function defaultDeps() {
  return {
    isRunning: isSteamRunning,
    shutdown: (exe, cwd) => {
      const child = spawn(exe, ['-shutdown'], { cwd, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
    },
    launch: (exe, args, cwd) => {
      try {
        const child = spawn(exe, args, { cwd, detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => {});
        child.unref();
      } catch (err) {
        const error = new Error(`Не удалось запустить Steam: ${err.message}`);
        error.code = 'STEAM_LAUNCH_FAILED';
        throw error;
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    shutdownTimeoutMs: 15000,
    pollMs: 500,
    getAutoLoginUser: readRegistryAutoLoginUser,
    setAutoLoginUser: writeRegistryAutoLoginUser,
    hasStoredToken: (login) => hasSteamToken(login),
    writeToken: (login, token) => writeSteamToken(login, token),
    ensureConfigAccount: (dir, login, steamId64) => ensureConfigAccount(dir, login, steamId64),
    obtainRefreshToken: async (account) => {
      if (process.env.STEAM_SWITCHER_NO_TOKEN_FETCH === '1') {
        const error = new Error('Получение токена входа отключено в тестовом режиме');
        error.code = 'TOKEN_FETCH_DISABLED';
        throw error;
      }
      return obtainSteamRefreshToken(account);
    },
  };
}

function sameAccountByIdentity(target, candidate) {
  if (!target || !candidate) return false;
  const aId = normalizeSteamId(target.steamId64 || target.accountId || target.steamId);
  const bId = normalizeSteamId(candidate.steamId64 || candidate.accountId || candidate.steamId);
  if (aId && bId && aId.steamId64 === bId.steamId64) return true;
  const aLogin = String(target.login || '').trim().toLowerCase();
  const bLogin = String(candidate.login || '').trim().toLowerCase();
  return Boolean(aLogin && bLogin && aLogin === bLogin);
}

/**
 * Готовит loginusers.vdf к переключению (чистая файловая часть).
 * Если allowWithoutEntry=true и SteamID неизвестен, файл не изменяется:
 * вход выполняется через `steam.exe -login <login> <password>`.
 */
function planLoginUsersSwitch({ usersRoot, account, nowMs = Date.now(), allowWithoutEntry = false, rememberTarget = false }) {
  const users = findUsersRoot(usersRoot);
  const login = String(account.login || '').trim();
  const match = findEntryByAccount(users, account);
  const idInfo = normalizeSteamId(account.steamId64 || account.accountId);

  let steamId = match ? match.steamId : (idInfo ? idInfo.steamId64 : '');
  let entry = match ? match.info : null;
  let created = false;

  if (!steamId) {
    if (allowWithoutEntry) {
      return {
        steamId: '',
        login,
        created: false,
        changed: false,
        needsUserEdit: false,
        hasSavedSession: false,
        entry: null,
      };
    }
    const error = new Error('Аккаунт ещё не входил в Steam на этом компьютере. Укажите SteamID (account_id) или сначала войдите в него вручную.');
    error.code = 'UNKNOWN_STEAM_ID';
    throw error;
  }

  if (!entry) {
    if (!login) {
      const error = new Error('У аккаунта не указан логин Steam');
      error.code = 'LOGIN_REQUIRED';
      throw error;
    }
    entry = {};
    users[steamId] = entry;
    created = true;
  }

  // Для существующей записи сохраняем исходное написание логина (например, beta, а не BETA).
  if (!getKey(entry, 'AccountName', '')) setKey(entry, 'AccountName', login);
  if (account.accountUsername && !getKey(entry, 'PersonaName', '')) {
    setKey(entry, 'PersonaName', String(account.accountUsername));
  }
  if (created) {
    if (!findKey(entry, 'RememberPassword')) setKey(entry, 'RememberPassword', '0');
    if (!findKey(entry, 'WantsOfflineMode')) setKey(entry, 'WantsOfflineMode', '0');
    if (!findKey(entry, 'SkipOfflineModeWarning')) setKey(entry, 'SkipOfflineModeWarning', '0');
  }
  if (!findKey(entry, 'AutoLogin')) setKey(entry, 'AutoLogin', '0');
  if (!findKey(entry, 'timestamp')) setKey(entry, 'timestamp', '0');

  let changed = created;
  for (const [id, info] of Object.entries(users)) {
    if (!info || typeof info !== 'object') continue;
    const shouldAuto = id === steamId;
    const currentAuto = String(getKey(info, 'AutoLogin', '0'));
    if (currentAuto !== (shouldAuto ? '1' : '0')) {
      setKey(info, 'AutoLogin', shouldAuto ? '1' : '0');
      changed = true;
    }
  }

  // Для входа по refresh-token Steam должен считать сессию сохранённой (RememberPassword=1).
  if (rememberTarget) {
    const currentRemember = String(getKey(entry, 'RememberPassword', '0'));
    if (currentRemember !== '1') {
      setKey(entry, 'RememberPassword', '1');
      changed = true;
    }
  }

  const currentStamp = String(getKey(entry, 'timestamp', '0'));
  const newStamp = String(Math.floor(nowMs / 1000));
  if (currentStamp !== newStamp) {
    setKey(entry, 'timestamp', newStamp);
    changed = true;
  }
  // Для созданной записи логин уже записан выше; для существующей пустой — тоже.
  const remember = String(getKey(entry, 'RememberPassword', '0')) === '1';
  const hasSavedSession = remember;

  return {
    steamId,
    login: String(getKey(entry, 'AccountName', '') || login),
    created,
    changed,
    needsUserEdit: true,
    hasSavedSession,
    entry,
  };
}

/**
 * Полный цикл переключения аккаунта в установленном Steam.
 */
async function switchSteamAccount({
  steamDir,
  account,
  dryRun = false,
  backupRoot,
  onProgress = () => {},
  onToken = null,
  deps = {},
}) {
  const d = { ...defaultDeps(), ...deps };
  const progress = (step, message) => {
    try { onProgress({ step, message }); } catch { /* ignore */ }
  };

  if (!steamDir) {
    const error = new Error('Steam не найден. Укажите папку Steam в настройках.');
    error.code = 'STEAM_NOT_FOUND';
    throw error;
  }
  const dir = path.resolve(steamDir);
  const loginUsersFile = path.join(dir, 'config', 'loginusers.vdf');
  if (!fs.existsSync(loginUsersFile)) {
    const error = new Error('Не найден config\\loginusers.vdf. Запустите Steam хотя бы один раз или выберите другую папку.');
    error.code = 'LOGINUSERS_NOT_FOUND';
    throw error;
  }
  if (!account || !String(account.login || '').trim()) {
    const error = new Error('У аккаунта не указан логин Steam');
    error.code = 'LOGIN_REQUIRED';
    throw error;
  }

  progress('checking', 'Проверяем Steam и файлы входа…');
  const originalText = fs.readFileSync(loginUsersFile, 'utf8').replace(/^\uFEFF/, '');
  const eol = originalText.includes('\r\n') ? '\r\n' : '\n';
  const originalBom = fs.readFileSync(loginUsersFile).slice(0, 3).toString('hex') === 'efbbbf';
  let usersRoot;
  try {
    usersRoot = parseVdf(originalText);
  } catch (err) {
    const error = new Error(`Не удалось разобрать loginusers.vdf: ${err.message}`);
    error.code = 'BAD_LOGINUSERS';
    throw error;
  }

  const users = findUsersRoot(usersRoot);
  const currentAuto = findCurrentAutoLogin(users);
  const idInfo = normalizeSteamId(account.steamId64 || account.accountId);
  const login = String(account.login || '').trim();
  const existing = findEntryByAccount(users, account);
  const hasSavedSession = Boolean(existing && String(getKey(existing.info, 'RememberPassword', '0')) === '1');
  const hasPassword = Boolean(account.password);
  const nowMs = typeof d.now === 'function' ? d.now() : Date.now();

  // Какой аккаунт Steam реально считает активным: приоритет у реестра AutoLoginUser (его использует клиент),
  // затем — флаг AutoLogin в loginusers.vdf.
  let registryUser = '';
  try { registryUser = String(d.getAutoLoginUser?.() || '').trim(); } catch { registryUser = ''; }
  const registryEntry = registryUser
    ? Object.entries(users).find(([, info]) => info && typeof info === 'object' && String(getKey(info, 'AccountName', '') || '').toLowerCase() === registryUser.toLowerCase())
    : null;
  const effectiveCurrent = registryEntry
    ? { login: String(getKey(registryEntry[1], 'AccountName', '') || ''), steamId: registryEntry[0] }
    : (currentAuto ? { login: currentAuto.login, steamId: currentAuto.steamId } : null);
  const targetIsCurrent = Boolean(effectiveCurrent && sameAccountByIdentity(
    { login, steamId64: idInfo?.steamId64 || '' },
    { login: effectiveCurrent.login, steamId64: effectiveCurrent.steamId },
  ));

  const running = dryRun ? false : d.isRunning();
  if (running && targetIsCurrent) {
    progress('done', 'Этот аккаунт уже активен в Steam');
    return {
      ok: true,
      action: 'already-active',
      login,
      steamId64: effectiveCurrent.steamId || idInfo?.steamId64 || '',
      launchedWithLogin: false,
      manualLoginRequired: false,
      changedLoginUsers: false,
      backupPath: null,
      message: `Аккаунт ${login} уже активен в Steam`,
    };
  }

  // Вход по refresh-token: Steam читает токен из local.vdf и сопоставляет аккаунт через config.vdf.
  // Порядок: токен уже в Steam → сохранённый в vault → получаем свежий через steam-session (пароль + Guard).
  const knownSteamId = (existing ? existing.steamId : '') || idInfo?.steamId64 || '';
  let storedInSteam = false;
  if (knownSteamId) {
    try { storedInSteam = d.hasStoredToken ? Boolean(d.hasStoredToken(login)) : false; } catch { storedInSteam = false; }
  }
  const vaultToken = isUsableRefreshToken(account.steamRefreshToken, nowMs) ? String(account.steamRefreshToken).trim() : '';
  const canFetchToken = Boolean(knownSteamId) && canObtainRefreshToken(account);
  let tokenMode = false;
  let tokenToWrite = '';
  if (storedInSteam) {
    tokenMode = true;
  } else if (vaultToken) {
    tokenMode = true;
    tokenToWrite = vaultToken;
  } else if (canFetchToken) {
    if (dryRun) {
      tokenMode = true;
    } else {
      progress('token', 'Получаем токен входа Steam…');
      let fetched = '';
      let fetchError = null;
      try {
        fetched = await d.obtainRefreshToken(account);
        if (!isUsableRefreshToken(fetched, nowMs)) throw new Error('Steam вернул некорректный токен входа');
      } catch (err) {
        fetchError = err;
      }
      if (fetched) {
        tokenToWrite = fetched;
        tokenMode = true;
        try { onToken?.(fetched); } catch { /* ignore */ }
      } else if (fetchError && fetchError.code !== 'TOKEN_FETCH_DISABLED' && fetchError.code !== 'STEAM_SESSION_UNAVAILABLE') {
        throw fetchError;
      }
      // Иначе (тестовый режим или нет steam-session) — откатываемся на прежний запуск с -login.
    }
  }

  // Без сохранённой сессии/токена и без пароля Steam всё равно войдёт в последний аккаунт — не даём этого делать.
  if (!tokenMode && !hasSavedSession && !hasPassword && !targetIsCurrent) {
    const error = new Error('У аккаунта нет сохранённой сессии Steam и не указан пароль. Добавьте пароль в карточке аккаунта или войдите в него вручную один раз.');
    error.code = 'NO_CREDENTIALS';
    throw error;
  }

  const plan = planLoginUsersSwitch({ usersRoot, account, nowMs, allowWithoutEntry: hasPassword, rememberTarget: tokenMode });
  const newText = (originalBom ? '\uFEFF' : '') + stringifyVdf(usersRoot, { eol });
  const changed = plan.needsUserEdit && (plan.changed || newText !== fs.readFileSync(loginUsersFile, 'utf8'));

  // Закрываем Steam до изменения loginusers.vdf, чтобы клиент не перезаписал файл.
  if (running) {
    progress('closing', 'Закрываем Steam…');
    const exe = findSteamExe(dir);
    if (!exe) {
      const error = new Error('В папке Steam не найден steam.exe — не могу корректно закрыть клиент.');
      error.code = 'STEAM_EXE_NOT_FOUND';
      throw error;
    }
    d.shutdown(exe, dir);
    const deadline = Date.now() + (d.shutdownTimeoutMs ?? 15000);
    let closed = false;
    while (Date.now() <= deadline) {
      if (!d.isRunning()) { closed = true; break; }
      await d.wait(d.pollMs ?? 500);
    }
    if (!closed) {
      const error = new Error('Steam не завершился за отведённое время. Закройте его вручную и повторите попытку.');
      error.code = 'STEAM_NOT_CLOSED';
      throw error;
    }
    // Даём клиенту дописать файлы после завершения процессов.
    await d.wait(350);
  }

  let backupPath = null;

  // Запись токена и привязка аккаунта в config.vdf — только после закрытия Steam,
  // иначе клиент перезапишет файлы при выходе. Делаем до loginusers.vdf, чтобы при ошибке не менять состояние.
  if (!dryRun && tokenMode) {
    const targetLogin = plan.login || login;
    const targetSteamId = plan.steamId || knownSteamId;
    if (tokenToWrite) {
      progress('editing', 'Сохраняем токен входа Steam…');
      try {
        d.writeToken(targetLogin, tokenToWrite);
      } catch (err) {
        const error = new Error(`Не удалось сохранить токен входа Steam: ${err.message}`);
        error.code = 'STEAM_TOKEN_WRITE_FAILED';
        throw error;
      }
    }
    let configOk = true;
    try {
      configOk = d.ensureConfigAccount ? d.ensureConfigAccount(dir, targetLogin, targetSteamId) !== false : true;
    } catch {
      configOk = false;
    }
    if (!configOk) {
      const error = new Error('Не удалось привязать аккаунт в config.vdf — Steam не сможет войти по токену.');
      error.code = 'CONFIG_VDF_FAILED';
      throw error;
    }
  }

  if (changed) {
    progress('backup', 'Создаём резервную копию loginusers.vdf…');
    backupPath = createBackup(backupRoot, loginUsersFile, { targetLogin: plan.login, steamDir: dir });
    progress('editing', 'Обновляем активный аккаунт…');
    atomicWrite(loginUsersFile, newText);
    if (backupRoot) pruneBackups(backupRoot, 20);
  }

  const exe = findSteamExe(dir);
  // Прежний путь (без токена): Steam может игнорировать -login, но оставляем его как запасной вариант.
  const shouldUseLoginArgs = !tokenMode && hasPassword;
  const args = shouldUseLoginArgs
    ? ['-login', login, String(account.password)]
    : [];
  const launchedWithLogin = args.length > 0;
  const manualLoginRequired = false;

  if (!dryRun) {
    if (!exe) {
      const error = new Error('В папке Steam не найден steam.exe. Укажите корректную папку Steam в настройках.');
      error.code = 'STEAM_EXE_NOT_FOUND';
      throw error;
    }
    // Registry AutoLoginUser — ключевой параметр, по которому современный Steam выбирает аккаунт при старте.
    let registryWritten = true;
    try {
      registryWritten = d.setAutoLoginUser(plan.login || login) !== false;
    } catch {
      registryWritten = false;
    }
    if (!registryWritten && (tokenMode || !launchedWithLogin)) {
      const error = new Error('Не удалось обновить AutoLoginUser в реестре Windows. Переключение отменено, чтобы Steam не вошёл в другой аккаунт.');
      error.code = 'REGISTRY_FAILED';
      throw error;
    }
    progress('launching', (tokenMode || launchedWithLogin)
      ? 'Запускаем Steam и входим в аккаунт…'
      : 'Запускаем Steam…');
    d.launch(exe, args, dir);
    // Даём клиенту время подняться, чтобы последующий статус был актуальным.
    await d.wait(400);
  } else {
    progress('launching', 'Тестовый режим: запуск Steam пропущен');
  }

  progress('done', 'Готово');
  return {
    ok: true,
    action: targetIsCurrent && !running ? 'launched' : 'switched',
    login: plan.login || login,
    steamId64: plan.steamId || idInfo?.steamId64 || '',
    tokenLogin: tokenMode,
    launchedWithLogin,
    manualLoginRequired,
    changedLoginUsers: changed,
    backupPath,
    message: launchedWithLogin
      ? 'Steam запущен. Если появится запрос Steam Guard — введите код из приложения.'
      : 'Steam запущен с выбранным аккаунтом.',
  };
}

module.exports = {
  isSteamRunning,
  readSteamProcesses,
  readRegistryAutoLoginUser,
  writeRegistryAutoLoginUser,
  createBackup,
  pruneBackups,
  planLoginUsersSwitch,
  switchSteamAccount,
  findCurrentAutoLogin,
  findEntryByAccount,
  sameAccountByIdentity,
};
