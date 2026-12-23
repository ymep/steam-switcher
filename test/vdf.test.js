'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVdf, stringifyVdf, getKey, setKey, findKey } = require('../src/main/vdf');
const { parseLoginUsersObject, parseConfigAccounts } = require('../src/main/steamReader');

const SAMPLE = `"users"
{
\t"76561198000000001"
\t{
\t\t"AccountName"\t\t"alpha"
\t\t"PersonaName"\t\t"Alpha \\"A\\""
\t\t"RememberPassword"\t\t"1"
\t\t"WantsOfflineMode"\t\t"0"
\t\t"SkipOfflineModeWarning"\t\t"0"
\t\t"AutoLogin"\t\t"1"
\t\t"timestamp"\t\t"1700000000"
\t}
\t"76561198000000002"
\t{
\t\t"AccountName"\t\t"beta"
\t\t"PersonaName"\t\t"Бета"
\t\t"RememberPassword"\t\t"0"
\t\t"AutoLogin"\t\t"0"
\t\t"timestamp"\t\t"1700000100"
\t}
}
`;

test('VDF: парсинг loginusers.vdf, экранирование и Unicode', () => {
  const root = parseVdf(SAMPLE);
  const users = root.users;
  assert.equal(Object.keys(users).length, 2);
  assert.equal(getKey(users['76561198000000001'], 'AccountName'), 'alpha');
  assert.equal(getKey(users['76561198000000001'], 'PersonaName'), 'Alpha "A"');
  assert.equal(getKey(users['76561198000000002'], 'PersonaName'), 'Бета');

  const parsed = parseLoginUsersObject(root);
  assert.equal(parsed['76561198000000001'].login, 'alpha');
  assert.equal(parsed['76561198000000001'].savedSession, true);
  assert.equal(parsed['76561198000000001'].autoLogin, true);
  assert.equal(parsed['76561198000000002'].savedSession, false);
  assert.equal(parsed['76561198000000002'].lastUsedAt, 1700000100 * 1000);
});

test('VDF: stringify -> parse сохраняет структуру', () => {
  const root = parseVdf(SAMPLE);
  const text = stringifyVdf(root, { eol: '\r\n' });
  assert.match(text, /\r\n/);
  const again = parseVdf(text);
  assert.deepEqual(again, root);
  assert.equal(JSON.stringify(again), JSON.stringify(root));
});

test('VDF: комментарии, BOM, неэкранированные ключи и пустые значения', () => {
  const text = '\uFEFF// comment\n"root"\n{\n  key "value with spaces"\n  "empty" ""\n  // inner\n  "num" "123"\n}\n';
  const parsed = parseVdf(text);
  assert.equal(parsed.root.key, 'value with spaces');
  assert.equal(parsed.root.empty, '');
  assert.equal(parsed.root.num, '123');
});

test('VDF: ошибки синтаксиса', () => {
  assert.throws(() => parseVdf('"a" { "b" "c"'), /закрывающей скобки/);
  assert.throws(() => parseVdf('"a" "b" }'), /закрывающая скобка/);
  assert.throws(() => parseVdf('"a" { "b" }'), /неожиданная закрывающая/);
  assert.throws(() => parseVdf('"a"'), /нет значения/);
});

test('VDF: getKey/setKey регистронезависимы и сохраняют исходный регистр', () => {
  const obj = { autoLogin: '0', AccountName: 'a' };
  assert.equal(findKey(obj, 'AUTOLOGIN'), 'autoLogin');
  assert.equal(getKey(obj, 'autologin'), '0');
  setKey(obj, 'AutoLogin', '1');
  assert.deepEqual(obj, { autoLogin: '1', AccountName: 'a' });
});

test('config.vdf: секция Accounts', () => {
  const text = `"InstallConfigStore"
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
}`;
  const parsed = parseConfigAccounts(parseVdf(text));
  assert.deepEqual(parsed, [
    { login: 'alpha', steamId64: '76561198000000001' },
    { login: 'beta', steamId64: '76561198000000002' },
  ]);
});
