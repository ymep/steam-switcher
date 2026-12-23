'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseVdf, getKey, stringifyVdf } = require('../src/main/vdf');
const { switchSteamAccount, planLoginUsersSwitch, findCurrentAutoLogin } = require('../src/main/steamSwitcher');

const LOGIN_USERS = `"users"
{
\t"76561198000000001"
\t{
\t\t"AccountName"\t\t"alpha"
\t\t"PersonaName"\t\t"Alpha"
\t\t"RememberPassword"\t\t"1"
\t\t"WantsOfflineMode"\t\t"0"
\t\t"SkipOfflineModeWarning"\t\t"0"
\t\t"AutoLogin"\t\t"1"
\t\t"timestamp"\t\t"1700000000"
\t}
\t"76561198000000002"
\t{
\t\t"AccountName"\t\t"beta"
\t\t"PersonaName"\t\t"Beta"
\t\t"RememberPassword"\t\t"1"
\t\t"WantsOfflineMode"\t\t"0"
\t\t"SkipOfflineModeWarning"\t\t"0"
\t\t"AutoLogin"\t\t"0"
\t\t"timestamp"\t\t"1700000100"
\t}
\t"76561198000000003"
\t{
\t\t"AccountName"\t\t"gamma"
\t\t"PersonaName"\t\t"Gamma"
\t\t"RememberPassword"\t\t"0"
\t\t"WantsOfflineMode"\t\t"0"
\t\t"SkipOfflineModeWarning"\t\t"0"
\t\t"AutoLogin"\t\t"0"
\t\t"timestamp"\t\t"1700000200"
\t}
}
`;

function makeSteamDir(loginUsers = LOGIN_USERS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-steam-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'loginusers.vdf'), loginUsers, 'utf8');
  fs.writeFileSync(path.join(dir, 'steam.exe'), 'fake exe', 'utf8');
  return dir;
}

function makeToken(sub, expSec = Math.floor(Date.parse('2027-07-21T00:00:00Z') / 1000)) {
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'EdDSA' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: 'steam', sub, aud: ['client', 'web', 'renew', 'derive'], exp: expSec })).toString('base64url');
  return `${header}.${payload}.signature`;
}

function fakeDeps(overrides = {}) {
  const calls = { shutdown: 0, launch: [], waits: [], setAutoLogin: null, writeTokens: [], configAccounts: [], tokenFetches: [] };
  const deps = {
    isRunning: () => false,
    shutdown: () => { calls.shutdown += 1; },
    launch: (exe, args, cwd) => { calls.launch.push({ exe, args, cwd }); },
    wait: async (ms) => { calls.waits.push(ms); await new Promise((resolve) => setTimeout(resolve, Math.min(ms || 1, 10))); },
    now: () => Date.parse('2026-12-21T12:00:00Z'),
    shutdownTimeoutMs: 100,
    pollMs: 10,
    getAutoLoginUser: () => '',
    setAutoLoginUser: (login) => { calls.setAutoLogin = login; return true; },
    hasStoredToken: () => false,
    writeToken: (login, token) => { calls.writeTokens.push({ login, token }); return 'key'; },
    ensureConfigAccount: (dir, login, steamId64) => { calls.configAccounts.push({ dir, login, steamId64 }); return true; },
    obtainRefreshToken: async (account) => {
      calls.tokenFetches.push(account.login);
      return overrides.fetchedToken || makeToken('76561198000000003');
    },
    ...overrides,
  };
  return { deps, calls };
}

function readUsers(dir) {
  return parseVdf(fs.readFileSync(path.join(dir, 'config', 'loginusers.vdf'), 'utf8')).users;
}

