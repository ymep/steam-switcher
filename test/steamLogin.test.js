'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  crc32,
  connectCacheKey,
  readConnectCacheEntries,
  upsertConnectCacheContent,
  ensureConfigAccount,
} = require('../src/main/steamLogin');
const {
  canObtainRefreshToken,
  decodeRefreshTokenPayload,
  isUsableRefreshToken,
  obtainSteamRefreshToken,
} = require('../src/main/steamToken');

const SHARED = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

function makeToken(sub, expSec = Math.floor(Date.parse('2027-07-21T00:00:00Z') / 1000)) {
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'EdDSA' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: 'steam', sub, aud: ['client', 'web', 'renew', 'derive'], exp: expSec, per: 1 })).toString('base64url');
  return `${header}.${payload}.signature`;
}

test('steamLogin: ключи ConnectCache совпадают с реальными ключами Steam', () => {
  assert.equal(crc32('terrnoy'), 0x16a336cd);
  assert.equal(connectCacheKey('terrnoy'), '16a336cd1');
  assert.equal(connectCacheKey('TerRnoy'), '16a336cd1');
  assert.equal(connectCacheKey('mownzall'), 'a3cc4a6d1');
  assert.equal(connectCacheKey('3c800'), 'dad7dfd11');
  assert.equal(connectCacheKey('zukrassupthatbitch5'), 'dcec61341');
  assert.equal(connectCacheKey('d2wildin'), 'ac615ae01');
});

test('steamLogin: чтение ConnectCache в многострочном и однострочном local.vdf', () => {
  const multiline = `"MachineUserConfigStore"
{
\t"Software"
\t{
\t\t"Valve"
\t\t{
\t\t\t"Steam"
\t\t\t{
\t\t\t\t"ConnectCache"
\t\t\t\t{
\t\t\t\t\t"16a336cd1"\t\t"AAAA"
\t\t\t\t\t"a3cc4a6d1"\t\t"BBBB"
\t\t\t\t}
\t\t\t}
\t\t}
\t}
}
`;
  const multiMap = readConnectCacheEntries(multiline);
  assert.equal(multiMap.get('16a336cd1'), 'AAAA');
  assert.equal(multiMap.get('a3cc4a6d1'), 'BBBB');
  assert.equal(multiMap.size, 2);

  const inline = '"MachineUserConfigStore" { "Software" { "Valve" { "Steam" { "ConnectCache" { "aaaa1111" "token-one" "bbbb2222" "token-two" } } } } }';
  const inlineMap = readConnectCacheEntries(inline);
  assert.equal(inlineMap.get('aaaa1111'), 'token-one');
  assert.equal(inlineMap.get('bbbb2222'), 'token-two');
  assert.equal(readConnectCacheEntries('').size, 0);
});

test('steamLogin: upsertConnectCacheContent сохраняет чужие токены и обновляет свой', () => {
  const base = `"MachineUserConfigStore"
{
\t"Software"
\t{
\t\t"Valve"
\t\t{
\t\t\t"Steam"
\t\t\t{
\t\t\t\t"ConnectCache"
\t\t\t\t{
\t\t\t\t\t"16a336cd1"\t\t"AAAA"
\t\t\t\t}
\t\t\t}
\t\t}
\t}
}
`;
  const added = upsertConnectCacheContent(base, 'dcec61341', 'HEX1');
  const map = readConnectCacheEntries(added);
  assert.equal(map.get('16a336cd1'), 'AAAA');
  assert.equal(map.get('dcec61341'), 'HEX1');
  assert.ok(added.includes('\n'), 'многострочный формат сохраняется');

  const updated = upsertConnectCacheContent(added, 'dcec61341', 'HEX2');
  const map2 = readConnectCacheEntries(updated);
  assert.equal(map2.get('dcec61341'), 'HEX2');
  assert.equal(map2.get('16a336cd1'), 'AAAA');
  assert.equal((updated.match(/"dcec61341"/g) || []).length, 1, 'дубль ключа не появляется');
});

