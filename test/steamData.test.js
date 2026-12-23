'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanSteamData } = require('../src/main/steamData');
const { inspectSteamDir } = require('../src/main/steamLocator');

const SHARED_A = Buffer.from('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa').toString('base64');
const SHARED_B = Buffer.from('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb').toString('base64');
const IDENTITY_B = Buffer.from('cccccccccccccccccccccccccccccccc').toString('base64');

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function makeSteamData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-data-'));
  write(path.join(dir, 'config', 'loginusers.vdf'), `"users"
{
\t"76561198000000001"
\t{
\t\t"AccountName"\t\t"alpha"
\t\t"PersonaName"\t\t"Alpha Persona"
\t\t"RememberPassword"\t\t"1"
\t\t"AutoLogin"\t\t"1"
\t\t"timestamp"\t\t"1700000000"
\t}
\t"76561198000000002"
\t{
\t\t"AccountName"\t\t"beta"
\t\t"PersonaName"\t\t"Beta Persona"
\t\t"RememberPassword"\t\t"0"
\t\t"AutoLogin"\t\t"0"
\t\t"timestamp"\t\t"1700000100"
\t}
}
`);
  write(path.join(dir, 'config', 'config.vdf'), `"InstallConfigStore"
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
\t\t\t\t\t"gamma" { "SteamID" "76561198000000099" }
\t\t\t\t}
\t\t\t}
\t\t}
\t}
}
`);
  // Текстовый файл в 19-полевом формате: alpha, бета и аккаунт со своим разделителем ';'.
  const alphaFields = ['alpha', 'AlphaPass', 'alpha@example.com', 'AlphaMailPass', '', '', '', '', '', '', 'https://steamcommunity.com/profiles/76561198000000001', '', '', '', '', '', SHARED_A, 'alpha.maFile', ''];
  write(path.join(dir, 'accounts.txt'), [
    alphaFields.join(':'),
    'beta;BetaPass;beta@example.com;;;',
    '# comment',
    '',
  ].join('\n'));
  // Расширенный 18-полевой формат (как у файла магазина) с встроенным maFile.
  const maFile = {
    shared_secret: SHARED_B,
    serial_number: '111',
    revocation_code: 'R55555',
    uri: 'otpauth://totp/Steam:delta?secret=x&issuer=Steam',
    account_name: 'delta',
    identity_secret: IDENTITY_B,
    device_id: 'android:delta-device',
    fully_enrolled: true,
    Session: { SteamID: '76561198000000004', SteamLoginSecure: 'x' },
  };
  const links = 'https://steamcommunity.com/profiles/76561198000000004 https://lzt.market/1/steam-preview';
  write(path.join(dir, 'shop', 'delta.txt'), [
    'delta:DeltaPass:::::::https://steamcommunity.com/profiles/76561198000000004:' + links + '::Canada:delta@outlook.com:DeltaMail:' + SHARED_B + ':' + JSON.stringify(maFile) + ':' + IDENTITY_B + ':',
  ].join('\n'));

  // SDA maFiles: один совпадает с alpha из accounts.txt, второй — новый.
  write(path.join(dir, 'maFiles', 'alpha.maFile'), JSON.stringify({
    shared_secret: SHARED_A,
    account_name: 'alpha',
    identity_secret: 'alpha-identity',
    device_id: 'android:alpha',
    Session: { SteamID: '76561198000000001' },
    fully_enrolled: true,
  }));
  write(path.join(dir, 'maFiles', 'epsilon.maFile'), JSON.stringify({
    shared_secret: Buffer.from('eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee').toString('base64'),
    account_name: 'epsilon',
    identity_secret: 'eps-identity',
    steamid: '76561198000000005',
    fully_enrolled: true,
  }));
  write(path.join(dir, 'maFiles', 'manifest.json'), JSON.stringify({ maFiles: ['alpha.maFile', 'epsilon.maFile'] }));

  // JSON-экспорт и ssfn-мусор.
  write(path.join(dir, 'export.json'), JSON.stringify([{ login: 'zeta', password: 'ZetaPass', email: 'zeta@example.com' }]));
  write(path.join(dir, 'ssfn1234567890'), 'ssfn');
  write(path.join(dir, 'ssfn1234567891'), 'ssfn');
  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'not-an-account', version: '1.0.0' }));
  write(path.join(dir, 'notes.txt'), 'Просто заметка без аккаунтов');
  write(path.join(dir, 'empty.maFile'), '{"account_name":"broken"}');
  return dir;
}