test('переключение на аккаунт с сохранённой сессией: dryRun, backup, AutoLogin', async () => {
  const dir = makeSteamDir();
  const backupRoot = path.join(dir, 'backups');
  const { deps, calls } = fakeDeps({ isRunning: () => { throw new Error('isRunning не должен вызываться в dryRun'); } });
  const events = [];
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'beta', steamId64: '76561198000000002', savedSession: true },
    dryRun: true,
    backupRoot,
    deps,
    onProgress: (event) => events.push(event.step),
  });

  assert.equal(result.ok, true);
  assert.equal(result.action, 'switched');
  assert.equal(result.login, 'beta');
  assert.equal(result.launchedWithLogin, false);
  assert.equal(result.manualLoginRequired, false);
  assert.equal(result.changedLoginUsers, true);
  assert.equal(calls.launch.length, 0);
  assert.ok(fs.existsSync(result.backupPath));
  assert.ok(fs.existsSync(path.join(result.backupPath, 'loginusers.vdf')));
  assert.ok(fs.existsSync(path.join(result.backupPath, 'manifest.json')));
  assert.deepEqual(events, ['checking', 'backup', 'editing', 'launching', 'done']);

  const users = readUsers(dir);
  assert.equal(getKey(users['76561198000000001'], 'AutoLogin'), '0');
  assert.equal(getKey(users['76561198000000002'], 'AutoLogin'), '1');
  assert.equal(getKey(users['76561198000000002'], 'timestamp'), String(Math.floor(Date.parse('2026-12-21T12:00:00Z') / 1000)));
  assert.equal(getKey(users['76561198000000002'], 'RememberPassword'), '1');
  assert.equal(getKey(users['76561198000000003'], 'AutoLogin'), '0');
  // Исходный порядок ключей и записей сохраняется.
  assert.deepEqual(Object.keys(users), ['76561198000000001', '76561198000000002', '76561198000000003']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('переключение на аккаунт без сохранённой сессии передаёт -login и пароль', async () => {
  const dir = makeSteamDir();
  const backupRoot = path.join(dir, 'backups');
  const { deps, calls } = fakeDeps();
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'gamma', steamId64: '76561198000000003', password: 'GammaPass!' },
    backupRoot,
    deps,
  });
  assert.equal(result.launchedWithLogin, true);
  assert.equal(result.manualLoginRequired, false);
  assert.equal(calls.launch.length, 1);
  assert.equal(calls.launch[0].exe, path.join(dir, 'steam.exe'));
  assert.deepEqual(calls.launch[0].args, ['-login', 'gamma', 'GammaPass!']);
  assert.equal(calls.setAutoLogin, 'gamma', 'AutoLoginUser в реестре должен указывать на целевой аккаунт');
  assert.equal(getKey(readUsers(dir)['76561198000000003'], 'AutoLogin'), '1');
  // RememberPassword не должен становиться 1, пока Steam реально не сохранил сессию.
  assert.equal(getKey(readUsers(dir)['76561198000000003'], 'RememberPassword'), '0');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('новый аккаунт с известным SteamID добавляется в loginusers.vdf', async () => {
  const dir = makeSteamDir();
  const { deps } = fakeDeps();
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'newbie', steamId64: '76561198000000099', accountUsername: 'Newbie', password: 'NewPass' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.ok, true);
  assert.equal(result.launchedWithLogin, true);
  const users = readUsers(dir);
  assert.ok(users['76561198000000099']);
  assert.equal(getKey(users['76561198000000099'], 'AccountName'), 'newbie');
  assert.equal(getKey(users['76561198000000099'], 'PersonaName'), 'Newbie');
  assert.equal(getKey(users['76561198000000099'], 'AutoLogin'), '1');
  assert.equal(getKey(users['76561198000000099'], 'RememberPassword'), '0');
  assert.equal(getKey(users['76561198000000001'], 'AutoLogin'), '0');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('аккаунт без записи в loginusers, но с паролем: вход через -login без правки файла', async () => {
  const dir = makeSteamDir();
  const loginUsers = path.join(dir, 'config', 'loginusers.vdf');
  const before = fs.readFileSync(loginUsers, 'utf8');
  const { deps, calls } = fakeDeps();
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'stranger', password: 'StrangerPass' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.ok, true);
  assert.equal(result.changedLoginUsers, false);
  assert.equal(result.launchedWithLogin, true);
  assert.deepEqual(calls.launch[0].args, ['-login', 'stranger', 'StrangerPass']);
  assert.equal(calls.setAutoLogin, 'stranger');
  assert.equal(fs.readFileSync(loginUsers, 'utf8'), before, 'loginusers.vdf не должен меняться без SteamID');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('незнакомый аккаунт без пароля: ошибка NO_CREDENTIALS, Steam не трогаем', async () => {
  const dir = makeSteamDir();
  const loginUsers = path.join(dir, 'config', 'loginusers.vdf');
  const before = fs.readFileSync(loginUsers, 'utf8');
  const { deps, calls } = fakeDeps();
  await assert.rejects(
    switchSteamAccount({ steamDir: dir, account: { login: 'stranger' }, backupRoot: path.join(dir, 'backups'), deps }),
    (err) => err.code === 'NO_CREDENTIALS',
  );
  assert.equal(calls.launch.length, 0);
  assert.equal(calls.setAutoLogin, null);
  assert.equal(fs.readFileSync(loginUsers, 'utf8'), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('аккаунт без сохранённой сессии и без пароля: NO_CREDENTIALS вместо входа в чужой аккаунт', async () => {
  const dir = makeSteamDir();
  const loginUsers = path.join(dir, 'config', 'loginusers.vdf');
  const before = fs.readFileSync(loginUsers, 'utf8');
  const { deps, calls } = fakeDeps();
  await assert.rejects(
    switchSteamAccount({
      steamDir: dir,
      account: { login: 'gamma', steamId64: '76561198000000003' },
      backupRoot: path.join(dir, 'backups'),
      deps,
    }),
    (err) => err.code === 'NO_CREDENTIALS',
  );
  assert.equal(calls.launch.length, 0, 'Steam не должен запускаться — иначе он войдёт в последний аккаунт');
  assert.equal(calls.setAutoLogin, null);
  assert.equal(fs.readFileSync(loginUsers, 'utf8'), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('аккаунт с сохранённой сессией: реестр AutoLoginUser обновляется, запуск без пароля', async () => {
  const dir = makeSteamDir();
  const { deps, calls } = fakeDeps();
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'beta', steamId64: '76561198000000002' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.launchedWithLogin, false);
  assert.equal(calls.setAutoLogin, 'beta');
  assert.deepEqual(calls.launch[0].args, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('аккаунт с сохранённой сессией и паролем: всё равно передаём -login, чтобы Steam не открыл форму входа', async () => {
  const dir = makeSteamDir();
  const { deps, calls } = fakeDeps();
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'beta', steamId64: '76561198000000002', password: 'BetaPass1' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.launchedWithLogin, true);
  assert.equal(calls.setAutoLogin, 'beta');
  assert.deepEqual(calls.launch[0].args, ['-login', 'beta', 'BetaPass1']);
  assert.equal(getKey(readUsers(dir)['76561198000000002'], 'AutoLogin'), '1');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ошибка записи AutoLoginUser: без пароля переключение отменяется (REGISTRY_FAILED)', async () => {
  const dir = makeSteamDir();
  const { deps, calls } = fakeDeps({ setAutoLoginUser: () => false });
  await assert.rejects(
    switchSteamAccount({ steamDir: dir, account: { login: 'beta', steamId64: '76561198000000002' }, backupRoot: path.join(dir, 'backups'), deps }),
    (err) => err.code === 'REGISTRY_FAILED',
  );
  assert.equal(calls.launch.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ошибка записи AutoLoginUser с паролем: вход всё равно выполняется через -login', async () => {
  const dir = makeSteamDir();
  const { deps, calls } = fakeDeps({ setAutoLoginUser: () => false });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'gamma', steamId64: '76561198000000003', password: 'GammaPass!' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.ok, true);
  assert.equal(result.launchedWithLogin, true);
  assert.equal(calls.launch.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('реестр AutoLoginUser учитывается при определении активного аккаунта', async () => {
  const dir = makeSteamDir();
  // В loginusers.vdf AutoLogin=1 у alpha, но реестр указывает на beta — Steam запущен с beta.
  const { deps, calls } = fakeDeps({ isRunning: () => true, getAutoLoginUser: () => 'beta' });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'beta', steamId64: '76561198000000002' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.action, 'already-active');
  assert.equal(calls.shutdown, 0);
  assert.equal(calls.launch.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('реестр AutoLoginUser приоритетнее loginusers: alpha не считается активной, если реестр указывает на beta', async () => {
  const dir = makeSteamDir();
  let running = true;
  const { deps, calls } = fakeDeps({
    isRunning: () => running,
    shutdown: () => { calls.shutdown += 1; running = false; },
    getAutoLoginUser: () => 'beta',
  });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'alpha', steamId64: '76561198000000001', password: 'AlphaPass' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.action, 'switched');
  assert.equal(calls.shutdown, 1);
  assert.equal(calls.setAutoLogin, 'alpha');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('если Steam уже запущен с этим аккаунтом — не перезапускаем', async () => {
  const dir = makeSteamDir();
  const { deps, calls } = fakeDeps({ isRunning: () => true });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: 'alpha', steamId64: '76561198000000001' },
    backupRoot: path.join(dir, 'backups'),
    deps,
  });
  assert.equal(result.action, 'already-active');
  assert.equal(calls.shutdown, 0);
  assert.equal(calls.launch.length, 0);
  assert.equal(result.backupPath, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('если Steam запущен с другим аккаунтом — закрываем, ждём и только потом меняем файл', async () => {
  const dir = makeSteamDir();
  let running = true;
  const order = [];
  const { deps, calls } = fakeDeps({
    isRunning: () => running,
    shutdown: () => { calls.shutdown += 1; order.push('shutdown'); setTimeout(() => { running = false; }, 20); },
  });
  const originalWrite = fs.writeFileSync;
  const loginUsers = path.join(dir, 'config', 'loginusers.vdf');
  let wroteBeforeClosed = false;
  fs.writeFileSync = function patched(file, ...rest) {
    if (String(file) === loginUsers && running) wroteBeforeClosed = true;
    return originalWrite.call(this, file, ...rest);
  };
  try {
    const result = await switchSteamAccount({
      steamDir: dir,
      account: { login: 'beta', steamId64: '76561198000000002' },
      backupRoot: path.join(dir, 'backups'),
      deps,
    });
    assert.equal(result.action, 'switched');
    assert.equal(calls.shutdown, 1);
    assert.equal(wroteBeforeClosed, false, 'loginusers.vdf нельзя менять, пока Steam запущен');
    assert.equal(calls.launch.length, 1);
  } finally {
    fs.writeFileSync = originalWrite;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('если Steam не закрылся — ошибка STEAM_NOT_CLOSED и файл не изменён', async () => {
  const dir = makeSteamDir();
  const loginUsers = path.join(dir, 'config', 'loginusers.vdf');
  const before = fs.readFileSync(loginUsers, 'utf8');
  const { deps } = fakeDeps({ isRunning: () => true, shutdown: () => {} });
  await assert.rejects(
    switchSteamAccount({ steamDir: dir, account: { login: 'beta', steamId64: '76561198000000002' }, backupRoot: path.join(dir, 'backups'), deps }),
    (err) => err.code === 'STEAM_NOT_CLOSED',
  );
  assert.equal(fs.readFileSync(loginUsers, 'utf8'), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ошибки: нет loginusers.vdf, нет steam.exe, пустой SteamDir', async () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-empty-'));
  const { deps } = fakeDeps();
  await assert.rejects(
    switchSteamAccount({ steamDir: emptyDir, account: { login: 'x', password: 'y' }, backupRoot: path.join(emptyDir, 'b'), deps }),
    (err) => err.code === 'LOGINUSERS_NOT_FOUND',
  );
  await assert.rejects(
    switchSteamAccount({ steamDir: '', account: { login: 'x' }, deps }),
    (err) => err.code === 'STEAM_NOT_FOUND',
  );
  const dir = makeSteamDir();
  fs.unlinkSync(path.join(dir, 'steam.exe'));
  await assert.rejects(
    switchSteamAccount({ steamDir: dir, account: { login: 'beta', steamId64: '76561198000000002' }, backupRoot: path.join(dir, 'b'), deps }),
    (err) => err.code === 'STEAM_EXE_NOT_FOUND',
  );
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(emptyDir, { recursive: true, force: true });
});

test('planLoginUsersSwitch: чистая функция, сопоставление по логину без учёта регистра', () => {
  const root = parseVdf(LOGIN_USERS);
  const plan = planLoginUsersSwitch({ usersRoot: root, account: { login: 'BETA' }, nowMs: 1700001000000 });
  assert.equal(plan.steamId, '76561198000000002');
  assert.equal(plan.login, 'beta');
  assert.equal(plan.created, false);
  assert.equal(plan.hasSavedSession, true);
  assert.equal(plan.changed, true);
  const current = findCurrentAutoLogin(root.users);
  assert.equal(current.login, 'beta');
  assert.equal(root.users['76561198000000002'].AccountName, 'beta');
  assert.equal(getKey(root.users['76561198000000001'], 'AutoLogin'), '0');
});

test('CRLF в loginusers.vdf сохраняется', async () => {
  const crlf = LOGIN_USERS.replace(/\n/g, '\r\n');
  const dir = makeSteamDir(crlf);
  const { deps } = fakeDeps();
  await switchSteamAccount({ steamDir: dir, account: { login: 'beta', steamId64: '76561198000000002' }, backupRoot: path.join(dir, 'b'), dryRun: true, deps });
  const raw = fs.readFileSync(path.join(dir, 'config', 'loginusers.vdf'), 'utf8');
  assert.ok(raw.includes('\r\n'));
  assert.equal(stringifyRoundtrip(raw), true);
  fs.rmSync(dir, { recursive: true, force: true });
  function stringifyRoundtrip(text) {
    return JSON.stringify(parseVdf(text)) === JSON.stringify(parseVdf(stringifyVdf(parseVdf(text), { eol: '\r\n' })));
  }
});


const SHARED = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");

test("вход по токену: ключ уже есть в local.vdf — запуск без -login, RememberPassword=1", async () => {
  const dir = makeSteamDir();
  const { deps, calls } = fakeDeps({ hasStoredToken: (login) => login === "gamma" });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: "gamma", steamId64: "76561198000000003" },
    backupRoot: path.join(dir, "backups"),
    deps,
  });
  assert.equal(result.tokenLogin, true);
  assert.equal(result.launchedWithLogin, false);
  assert.equal(calls.launch.length, 1);
  assert.deepEqual(calls.launch[0].args, []);
  assert.equal(calls.writeTokens.length, 0, "существующий в Steam токен не перезаписывается");
  assert.deepEqual(calls.configAccounts, [{ dir, login: "gamma", steamId64: "76561198000000003" }]);
  assert.equal(calls.setAutoLogin, "gamma");
  const users = readUsers(dir);
  assert.equal(getKey(users["76561198000000003"], "AutoLogin"), "1");
  assert.equal(getKey(users["76561198000000003"], "RememberPassword"), "1");
  assert.equal(result.message, "Steam запущен с выбранным аккаунтом.");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("вход по токену: свежий токен по паролю и Guard пишется в Steam и сохраняется в vault", async () => {
  const dir = makeSteamDir();
  const freshToken = makeToken("76561198000000099");
  const { deps, calls } = fakeDeps({ fetchedToken: freshToken });
  const saved = [];
  const result = await switchSteamAccount({
    steamDir: dir,
    account: {
      login: "delta",
      steamId64: "76561198000000099",
      password: "DeltaPass1",
      sharedSecret: SHARED,
    },
    backupRoot: path.join(dir, "backups"),
    deps,
    onToken: (token) => saved.push(token),
  });
  assert.equal(result.tokenLogin, true);
  assert.equal(result.launchedWithLogin, false);
  assert.deepEqual(calls.tokenFetches, ["delta"]);
  assert.deepEqual(saved, [freshToken], "новый токен передаётся для сохранения в vault");
  assert.deepEqual(calls.writeTokens, [{ login: "delta", token: freshToken }]);
  assert.deepEqual(calls.configAccounts, [{ dir, login: "delta", steamId64: "76561198000000099" }]);
  assert.equal(calls.setAutoLogin, "delta");
  assert.equal(calls.launch.length, 1);
  assert.deepEqual(calls.launch[0].args, []);
  const users = readUsers(dir);
  assert.equal(getKey(users["76561198000000099"], "AutoLogin"), "1");
  assert.equal(getKey(users["76561198000000099"], "RememberPassword"), "1");
  assert.equal(getKey(users["76561198000000001"], "AutoLogin"), "0");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("вход по токену: токен из vault записывается в local.vdf без нового входа", async () => {
  const dir = makeSteamDir();
  const vaultToken = makeToken("76561198000000003");
  const { deps, calls } = fakeDeps({
    obtainRefreshToken: async () => { throw new Error("не должен вызываться"); },
  });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: "gamma", steamId64: "76561198000000003", steamRefreshToken: vaultToken },
    backupRoot: path.join(dir, "backups"),
    deps,
  });
  assert.equal(result.tokenLogin, true);
  assert.deepEqual(calls.writeTokens, [{ login: "gamma", token: vaultToken }]);
  assert.deepEqual(calls.launch[0].args, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("вход по токену: просроченный токен из vault игнорируется и запрашивается свежий", async () => {
  const dir = makeSteamDir();
  const oldToken = makeToken("76561198000000003", Math.floor(Date.parse("2026-01-01T00:00:00Z") / 1000));
  const freshToken = makeToken("76561198000000003");
  const { deps, calls } = fakeDeps({ fetchedToken: freshToken });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: "gamma", steamId64: "76561198000000003", password: "GammaPass!", sharedSecret: SHARED, steamRefreshToken: oldToken },
    backupRoot: path.join(dir, "backups"),
    deps,
  });
  assert.equal(result.tokenLogin, true);
  assert.deepEqual(calls.tokenFetches, ["gamma"]);
  assert.deepEqual(calls.writeTokens, [{ login: "gamma", token: freshToken }]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("вход по токену: ошибка получения токена прерывает переключение, Steam не запускается", async () => {
  const dir = makeSteamDir();
  const loginUsers = path.join(dir, "config", "loginusers.vdf");
  const before = fs.readFileSync(loginUsers, "utf8");
  const failure = new Error("Не удалось получить токен входа Steam: Invalid Password");
  failure.code = "STEAM_TOKEN_FAILED";
  const { deps, calls } = fakeDeps({ obtainRefreshToken: async () => { throw failure; } });
  await assert.rejects(
    switchSteamAccount({
      steamDir: dir,
      account: { login: "gamma", steamId64: "76561198000000003", password: "BadPass", sharedSecret: SHARED },
      backupRoot: path.join(dir, "backups"),
      deps,
    }),
    (err) => err.code === "STEAM_TOKEN_FAILED",
  );
  assert.equal(calls.launch.length, 0);
  assert.equal(calls.setAutoLogin, null);
  assert.equal(calls.writeTokens.length, 0);
  assert.equal(fs.readFileSync(loginUsers, "utf8"), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("вход по токену: если получение токена отключено в тестовом режиме — запасной запуск с -login", async () => {
  const dir = makeSteamDir();
  const disabled = new Error("disabled");
  disabled.code = "TOKEN_FETCH_DISABLED";
  const { deps, calls } = fakeDeps({ obtainRefreshToken: async () => { throw disabled; } });
  const result = await switchSteamAccount({
    steamDir: dir,
    account: { login: "delta", steamId64: "76561198000000099", password: "DeltaPass1", sharedSecret: SHARED },
    backupRoot: path.join(dir, "backups"),
    deps,
  });
  assert.equal(result.tokenLogin, false);
  assert.equal(result.launchedWithLogin, true);
  assert.deepEqual(calls.launch[0].args, ["-login", "delta", "DeltaPass1"]);
  assert.equal(calls.writeTokens.length, 0);
  assert.equal(getKey(readUsers(dir)["76561198000000099"], "RememberPassword"), "0");
  fs.rmSync(dir, { recursive: true, force: true });
});