test('steamLogin: upsertConnectCacheContent для однострочного файла и без блока ConnectCache', () => {
  const inline = '"MachineUserConfigStore" { "Software" { "Valve" { "Steam" { "ConnectCache" { "aaaa1111" "token-one" "bbbb2222" "token-two" } } } } }';
  const inlineAdded = upsertConnectCacheContent(inline, 'dcec61341', 'HEX');
  const inlineMap = readConnectCacheEntries(inlineAdded);
  assert.equal(inlineMap.get('aaaa1111'), 'token-one');
  assert.equal(inlineMap.get('bbbb2222'), 'token-two');
  assert.equal(inlineMap.get('dcec61341'), 'HEX');

  const noCache = `"MachineUserConfigStore"
{
\t"Software"
\t{
\t\t"Valve"
\t\t{
\t\t\t"Steam"
\t\t\t{
\t\t\t\t"AutoLoginUser"\t\t"terrnoy"
\t\t\t}
\t\t}
\t}
}
`;
  const created = upsertConnectCacheContent(noCache, 'dcec61341', 'HEX');
  const map = readConnectCacheEntries(created);
  assert.equal(map.get('dcec61341'), 'HEX');
  assert.ok(created.includes('"AutoLoginUser"'));

  const empty = readConnectCacheEntries(upsertConnectCacheContent('', 'dcec61341', 'HEX'));
  assert.equal(empty.get('dcec61341'), 'HEX');
});

