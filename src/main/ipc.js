'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { FIELD_DEFS, FIELD_GROUPS, FIELD_KEYS } = require('./fields');
const { parseAccountText, formatAccounts } = require('./accountFormat');
const { isValidSharedSecret, generateSteamGuard, parseMaFileText, normalizeSteamId } = require('./sda');
const { scanSteamData } = require('./steamData');
const { readSteamAccounts } = require('./steamReader');
const { inspectSteamDir, findSteamExe } = require('./steamLocator');
const { switchSteamAccount } = require('./steamSwitcher');

function isInlineJson(value) {
  const text = String(value || '').trim();
  return text.startsWith('{') && text.endsWith('}');
}

function accountHasGuard(account) {
  if (!account) return false;
  const secret = account.mfa?.sharedSecret || account.sharedSecret;
  return Boolean(secret && isValidSharedSecret(secret));
}

function personaOf(account) {
  // Свежий ник из профиля Steam важнее сохранённого поля «Ник в Steam».
  return account.profile?.personaName || account.accountUsername || account.steamMeta?.personaName || account.login || 'Без имени';
}

function isCurrentAccount(account, current) {
  if (!account || !current) return false;
  if (current.steamId64 && account.steamId64 && current.steamId64 === account.steamId64) return true;
  if (current.login && account.login && current.login.toLowerCase() === account.login.toLowerCase()) return true;
  return false;
}

function avatarUrlOf(account) {
  const file = account?.avatar?.file;
  if (!file) return '';
  const version = encodeURIComponent(account.avatar.hash || account.profile?.checkedAt || '');
  return `app://avatar/${encodeURIComponent(file)}${version ? `?v=${version}` : ''}`;
}

function toSummary(account, current) {
  const profile = account.profile || null;
  return {
    id: account.id,
    login: account.login || '',
    persona: personaOf(account),
    email: account.email || '',
    steamId64: account.steamId64 || '',
    country: account.country || account.extra?.country || '',
    avatarUrl: avatarUrlOf(account),
    vacBanned: profile ? (profile.vacBanned === true ? true : profile.vacBanned === false ? false : null) : null,
    vacLive: profile ? (profile.vacLive === true ? true : profile.vacLive === false ? false : null) : null,
    vacUntil: profile?.vacUntil || '',
    vacCheckedAt: profile?.vacCheckedAt || '',
    profileCheckedAt: profile?.checkedAt || '',
    profileOk: profile ? profile.ok !== false && Boolean(profile.checkedAt) : false,
    tradeBanState: profile?.tradeBanState || '',
    favorite: Boolean(account.favorite),
    hasPassword: Boolean(account.password),
    hasEmailPassword: Boolean(account.emailPassword),
    hasGuard: accountHasGuard(account),
    hasMfa: Boolean(account.mfa),
    hasMfaFile: Boolean(account.mfaFile),
    inlineMaFile: Boolean(account.extra?.inlineMaFile) || isInlineJson(account.mfaFile),
    hasIdentitySecret: Boolean(account.mfa?.identitySecret),
    has2FaField: Boolean(account.twoFa),
    guardReady: accountHasGuard(account),
    sources: Array.isArray(account.sources) ? [...account.sources] : [],
    savedSession: Boolean(account.savedSession),
    isCurrent: isCurrentAccount(account, current),
    note: account.note || '',
    links: {
      accountLink: account.accountLink || '',
      accountLinks: account.accountLinks || '',
      marketLink: account.marketLink || '',
    },
    createdAt: account.createdAt || '',
    updatedAt: account.updatedAt || '',
    lastUsedAt: account.lastUsedAt || '',
  };
}

function toDetail(account, current) {
  const detail = { ...toSummary(account, current) };
  for (const key of FIELD_KEYS) detail[key] = account[key] || '';
  detail.note = account.note || '';
  detail.country = account.country || '';
  detail.extra = account.extra || null;
  detail.mfa = account.mfa || null;
  detail.steamMeta = account.steamMeta || null;
  detail.profile = account.profile || null;
  detail.avatar = account.avatar || null;
  return detail;
}

