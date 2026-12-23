'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const steamTotp = require('steam-totp');
const {
  generateSteamGuard,
  decodeSharedSecret,
  isValidSharedSecret,
  normalizeSteamId,
  parseMaFileText,
} = require('../src/main/sda');

const SECRET_A = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
const SECRET_B = Buffer.from('SteamGuardTestSecret-0123456789').toString('base64');

test('Steam Guard TOTP совпадает с эталонной библиотекой steam-totp', () => {
  const originalNow = Date.now;
  const fixedTimes = [1700000000000, 1710000123000, 1741957554000, 1766300000000];
  try {
    for (const fixed of fixedTimes) {
      Date.now = () => fixed;
      for (const secret of [SECRET_A, SECRET_B]) {
        for (const offset of [0, 30, -30, 3600]) {
          const ours = generateSteamGuard(secret, offset, fixed);
          const reference = steamTotp.generateAuthCode(secret, offset);
          assert.equal(ours.code, reference, `time=${fixed} offset=${offset}`);
          assert.equal(ours.code.length, 5);
          assert.match(ours.code, /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/);
          assert.ok(ours.secondsRemaining >= 1 && ours.secondsRemaining <= 30);
        }
      }
    }
  } finally {
    Date.now = originalNow;
  }
});

test('Steam Guard: границы 30-секундного окна', () => {
  const atBoundary = generateSteamGuard(SECRET_A, 0, 1700000040000);
  assert.equal(atBoundary.secondsRemaining, 30);
  const justBefore = generateSteamGuard(SECRET_A, 0, 1700000039000);
  assert.equal(justBefore.secondsRemaining, 1);
  const beforeBoundary = generateSteamGuard(SECRET_A, 0, 1700000029000);
  assert.notEqual(beforeBoundary.code, atBoundary.code);
  const nextWindow = generateSteamGuard(SECRET_A, 0, 1700000070000);
  assert.notEqual(nextWindow.code, atBoundary.code);
});

test('decodeSharedSecret: base64, base64url, hex; ошибки', () => {
  assert.equal(decodeSharedSecret(SECRET_A).length, 32);
  const urlSafe = SECRET_A.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.deepEqual(decodeSharedSecret(urlSafe), decodeSharedSecret(SECRET_A));
  const hex = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString('hex');
  assert.equal(decodeSharedSecret(hex).toString('utf8'), '0123456789abcdef0123456789abcdef');
  assert.equal(isValidSharedSecret('not-base64!!!'), false);
  assert.equal(isValidSharedSecret(''), false);
  assert.equal(isValidSharedSecret('AAAA'), false);
  assert.throws(() => generateSteamGuard('bad!!!secret'), /Shared Secret/);
});

test('normalizeSteamId: SteamID64, accountID32, SteamID3', () => {
  assert.deepEqual(normalizeSteamId('76561198000000001'), {
    steamId64: '76561198000000001',
    accountId32: '39734273',
    steamId3: '[U:1:39734273]',
  });
  assert.equal(normalizeSteamId('39734273').steamId64, '76561198000000001');
  assert.equal(normalizeSteamId('[U:1:39734273]').steamId64, '76561198000000001');
  assert.equal(normalizeSteamId('U:1:39734273').steamId64, '76561198000000001');
  assert.equal(normalizeSteamId('garbage'), null);
  assert.equal(normalizeSteamId(''), null);
  assert.equal(normalizeSteamId('0'), null);
  assert.equal(normalizeSteamId('123').accountId32, '123');
  assert.equal(normalizeSteamId('999999999999999999999999'), null);
});

test('parseMaFileText: SDA maFile со всеми полями', () => {
  const maFile = {
    shared_secret: SECRET_A,
    serial_number: '123',
    revocation_code: 'R12345',
    uri: 'otpauth://totp/Steam:login?secret=x&issuer=Steam',
    server_time: 1741957554,
    account_name: 'login',
    token_gid: 'gid',
    identity_secret: SECRET_B,
    secret_1: 'secret',
    status: 1,
    device_id: 'android:abc',
    fully_enrolled: true,
    Session: { SteamID: '76561198000000001', SteamLoginSecure: 'x' },
  };
  const parsed = parseMaFileText(JSON.stringify(maFile));
  assert.equal(parsed.login, 'login');
  assert.equal(parsed.steamId64, '76561198000000001');
  assert.equal(parsed.sharedSecret, SECRET_A);
  assert.equal(parsed.mfa.identitySecret, SECRET_B);
  assert.equal(parsed.mfa.deviceId, 'android:abc');
  assert.equal(parsed.mfa.revokeCode, 'R12345');
  assert.equal(parsed.mfa.steamId, '76561198000000001');
  assert.equal(parsed.mfa.fullyEnrolled, true);
  assert.deepEqual(parsed.warnings, []);
});

test('parseMaFileText: ошибки', () => {
  assert.throws(() => parseMaFileText('not json'), /корректным JSON/);
  assert.throws(() => parseMaFileText('{}'), /отсутствует shared_secret/);
  assert.throws(() => parseMaFileText(JSON.stringify({ shared_secret: 'bad!!!', account_name: 'x' })), /Shared Secret/);
});