test('steamLogin: ensureConfigAccount добавляет аккаунт в Accounts и не дублирует его', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cfg-'));
  const file = path.join(dir, 'config', 'config.vdf');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `"InstallConfigStore"
{
\t"Software"
\t{
\t\t"Valve"
\t\t{
\t\t\t"Steam"
\t\t\t{
\t\t\t\t"Accounts"
\t\t\t\t{
\t\t\t\t\t"terrnoy"
\t\t\t\t\t{
\t\t\t\t\t\t"SteamID"\t\t"76561199185365729"
\t\t\t\t\t}
\t\t\t\t}
\t\t\t}
\t\t}
\t}
}
`, 'utf8');

  assert.equal(ensureConfigAccount(dir, 'zukrassupthatbitch5', '76561198680060068'), true);
  let text = fs.readFileSync(file, 'utf8');
  assert.match(text, /"zukrassupthatbitch5"\s*\{\s*"SteamID"\s*"76561198680060068"\s*\}/);
  assert.match(text, /"terrnoy"\s*\{\s*"SteamID"\s*"76561199185365729"\s*\}/);
  // Повторный вызов ничего не меняет.
  assert.equal(ensureConfigAccount(dir, 'zukrassupthatbitch5', '76561198680060068'), true);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  // Существующий логин с другим SteamID обновляется, а не дублируется.
  assert.equal(ensureConfigAccount(dir, 'terrnoy', '76561198000000001'), true);
  text = fs.readFileSync(file, 'utf8');
  assert.equal((text.match(/"terrnoy"/g) || []).length, 1);
  assert.match(text, /"terrnoy"\s*\{\s*"SteamID"\s*"76561198000000001"/);
  assert.equal(ensureConfigAccount(dir, 'terrnoy', 'bad-id'), false);
  assert.equal(ensureConfigAccount(path.join(dir, 'missing'), 'x', '76561198000000001'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('steamLogin: ensureConfigAccount понимает однострочные блоки (формат e2e)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-cfg2-'));
  const file = path.join(dir, 'config', 'config.vdf');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `"InstallConfigStore"
{
\t"Software"
\t{
\t\t"Valve"
\t\t{
\t\t\t"Steam"
\t\t\t{
\t\t\t\t"Accounts"
\t\t\t\t{
\t\t\t\t\t"alpha" { "SteamID" "76561198000000001" }
\t\t\t\t\t"beta" { "SteamID" "76561198000000002" }
\t\t\t\t}
\t\t\t}
\t\t}
\t}
}
`, 'utf8');
  assert.equal(ensureConfigAccount(dir, 'beta', '76561198000000002'), true);
  assert.equal(ensureConfigAccount(dir, 'canada_shop', '76561198000000042'), true);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal((text.match(/"beta"/g) || []).length, 1);
  assert.match(text, /"canada_shop"\s*\{\s*"SteamID"\s*"76561198000000042"\s*\}/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('steamToken: проверка и разбор refresh-token', () => {
  const token = makeToken('76561198000000003');
  const payload = decodeRefreshTokenPayload(token);
  assert.equal(payload.sub, '76561198000000003');
  assert.equal(payload.iss, 'steam');
  assert.equal(isUsableRefreshToken(token, Date.parse('2026-12-21T12:00:00Z')), true);
  assert.equal(isUsableRefreshToken(token, Date.parse('2027-08-01T00:00:00Z')), false);
  const soon = makeToken('76561198000000003', Math.floor(Date.parse('2026-12-21T12:02:00Z') / 1000));
  assert.equal(isUsableRefreshToken(soon, Date.parse('2026-12-21T12:00:00Z')), false, 'запас 5 минут');
  assert.equal(isUsableRefreshToken('not-a-token'), false);
  assert.equal(isUsableRefreshToken(makeToken('123')), false);
  assert.equal(decodeRefreshTokenPayload('a.b'), null);
});

test('steamToken: canObtainRefreshToken требует логин, пароль и shared_secret', () => {
  assert.equal(canObtainRefreshToken({ login: 'a', password: 'p', sharedSecret: SHARED }), true);
  assert.equal(canObtainRefreshToken({ login: 'a', password: 'p', mfa: { sharedSecret: SHARED } }), true);
  assert.equal(canObtainRefreshToken({ login: 'a', password: 'p' }), false);
  assert.equal(canObtainRefreshToken({ login: 'a', sharedSecret: SHARED }), false);
  assert.equal(canObtainRefreshToken(null), false);
});

test('steamToken: obtainSteamRefreshToken использует SteamClient-сессию и дожидается authenticated', async () => {
  const created = [];
  class FakeSession {
    constructor(platformType, options) {
      this.platformType = platformType;
      this.options = options;
      this.listeners = new Map();
      this.refreshToken = undefined;
      this.startArgs = null;
      created.push(this);
    }
    once(event, fn) {
      const list = this.listeners.get(event) || [];
      list.push(fn);
      this.listeners.set(event, list);
    }
    on() {}
    removeAllListeners() { this.listeners.clear(); }
    emit(event, ...args) {
      for (const fn of this.listeners.get(event) || []) fn(...args);
    }
    async startWithCredentials(args) {
      this.startArgs = args;
      setTimeout(() => {
        this.refreshToken = makeToken('76561198000000003');
        this.emit('authenticated');
      }, 10);
    }
  }
  const steamSession = { LoginSession: FakeSession, EAuthTokenPlatformType: { SteamClient: 1 } };
  const token = await obtainSteamRefreshToken(
    { login: 'gamma', password: 'GammaPass1', sharedSecret: SHARED },
    { steamSession, timeoutMs: 2000 },
  );
  assert.equal(token, makeToken('76561198000000003'));
  assert.equal(created.length, 1);
  assert.equal(created[0].platformType, 1, 'platform type SteamClient');
  assert.equal(created[0].startArgs.accountName, 'gamma');
  assert.equal(created[0].startArgs.password, 'GammaPass1');
  assert.match(created[0].startArgs.steamGuardCode, /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/);

  await assert.rejects(
    obtainSteamRefreshToken({ login: 'gamma', password: 'GammaPass1' }, { steamSession }),
    (err) => err.code === 'NO_CREDENTIALS',
  );
});