function previewAccount(account) {
  const idInfo = normalizeSteamId(account.steamId64 || account.accountId);
  const warnings = [...new Set([...(account._warnings || []), ...(account.warnings || [])])];
  const linksCount = [account.accountLink, account.accountLinks, account.marketLink].filter(Boolean).length;
  return {
    login: account.login || '',
    persona: account.profile?.personaName || account.accountUsername || account.steamMeta?.personaName || '',
    email: account.email || '',
    steamId64: idInfo ? idInfo.steamId64 : '',
    country: account.country || account.extra?.country || '',
    hasPassword: Boolean(account.password),
    hasEmailPassword: Boolean(account.emailPassword),
    hasGuard: accountHasGuard(account),
    hasMfa: Boolean(account.mfa),
    hasIdentitySecret: Boolean(account.mfa?.identitySecret),
    inlineMaFile: Boolean(account.extra?.inlineMaFile) || isInlineJson(account.mfaFile),
    hasMfaFile: Boolean(account.mfaFile),
    has2FaField: Boolean(account.twoFa),
    linksCount,
    sources: Array.isArray(account.sources) ? [...account.sources] : [],
    savedSession: Boolean(account.savedSession),
    format: account._format || '',
    warnings,
  };
}

function previewWithDuplicates(accounts) {
  const counts = new Map();
  for (const account of accounts) {
    const key = (account.login || '').toLowerCase() || (account.steamId64 || '');
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return accounts.map((account) => {
    const key = (account.login || '').toLowerCase() || (account.steamId64 || '');
    return { ...previewAccount(account), duplicateInBatch: (counts.get(key) || 0) > 1 };
  });
}

function sanitizePreviewErrors(errors) {
  return (errors || []).slice(0, 50).map((error) => ({
    line: error.line,
    message: error.message || 'Ошибка разбора',
    code: error.code || '',
  }));
}

function sanitizeOptions(options) {
  const delimiter = options && typeof options.delimiter === 'string' ? options.delimiter : 'auto';
  const dialect = options && typeof options.dialect === 'string' ? options.dialect : 'auto';
  const allowedDelimiters = ['auto', ':', ';', '|', '_', '\t', '\\t'];
  const allowedDialects = ['auto', 'standard', 'canonical', 'extended'];
  return {
    delimiter: allowedDelimiters.includes(delimiter) ? (delimiter === '\\t' ? '\t' : delimiter) : 'auto',
    dialect: allowedDialects.includes(dialect) ? (dialect === 'standard' ? 'canonical' : dialect) : 'auto',
  };
}

function registerIpc(ctx) {
  const { ipcMain, app, dialog, shell, clipboard, store } = ctx;
  const previewCache = new Map();
  let switchInFlight = false;

  function ok(data) { return { __ok: true, data }; }
  function fail(error) {
    const message = error && error.message ? String(error.message) : 'Неизвестная ошибка';
    return { __ok: false, error: { message, code: error?.code || '' } };
  }
  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, payload) => {
      try {
        return ok(await fn(event, payload));
      } catch (err) {
        return fail(err);
      }
    });
  }

  function putPreview(accounts, source, extra = {}) {
    const token = crypto.randomUUID();
    previewCache.set(token, { accounts: Array.isArray(accounts) ? accounts : [], source, extra, at: Date.now() });
    // Чистим старые результаты сканирования.
    const now = Date.now();
    for (const [key, value] of previewCache) {
      if (now - value.at > 30 * 60 * 1000 || previewCache.size > 20) previewCache.delete(key);
    }
    return token;
  }

  function requireMainWindow() {
    return ctx.getMainWindow() || undefined;
  }

  /* ----------------------------- App / bootstrap ----------------------------- */

  handle('app:bootstrap', () => {
    const payload = ctx.buildDataPayload();
    return {
      ...payload,
      fieldDefs: FIELD_DEFS,
      fieldGroups: FIELD_GROUPS,
      updates: ctx.updater ? ctx.updater.state() : null,
      meta: {
        version: app.getVersion(),
        platform: process.platform,
        encryptionMode: store.encryptionMode,
        userDataPath: app.getPath('userData'),
        vaultPath: store.file,
        backupRoot: store.backupRoot,
        isPackaged: app.isPackaged,
      },
    };
  });

  handle('app:update-settings', (event, patch) => {
    const safePatch = patch && typeof patch === 'object' ? patch : {};
    const mainWin = ctx.getMainWindow?.();
    const fromMainWindow = Boolean(mainWin && mainWin.webContents === event.sender);
    // Старый путь Steam: проверяем, если передан.
    const steamPathChanged = Object.prototype.hasOwnProperty.call(safePatch, 'steamPath');
    if (steamPathChanged && safePatch.steamPath) {
      const info = inspectSteamDir(safePatch.steamPath);
      if (!info.valid) throw new Error('В выбранной папке не найден Steam (steam.exe или config\\loginusers.vdf)');
      safePatch.steamPath = info.path;
    }
    const next = store.updateSettings(safePatch);
    if (Object.prototype.hasOwnProperty.call(safePatch, 'theme')) ctx.applyTheme?.(next.theme);
    if (Object.prototype.hasOwnProperty.call(safePatch, 'startWithWindows')) {
      try {
        // В portable-сборке process.execPath указывает на временную распаковку,
        // поэтому для автозапуска используем путь к исходному portable-exe.
        const launchPath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
        const loginSettings = { openAtLogin: next.startWithWindows, path: launchPath };
        if (!app.isPackaged) loginSettings.args = [app.getAppPath()];
        app.setLoginItemSettings(loginSettings);
      } catch {
        // Автозапуск может быть недоступен в портативном режиме — настройка всё равно сохраняется.
      }
    }
    // Сбрасываем кэш статуса Steam только если он мог измениться.
    if (steamPathChanged) ctx.invalidateSteam?.();
    if (['autoUpdateCheck', 'updateFeed', 'skippedUpdateVersion'].some((key) => Object.prototype.hasOwnProperty.call(safePatch, key))) {
      try { ctx.configureUpdater?.(next); } catch { /* ignore */ }
    }
    if (Object.prototype.hasOwnProperty.call(safePatch, 'nickFolder')) {
      try { ctx.nickStudio?.setFolder(next.nickFolder); } catch { /* ignore */ }
    }
    // Главное окно уже применило новые настройки из ответа IPC — не шлём ему эхо-перерисовку.
    // Трей получает обновление, только если он открыт.
    ctx.broadcastData?.({ skipMain: fromMainWindow });
    if (safePatch.loadSteamAvatars === true) {
      try { ctx.requestProfiles?.(null, { force: false }); } catch { /* ignore */ }
    }
    return { settings: next };
  });

  handle('app:open-external', async (_event, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      throw new Error('Можно открывать только http(s)-ссылки');
    }
    await shell.openExternal(url);
    return true;
  });

  handle('app:open-in-steam', async (_event, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    const steamId64 = String(data.steamId64 || '').trim();
    const url = String(data.url || '').trim();
    let target = '';
    if (/^\d{17}$/.test(steamId64)) target = `steam://url/SteamIDPage/${steamId64}`;
    else if (/^https?:\/\//i.test(url)) target = `steam://openurl/${url}`;
    else throw new Error('Некорректная ссылка для открытия в Steam');
    await shell.openExternal(target);
    return true;
  });

  handle('app:open-path', async (_event, which) => {
    const paths = {
      data: path.dirname(store.file),
      backups: store.backupRoot,
      steam: ctx.getSteamStatus().path,
    };
    const target = paths[which];
    if (!target) throw new Error('Неизвестный раздел');
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
    return true;
  });

  handle('app:copy', (_event, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  handle('app:notify', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return false;
    if (ctx.notify) return ctx.notify(String(payload.title || 'Steam Switcher'), String(payload.body || ''));
    return false;
  });

  handle('app:show-main', (_event, payload) => { ctx.showMain(payload && typeof payload.route === 'string' ? payload.route : ''); return true; });
  handle('app:quit', () => { ctx.quitApp(); return true; });
  handle('splash:close', () => { ctx.closeSplash?.(); return true; });

  /* ------------------------------ Window controls ---------------------------- */

  handle('window:minimize', () => { ctx.minimizeMain(); return true; });
  handle('window:toggle-maximize', () => ctx.toggleMaximizeMain());
  handle('window:close', () => { ctx.closeMain(); return true; });
  handle('window:is-maximized', () => Boolean(ctx.getMainWindow()?.isMaximized()));

  /* ---------------------------------- Steam ---------------------------------- */

  handle('steam:status', () => ctx.getSteamStatus());

  handle('steam:choose-path', async () => {
    const result = await dialog.showOpenDialog(requireMainWindow(), {
      title: 'Выберите папку Steam',
      properties: ['openDirectory'],
      buttonLabel: 'Выбрать папку',
    });
    if (result.canceled || !result.filePaths[0]) return { cancelled: true };
    const info = inspectSteamDir(result.filePaths[0]);
    if (!info.valid) {
      throw new Error('В выбранной папке не найден Steam (steam.exe или config\\loginusers.vdf)');
    }
    store.updateSettings({ steamPath: info.path });
    ctx.invalidateSteam?.();
    ctx.broadcastData();
    return { cancelled: false, path: info.path };
  });

  handle('steam:launch', async () => {
    const status = ctx.getSteamStatus();
    if (!status.found || !status.path) throw new Error('Steam не найден. Укажите папку Steam в настройках.');
    const exe = status.exe || findSteamExe(status.path);
    if (!exe) throw new Error('В папке Steam не найден steam.exe');
    try {
      const child = spawn(exe, [], { cwd: status.path, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
    } catch (err) {
      throw new Error(`Не удалось запустить Steam: ${err.message}`);
    }
    ctx.invalidateSteam?.();
    setTimeout(() => { ctx.invalidateSteam?.(); ctx.broadcastData(); }, 1500);
    return { launched: true, path: status.path };
  });

  handle('steam:switch', async (_event, payload) => {
    const id = payload && payload.id;
    const account = store.getAccount(id);
    if (!account) throw new Error('Аккаунт не найден');
    if (switchInFlight) throw new Error('Переключение уже выполняется — дождитесь завершения');
    switchInFlight = true;
    const progress = (event) => {
      ctx.sendToWindows('steam:progress', event);
    };
    try {
      const status = ctx.getSteamStatus();
      if (!status.found || !status.path) {
        throw new Error('Steam не найден. Укажите папку Steam в настройках или установите Steam.');
      }
      progress({ step: 'checking', message: 'Проверяем Steam и файлы входа…', accountId: id });
      const result = await switchSteamAccount({
        steamDir: status.path,
        account,
        backupRoot: store.backupRoot,
        onProgress: (event) => progress({ ...event, accountId: id }),
        onToken: (token) => {
          try { store.updateAccount(id, { steamRefreshToken: token }); } catch { /* токен уже записан в Steam */ }
        },
      });

      if (result.action !== 'already-active') store.markUsed(id);

      let guardCode = '';
      let guardCopied = false;
      if (result.launchedWithLogin && accountHasGuard(account)) {
        try {
          guardCode = generateSteamGuard(account.mfa?.sharedSecret || account.sharedSecret).code;
          if (store.settings.autoCopyGuard) {
            clipboard.writeText(guardCode);
            guardCopied = true;
          }
        } catch {
          guardCode = '';
        }
      }

      ctx.invalidateSteam?.();
      ctx.broadcastData();
      return { ...result, guardCode, guardCopied };
    } catch (err) {
      progress({ step: 'error', message: err.message || 'Ошибка переключения', accountId: id });
      throw err;
    } finally {
      switchInFlight = false;
    }
  });

  /* --------------------------------- Accounts -------------------------------- */

  handle('accounts:list', () => ctx.buildDataPayload());

  handle('accounts:refresh', () => {
    // Принудительно обновляем Steam-статус, публичные профили (XML/аватар/VAC Ban) и VAC Live.
    ctx.invalidateSteam?.();
    ctx.broadcastData?.();
    ctx.requestProfiles?.(null, { force: true });
    return { started: true };
  });

  handle('accounts:get', (_event, id) => {
    const account = store.getAccount(id);
    if (!account) throw new Error('Аккаунт не найден');
    return toDetail(account, ctx.getSteamStatus().current);
  });

  handle('accounts:create', (_event, data) => {
    if (!data || typeof data !== 'object') throw new Error('Некорректные данные аккаунта');
    const account = store.addAccount(data);
    ctx.broadcastData();
    try { ctx.requestProfiles?.([account.id]); } catch { /* ignore */ }
    return toDetail(account, ctx.getSteamStatus().current);
  });

  handle('accounts:update', (_event, payload) => {
    const { id, patch } = payload || {};
    if (!id) throw new Error('Не указан аккаунт');
    const account = store.updateAccount(id, patch || {});
    ctx.broadcastData();
    try { ctx.requestProfiles?.([id]); } catch { /* ignore */ }
    return toDetail(account, ctx.getSteamStatus().current);
  });

  handle('accounts:remove', (_event, ids) => {
    const list = Array.isArray(ids) ? ids : [ids];
    const result = store.deleteAccounts(list.filter(Boolean));
    ctx.broadcastData();
    return result;
  });

  handle('accounts:toggle-favorite', (_event, id) => {
    const account = store.toggleFavorite(id);
    ctx.broadcastData();
    return toSummary(account, ctx.getSteamStatus().current);
  });

  handle('accounts:preview-text', (_event, payload) => {
    const { text, options } = payload || {};
    const parsed = parseAccountText(text, sanitizeOptions(options));
    return {
      accounts: previewWithDuplicates(parsed.accounts),
      errors: sanitizePreviewErrors(parsed.errors),
      lines: parsed.lines,
      parsedCount: parsed.accounts.length,
    };
  });

  handle('accounts:import-text', (_event, payload) => {
    const { text, options } = payload || {};
    const parsed = parseAccountText(text, sanitizeOptions(options));
    if (parsed.accounts.length === 0) {
      const error = new Error(parsed.errors[0]?.message || 'В тексте не найдено ни одного аккаунта');
      error.code = 'NOTHING_TO_IMPORT';
      error.details = sanitizePreviewErrors(parsed.errors);
      throw error;
    }
    const result = store.mergeImported(parsed.accounts, { source: 'text' });
    ctx.broadcastData();
    try { if (result.touchedIds?.length) ctx.requestProfiles?.(result.touchedIds); } catch { /* ignore */ }
    return {
      ...result,
      errors: sanitizePreviewErrors(parsed.errors),
      parsedCount: parsed.accounts.length,
    };
  });

  handle('accounts:preview-steam', () => {
    const status = ctx.getSteamStatus();
    if (!status.found || !status.path) throw new Error('Steam не найден. Укажите папку Steam в настройках.');
    const snapshot = readSteamAccounts(status.path);
    const token = putPreview(snapshot.accounts, 'steam', { folder: status.path, kind: 'steam' });
    return {
      token,
      folder: status.path,
      currentLogin: snapshot.currentAutoLogin,
      meta: snapshot.meta,
      warnings: snapshot.warnings,
      accounts: previewWithDuplicates(snapshot.accounts),
      errors: [],
    };
  });

  handle('accounts:preview-folder', async (_event, payload) => {
    const kind = payload?.kind === 'sda' ? 'sda' : 'steamdata';
    let dir = typeof payload?.dir === 'string' && payload.dir.trim() ? payload.dir.trim() : '';
    if (!dir) {
      const result = await dialog.showOpenDialog(requireMainWindow(), {
        title: kind === 'sda' ? 'Выберите папку maFiles (SDA)' : 'Выберите папку SteamData или резервную копию Steam',
        properties: ['openDirectory'],
        buttonLabel: 'Сканировать',
      });
      if (result.canceled || !result.filePaths[0]) return { cancelled: true };
      dir = result.filePaths[0];
    }
    const scan = scanSteamData(dir);
    const token = putPreview(scan.accounts, kind === 'sda' ? 'sda' : 'steamdata', { folder: dir, kind });
    return {
      token,
      folder: dir,
      kind,
      stats: scan.stats,
      accounts: previewWithDuplicates(scan.accounts),
      errors: sanitizePreviewErrors(scan.stats.errors),
      warnings: scan.stats.errors.map((error) => `${error.file}: ${error.message}`).slice(0, 20),
    };
  });

  handle('accounts:preview-files', async () => {
    const result = await dialog.showOpenDialog(requireMainWindow(), {
      title: 'Выберите файлы аккаунтов или maFile',
      properties: ['openFile', 'multiSelections'],
      buttonLabel: 'Сканировать',
      filters: [
        { name: 'Аккаунты и maFile', extensions: ['maFile', 'mafile', 'txt', 'json', 'vdf', 'csv', 'list', 'accounts'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return { cancelled: true };
    const files = result.filePaths.filter((file) => {
      try { return fs.statSync(file).isFile(); } catch { return false; }
    });
    if (!files.length) throw new Error('Файлы не выбраны');
    // Сканируем только выбранные файлы, не заходя в соседние папки.
    const root = path.dirname(files[0]);
    const scan = scanSteamData(root, { filePaths: files });
    const source = files.every((file) => /\.mafile$/i.test(file)) ? 'sda' : 'steamdata';
    const token = putPreview(scan.accounts, source, { folder: root, kind: 'files' });
    const loginUsers = files.some((file) => path.basename(file).toLowerCase() === 'loginusers.vdf');
    return {
      token,
      folder: files.length === 1 ? files[0] : `${files.length} файлов`,
      kind: 'files',
      stats: { ...scan.stats, filesScanned: files.length, loginUsersFiles: loginUsers ? Math.max(1, scan.stats.loginUsersFiles) : scan.stats.loginUsersFiles },
      accounts: previewWithDuplicates(scan.accounts),
      errors: sanitizePreviewErrors(scan.stats.errors),
      warnings: scan.stats.errors.map((error) => `${error.file}: ${error.message}`).slice(0, 20),
    };
  });

  handle('accounts:commit-preview', (_event, token) => {
    const cached = previewCache.get(token);
    if (!cached) throw new Error('Результат сканирования устарел — выберите папку или файлы ещё раз');
    const result = store.mergeImported(cached.accounts, { source: cached.source });
    previewCache.delete(token);
    ctx.broadcastData();
    try { if (result.touchedIds?.length) ctx.requestProfiles?.(result.touchedIds); } catch { /* ignore */ }
    return result;
  });

  handle('accounts:export', async (_event, payload) => {
    const ids = Array.isArray(payload?.ids) ? payload.ids : null;
    const format = payload?.format === 'json' ? 'json' : 'txt';
    const accounts = ids ? store.accounts.filter((account) => ids.includes(account.id)) : store.accounts;
    if (!accounts.length) throw new Error('Нет аккаунтов для экспорта');

    const stamp = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `steam-accounts-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.${format}`;
    const save = await dialog.showSaveDialog(requireMainWindow(), {
      title: 'Экспорт аккаунтов (незашифрованный файл)',
      defaultPath: path.join(app.getPath('documents'), name),
      filters: format === 'json'
        ? [{ name: 'JSON', extensions: ['json'] }]
        : [{ name: 'Текстовый формат аккаунтов', extensions: ['txt'] }],
    });
    if (save.canceled || !save.filePath) return { saved: false };

    let content;
    if (format === 'json') {
      const data = {
        app: 'Steam Switcher',
        exportedAt: new Date().toISOString(),
        format: 'json',
        accounts: accounts.map((account) => {
          const item = { id: account.id, ...Object.fromEntries(FIELD_KEYS.map((key) => [key, account[key] || ''])) };
          item.note = account.note || '';
          if (account.country) item.country = account.country;
          if (account.extra) item.extra = account.extra;
          if (account.mfa) item.mfa = account.mfa;
          if (account.steamId64) item.steamId64 = account.steamId64;
          item.favorite = Boolean(account.favorite);
          item.sources = account.sources || [];
          return item;
        }),
      };
      content = JSON.stringify(data, null, 2) + '\n';
    } else {
      content = formatAccounts(accounts);
    }
    fs.writeFileSync(save.filePath, content, 'utf8');
    return { saved: true, path: save.filePath, count: accounts.length, format };
  });

  /* -------------------------------- Steam Guard ------------------------------- */

  handle('guard:code', (_event, id) => {
    const account = store.getAccount(id);
    if (!account) throw new Error('Аккаунт не найден');
    const secret = account.mfa?.sharedSecret || account.sharedSecret;
    if (!secret || !isValidSharedSecret(secret)) {
      const error = new Error('У аккаунта нет корректного shared_secret. Загрузите .maFile или добавьте shared_secret.');
      error.code = 'NO_GUARD';
      throw error;
    }
    return {
      ...generateSteamGuard(secret),
      accountId: account.id,
      accountName: account.mfa?.accountName || account.login || '',
    };
  });

  handle('guard:load-mafile', async (_event, id) => {
    const account = store.getAccount(id);
    if (!account) throw new Error('Аккаунт не найден');
    const result = await dialog.showOpenDialog(requireMainWindow(), {
      title: 'Выберите .maFile от Steam Desktop Authenticator',
      properties: ['openFile'],
      buttonLabel: 'Загрузить maFile',
      filters: [
        { name: 'SDA maFile', extensions: ['maFile', 'mafile', 'json'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths[0]) return { cancelled: true };
    const filePath = result.filePaths[0];
    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch {
      throw new Error('Не удалось прочитать выбранный файл');
    }
    const sda = parseMaFileText(text);
    const patch = {
      sharedSecret: sda.sharedSecret,
      mfaFile: filePath,
      mfa: {
        ...(account.mfa || {}),
        ...sda.mfa,
        fileName: path.basename(filePath),
        accountName: account.login || sda.login || '',
      },
    };
    if (!account.login && sda.login) patch.login = sda.login;
    if (!account.accountId && sda.steamId64) patch.accountId = sda.steamId64;
    if (!account.accountUsername && sda.personaName) patch.accountUsername = sda.personaName;
    const updated = store.updateAccount(id, patch);
    ctx.broadcastData();
    try { ctx.requestProfiles?.([id]); } catch { /* ignore */ }
    return { detail: toDetail(updated, ctx.getSteamStatus().current), fileName: path.basename(filePath) };
  });

  /* ---------------------------------- Updates -------------------------------- */

  function requireUpdater() {
    if (!ctx.updater) {
      const error = new Error('Модуль обновлений недоступен');
      error.code = 'NO_UPDATER';
      throw error;
    }
    return ctx.updater;
  }

  handle('updates:status', () => requireUpdater().state());
  handle('updates:check', () => requireUpdater().check({ manual: true }));
  handle('updates:download', () => requireUpdater().download());
  handle('updates:cancel', () => requireUpdater().cancelDownload());
  handle('updates:install', () => requireUpdater().install());
  handle('updates:skip', () => {
    const state = requireUpdater().skip();
    if (state.release?.version) store.updateSettings({ skippedUpdateVersion: state.release.version });
    return state;
  });
  handle('updates:unskip', () => {
    const state = requireUpdater().unskip();
    store.updateSettings({ skippedUpdateVersion: '' });
    return state;
  });
  handle('updates:open-release', () => requireUpdater().openRelease());
  handle('updates:open-folder', async () => {
    const dir = requireUpdater().updatesDir;
    if (!dir) throw new Error('Папка обновлений недоступна');
    fs.mkdirSync(dir, { recursive: true });
    const error = await shell.openPath(dir);
    if (error) throw new Error(error);
    return true;
  });

  /* ------------------------------- Nick studio ------------------------------- */

  function requireStudio() {
    if (!ctx.nickStudio) {
      const error = new Error('Ник-генератор недоступен');
      error.code = 'NO_STUDIO';
      throw error;
    }
    return ctx.nickStudio;
  }

  handle('nicks:state', () => requireStudio().getState());
  handle('nicks:page', (_event, payload) => requireStudio().getPage(payload && typeof payload === 'object' ? payload : {}));
  handle('nicks:generate', (_event, payload) => {
    const rel = typeof payload?.rel === 'string' ? payload.rel : '';
    if (!rel) throw new Error('Не указано изображение');
    return requireStudio().generate(rel, { salt: Number(payload?.salt) || 0 });
  });
  handle('nicks:choose-folder', async () => {
    const result = await dialog.showOpenDialog(requireMainWindow(), {
      title: 'Выберите папку с аватарками',
      properties: ['openDirectory'],
      buttonLabel: 'Выбрать папку',
    });
    if (result.canceled || !result.filePaths[0]) return { cancelled: true };
    const dir = result.filePaths[0];
    store.updateSettings({ nickFolder: dir });
    const state = requireStudio().setFolder(dir);
    return { cancelled: false, state, settings: store.settings };
  });
  handle('nicks:set-folder', (_event, dir) => {
    const value = typeof dir === 'string' ? dir.trim() : '';
    store.updateSettings({ nickFolder: value });
    const state = requireStudio().setFolder(value);
    return { state, settings: store.settings };
  });
  handle('nicks:refresh', () => requireStudio().refresh());
  handle('nicks:open-folder', async () => {
    const dir = requireStudio().folder;
    if (!dir || !fs.existsSync(dir)) throw new Error('Папка с аватарками не найдена');
    const error = await shell.openPath(dir);
    if (error) throw new Error(error);
    return true;
  });
  handle('nicks:toggle-favorite', (_event, value) => {
    const nick = String(value ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 48);
    if (!nick) throw new Error('Пустой ник');
    const list = Array.isArray(store.settings.nickFavorites) ? [...store.settings.nickFavorites] : [];
    const index = list.indexOf(nick);
    if (index >= 0) list.splice(index, 1);
    else {
      list.unshift(nick);
      if (list.length > 300) list.length = 300;
    }
    const next = store.updateSettings({ nickFavorites: list });
    return { favorites: next.nickFavorites, added: index < 0, nick };
  });
  handle('nicks:clear-favorites', () => {
    const next = store.updateSettings({ nickFavorites: [] });
    return { favorites: next.nickFavorites };
  });

  /* ----------------------------------- Tray ---------------------------------- */

  handle('tray:data', () => {
    const payload = ctx.buildTrayData();
    return payload;
  });

  handle('tray:resize', (_event, payload) => {
    const height = Number(payload?.height);
    if (ctx.resizeTray && Number.isFinite(height)) ctx.resizeTray(height);
    return true;
  });

  handle('tray:hide', () => { ctx.hideTray?.(); return true; });

  return {
    getPreviewCount: () => previewCache.size,
  };
}

function buildDataPayload(ctx) {
  const steam = ctx.getSteamStatus();
  const current = steam.current || null;
  const accounts = ctx.store.accounts.map((account) => toSummary(account, current));
  return { accounts, steam, settings: ctx.store.settings };
}

function buildTrayData(ctx) {
  const payload = buildDataPayload(ctx);
  const sorted = [...payload.accounts].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    const aTime = Date.parse(a.lastUsedAt || a.updatedAt || 0) || 0;
    const bTime = Date.parse(b.lastUsedAt || b.updatedAt || 0) || 0;
    return bTime - aTime;
  });
  return {
    ...payload,
    accounts: sorted,
    limit: payload.settings.trayRecentLimit || 5,
    encryptionMode: ctx.store.encryptionMode,
  };
}

module.exports = {
  registerIpc,
  buildDataPayload,
  buildTrayData,
  toSummary,
  toDetail,
  previewAccount,
  personaOf,
  avatarUrlOf,
};