test('scanSteamData: SteamData + maFiles + txt + json + ssfn', () => {
  const dir = makeSteamData();
  const { accounts, stats } = scanSteamData(dir);

  assert.equal(stats.filesScanned > 10, true);
  assert.equal(stats.loginUsersFiles, 1);
  assert.equal(stats.configFiles, 1);
  assert.equal(stats.sdaFiles, 2);
  assert.equal(stats.manifestFiles, 1);
  assert.equal(stats.ssfnFiles, 2);
  assert.ok(stats.errors.some((error) => error.file.endsWith('empty.maFile')));
  assert.equal(accounts.some((a) => a.login === 'package' || a.login === 'not-an-account'), false);

  const byLogin = Object.fromEntries(accounts.map((a) => [a.login, a]));

  // alpha: текстовый пароль + Steam-персона + SDA-секрет + SteamID.
  const alpha = byLogin.alpha;
  assert.ok(alpha);
  assert.equal(alpha.password, 'AlphaPass');
  assert.equal(alpha.email, 'alpha@example.com');
  assert.equal(alpha.emailPassword, 'AlphaMailPass');
  assert.equal(alpha.accountUsername, 'Alpha Persona');
  assert.equal(alpha.steamId64, '76561198000000001');
  assert.equal(alpha.sharedSecret, SHARED_A);
  assert.equal(alpha.mfa.identitySecret, 'alpha-identity');
  assert.equal(alpha.mfa.deviceId, 'android:alpha');
  assert.equal(alpha.savedSession, true);
  assert.ok(alpha.sources.includes('steam') && alpha.sources.includes('sda') && alpha.sources.includes('text'));

  // beta: разделитель ';' и объединение с loginusers.
  const beta = byLogin.beta;
  assert.equal(beta.password, 'BetaPass');
  assert.equal(beta.email, 'beta@example.com');
  assert.equal(beta.accountUsername, 'Beta Persona');
  assert.equal(beta.steamId64, '76561198000000002');
  assert.equal(beta.savedSession, false);
  assert.equal(beta.mfa, null);

  // gamma: только из config.vdf (логин + SteamID).
  assert.equal(byLogin.gamma.steamId64, '76561198000000099');
  assert.equal(byLogin.gamma.password, '');

  // delta: расширенный формат со встроенным maFile и страной.
  const delta = byLogin.delta;
  assert.ok(delta);
  assert.equal(delta.password, 'DeltaPass');
  assert.equal(delta.email, 'delta@outlook.com');
  assert.equal(delta.emailPassword, 'DeltaMail');
  assert.equal(delta.country, 'Canada');
  assert.equal(delta.accountId, '76561198000000004');
  assert.equal(delta.accountLink, 'https://steamcommunity.com/profiles/76561198000000004');
  assert.equal(delta.marketLink, 'https://lzt.market/1/steam-preview');
  assert.equal(delta.mfa.identitySecret, IDENTITY_B);
  assert.equal(delta.mfa.deviceId, 'android:delta-device');
  assert.equal(delta.mfa.revokeCode, 'R55555');

  // epsilon: только maFile.
  const epsilon = byLogin.epsilon;
  assert.equal(epsilon.password, '');
  assert.equal(epsilon.steamId64, '76561198000000005');
  assert.equal(epsilon.mfa.identitySecret, 'eps-identity');

  // zeta: из export.json.
  assert.equal(byLogin.zeta.password, 'ZetaPass');

  assert.equal(accounts.length, 6);
  assert.equal(stats.totalAccounts, 6);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scanSteamData: несуществующая папка и папка без аккаунтов', () => {
  assert.throws(() => scanSteamData('C:\\definitely-no-such-folder-xyz'), /Папка не найдена/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-empty-data-'));
  const { accounts, stats } = scanSteamData(empty);
  assert.equal(accounts.length, 0);
  assert.equal(stats.totalAccounts, 0);
  fs.rmSync(empty, { recursive: true, force: true });
});

test('inspectSteamDir распознаёт папку Steam', () => {
  const dir = makeSteamData();
  fs.writeFileSync(path.join(dir, 'steam.exe'), 'fake', 'utf8');
  fs.mkdirSync(path.join(dir, 'userdata'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'steamui'), { recursive: true });
  const info = inspectSteamDir(dir);
  assert.equal(info.valid, true);
  assert.equal(info.exe, path.join(dir, 'steam.exe'));
  assert.equal(info.hasLoginUsers, true);
  assert.equal(info.hasSteamUi, true);
  assert.equal(info.hasUserdata, true);
  assert.equal(inspectSteamDir(path.join(dir, 'nope')).valid, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
