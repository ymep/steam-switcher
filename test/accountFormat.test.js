'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  parseAccountLine,
  parseAccountText,
  formatAccountLine,
  formatAccounts,
  detectDelimiter,
  splitLineFields,
  tokenize,
} = require('../src/main/accountFormat');
const { FIELD_KEYS } = require('../src/main/fields');

const SHARED = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
const IDENTITY = Buffer.from('fedcba9876543210fedcba9876543210').toString('base64');

function canonicalFields(overrides = {}) {
  const base = {
    login: 'demo_login',
    password: 'P@ss:word',
    email: 'demo@example.com',
    emailPassword: 'mail-pass',
    oldEmailPassword: 'old-mail-pass',
    securityAnswer: 'Fluffy',
    recoveryEmail: 'recovery@example.com',
    recoveryEmailPassword: 'recovery-pass',
    itemId: '1234567890',
    marketLink: 'https://market.example.com/item/1234567890',
    accountLink: 'https://steamcommunity.com/profiles/76561198000000001',
    accountLinks: 'https://steamcommunity.com/profiles/76561198000000001 https://lzt.market/1/steam-preview',
    accountId: '76561198000000001',
    accountUsername: 'Demo Persona',
    tempEmail: 'temp@example.com',
    tempEmailPassword: 'temp-pass',
    sharedSecret: SHARED,
    mfaFile: 'demo.maFile',
    twoFa: 'enabled',
  };
  return { ...base, ...overrides };
}

test('канонический формат из 19 полей: парсинг и сериализация', () => {
  const input = canonicalFields();
  // Двоеточие в пароле и пробелы в ссылках должны выживать.
  const line = formatAccountLine(input);
  assert.match(line, /"P@ss:word"/);
  const parsed = parseAccountLine(line);
  for (const key of FIELD_KEYS) assert.equal(parsed[key], input[key], `поле ${key}`);
  assert.equal(parsed.mfa.sharedSecret, SHARED);
  assert.equal(parsed._format, 'standard');
  assert.deepEqual(parsed._warnings, []);
  assert.equal(formatAccountLine(parsed), line);
});

test('разделители : ; | _ и табуляция поддерживаются и автоопределяются', () => {
  const base = ['demologin', 'secret-pass', 'demo@example.com', 'mail-pass'];
  for (const delim of [':', ';', '|', '_']) {
    const line = base.join(delim);
    assert.equal(detectDelimiter(line), delim, `автоопределение для ${delim}`);
    const parsed = parseAccountLine(line);
    assert.equal(parsed.login, 'demologin');
    assert.equal(parsed.password, 'secret-pass');
    assert.equal(parsed.email, 'demo@example.com');
    assert.equal(parsed.emailPassword, 'mail-pass');
    assert.equal(parsed._delimiter, delim);

    const forced = parseAccountLine(line, { delimiter: delim });
    assert.equal(forced.login, 'demologin');
  }

  // Подчёркивания внутри логина требуют явного выбора разделителя.
  const ambiguous = parseAccountLine('demo_login;secret;mail@example.com', { delimiter: ';' });
  assert.equal(ambiguous.login, 'demo_login');
  assert.equal(ambiguous._delimiter, ';');

  const tsv = ['demo_login', 'pass', ...Array(17).fill('')].join('\t');
  assert.equal(detectDelimiter(tsv), '\t');
  assert.equal(parseAccountLine(tsv).login, 'demo_login');
});

test('принудительный разделитель не даёт автоопределению переключиться', () => {
  const line = 'login_with_underscores;p@ss;mail@example.com';
  const auto = parseAccountLine(line);
  assert.equal(auto._delimiter, ';');
  assert.equal(auto.login, 'login_with_underscores');
  const forced = parseAccountLine(line, { delimiter: ';' });
  assert.equal(forced.login, 'login_with_underscores');
  // Явно неверный разделитель даёт одно поле — должна быть ошибка.
  assert.throws(() => parseAccountLine(line, { delimiter: '|' }), /минимум два поля/);
  assert.throws(() => parseAccountLine('a|b', { delimiter: ';' }), /минимум два поля/);
});

test('JSON и кавычки защищают разделители внутри полей', () => {
  const fields = ['demo_login', '"pass:with:colons"', '', '', '', '', '', '', '', '', '', '', '', '', '', '', SHARED, '{"shared_secret":"' + SHARED + '","device_id":"android:1"}', ''];
  const line = fields.join(':');
  const parsed = parseAccountLine(line);
  assert.equal(parsed.password, 'pass:with:colons');
  assert.equal(parsed.login, 'demo_login');
  assert.equal(parsed.mfa.sharedSecret, SHARED);
  assert.equal(parsed.mfa.deviceId, 'android:1');

  const quoted = parseAccountLine('demo_login:"pa:ss;word":demo@example.com', { delimiter: ':' });
  assert.equal(quoted.password, 'pa:ss;word');
  assert.equal(quoted.email, 'demo@example.com');
});

test('URL со схемой и портом не ломают разбиение по двоеточию', () => {
  const line = 'demo_login:pass' + ':'.repeat(9) + 'https://steamcommunity.com/profiles/76561198000000001:https://example.com:8443/path?x=1';
  const parts = splitLineFields(line, ':');
  assert.equal(parts.length, 12);
  assert.equal(parts[10], 'https://steamcommunity.com/profiles/76561198000000001');
  assert.equal(parts[11], 'https://example.com:8443/path?x=1');
  const parsed = parseAccountLine(line);
  assert.equal(parsed.accountLink, 'https://steamcommunity.com/profiles/76561198000000001');
  assert.equal(parsed.accountLinks, 'https://example.com:8443/path?x=1');
  assert.equal(parsed.accountId, '76561198000000001');
});

test('расширенный 18-полевой формат со встроенным maFile (как в файле магазина)', () => {
  const maFile = {
    shared_secret: SHARED,
    serial_number: '1234567890',
    revocation_code: 'R12345',
    uri: 'otpauth://totp/Steam:shop_login?secret=ABC&issuer=Steam',
    account_name: 'shop_login',
    token_gid: 'abc123',
    identity_secret: IDENTITY,
    status: 1,
    device_id: 'android:11111111-2222-3333-4444-555555555555',
    fully_enrolled: true,
    Session: { SteamID: '76561198000000042', SteamLoginSecure: 'x' },
  };
  const links = 'https://steamcommunity.com/profiles/76561198000000042 https://steamcommunity.com/profiles/76561198000000042/games/?tab=all https://lzt.market/244947952/steam-preview?type=profiles https://lzt.market/244947952/steam-preview?type=games';
  const fields = [
    'shop_login', 'ShopPass123', '', '', '', '', '', '',
    'https://steamcommunity.com/profiles/76561198000000042', links, '', 'Canada',
    'mail@outlook.com', 'MailPass123', SHARED, JSON.stringify(maFile), IDENTITY, '',
  ];
  const line = fields.join(':');
  assert.equal(splitLineFields(line, ':').length, 18);

  const parsed = parseAccountLine(line);
  assert.equal(parsed._format, 'extended');
  assert.equal(parsed.login, 'shop_login');
  assert.equal(parsed.password, 'ShopPass123');
  assert.equal(parsed.email, 'mail@outlook.com');
  assert.equal(parsed.emailPassword, 'MailPass123');
  assert.equal(parsed.country, 'Canada');
  assert.equal(parsed.extra.country, 'Canada');
  assert.equal(parsed.accountLink, 'https://steamcommunity.com/profiles/76561198000000042');
  assert.equal(parsed.accountLinks, links);
  assert.equal(parsed.marketLink, 'https://lzt.market/244947952/steam-preview?type=profiles');
  assert.equal(parsed.accountId, '76561198000000042');
  assert.equal(parsed.sharedSecret, SHARED);
  assert.equal(parsed.mfa.identitySecret, IDENTITY);
  assert.equal(parsed.mfa.deviceId, 'android:11111111-2222-3333-4444-555555555555');
  assert.equal(parsed.mfa.revokeCode, 'R12345');
  assert.equal(parsed.mfa.steamId, '76561198000000042');
  assert.equal(parsed.mfa.accountName, 'shop_login');
  assert.equal(parsed.twoFa, '');
  assert.match(parsed.mfaFile, /^\{.*"shared_secret"/);

  // Экспорт в 19-полевой формат и повторный импорт сохраняют ключевые данные.
  const roundtrip = parseAccountText(formatAccountLine(parsed)).accounts[0];
  assert.equal(roundtrip.login, 'shop_login');
  assert.equal(roundtrip.email, 'mail@outlook.com');
  assert.equal(roundtrip.emailPassword, 'MailPass123');
  assert.equal(roundtrip.accountId, '76561198000000042');
  assert.equal(roundtrip.sharedSecret, SHARED);
  assert.equal(roundtrip.mfa.identitySecret, IDENTITY);
  assert.equal(roundtrip.mfaFile, JSON.stringify(maFile));
});

test('расширенный формат с разделителями ; | _', () => {
  const maFile = { shared_secret: SHARED, account_name: 'd2', Session: { SteamID: '76561198000000002' }, identity_secret: IDENTITY };
  const fields = ['d2', 'pw', '', '', '', '', '', '', 'https://steamcommunity.com/profiles/76561198000000002', '', '', 'Kazakhstan', 'd2@example.com', 'mp', SHARED, JSON.stringify(maFile), IDENTITY, ''];
  for (const delim of [';', '|', '_']) {
    const line = fields.join(delim);
    const parsed = parseAccountLine(line);
    assert.equal(parsed._format, 'extended', `формат для ${delim}`);
    assert.equal(parsed.login, 'd2');
    assert.equal(parsed.email, 'd2@example.com');
    assert.equal(parsed.country, 'Kazakhstan');
    assert.equal(parsed.mfa.sharedSecret, SHARED);
    assert.equal(parsed.mfa.identitySecret, IDENTITY);
    assert.equal(parsed.accountId, '76561198000000002');
  }
});

test('JSON-массив, объект с accounts и JSONL', () => {
  const jsonArray = JSON.stringify([
    { account_name: 'json_one', password: 'p1', email: 'one@example.com', shared_secret: SHARED, steamid: '76561198000000010' },
    { login: 'json_two', password: 'p2', account_id: '[U:1:3]' },
  ]);
  const arr = parseAccountText(jsonArray);
  assert.equal(arr.errors.length, 0);
  assert.equal(arr.accounts.length, 2);
  assert.equal(arr.accounts[0].login, 'json_one');
  assert.equal(arr.accounts[0].steamId64, '76561198000000010');
  assert.equal(arr.accounts[0].mfa.sharedSecret, SHARED);
  assert.equal(arr.accounts[1].accountId, '76561197960265731');

  const wrapped = parseAccountText(JSON.stringify({ accounts: [{ login: 'wrapped', password: 'p' }] }));
  assert.equal(wrapped.accounts[0].login, 'wrapped');

  const jsonl = '{"login":"line_one","password":"p1"}\n{"login":"line_two","password":"p2"}';
  const lines = parseAccountText(jsonl);
  assert.equal(lines.accounts.length, 2);
  assert.equal(lines.accounts[1].login, 'line_two');
});

test('текст: комментарии, пустые строки, ошибки и несколько разделителей', () => {
  const text = [
    '# комментарий',
    '',
    'first:pass1:first@example.com',
    'second;pass2;second@example.com',
    'third|pass3||mail3',
    'fourth_login_pass4_email@example.com_mailpass',
    'singleword',
    'no_delimiter_here',
  ].join('\n');
  const parsed = parseAccountText(text);
  assert.equal(parsed.lines, 6);
  assert.equal(parsed.accounts.length, 4);
  assert.equal(parsed.accounts[0].login, 'first');
  assert.equal(parsed.accounts[1].login, 'second');
  assert.equal(parsed.accounts[2].login, 'third');
  assert.equal(parsed.accounts[3].login, 'fourth');
  assert.equal(parsed.accounts[3].password, 'login');
  assert.equal(parsed.accounts[3]._delimiter, '_');
  // 'singleword' не содержит разделителя и не должен становиться аккаунтом.
  assert.ok(parsed.errors.some((error) => error.message.includes('минимум два поля')));
  // '_' в авторежиме не выбирается для коротких строк, чтобы 'no_delimiter_here' не стал аккаунтом.
  assert.equal(parsed.accounts.some((account) => account.login === 'no_delimiter_here' || account.login === 'no'), false);

  // Принудительный '_' работает и для короткой строки.
  const forced = parseAccountText('my_login_my_pass', { delimiter: '_' });
  assert.equal(forced.accounts.length, 1);
  assert.equal(forced.accounts[0].login, 'my');
  assert.equal(forced.accounts[0].password, 'login');
});

test('ошибки: отсутствие логина, незакрытая кавычка, незакрытый JSON', () => {
  assert.throws(() => parseAccountLine(':password'), /Не указан логин/);
  assert.throws(() => parseAccountLine('login:"unterminated'), /Незакрытая кавычка/);
  assert.throws(() => parseAccountLine('login:pass' + ':'.repeat(15) + '{"bad":'), (err) => err.code === 'UNCLOSED_JSON' || err.code === 'UNRECOGNIZED');
  const badJson = parseAccountText('{not json}');
  assert.equal(badJson.accounts.length, 0);
  assert.ok(badJson.errors.length >= 1);
});

test('formatAccounts и tokenize', () => {
  const accounts = [
    { login: 'a', password: 'p', email: '' },
    { login: 'b', password: 'p:2', email: 'b@example.com' },
  ];
  const text = formatAccounts(accounts);
  assert.equal(text.trim().split('\n').length, 2);
  const parsed = parseAccountText(text);
  assert.equal(parsed.accounts.length, 2);
  assert.equal(parsed.accounts[1].password, 'p:2');
  assert.deepEqual(tokenize('a;b;c'), ['a', 'b', 'c']);
});

test('некорректный shared_secret получает предупреждение и не создаёт mfa', () => {
  const fields = ['login', 'pass', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'not-base64!!!', '', ''];
  const parsed = parseAccountLine(fields.join(':'));
  assert.equal(parsed.sharedSecret, 'not-base64!!!');
  assert.ok(parsed._warnings.some((w) => w.includes('Shared Secret')));
  assert.equal(parsed.mfa, null);
});

test('SteamID из ссылок и maFile подхватывается', () => {
  const a = parseAccountLine('login:pass' + ':'.repeat(9) + 'https://steamcommunity.com/profiles/76561198000000077:');
  assert.equal(a.accountId, '76561198000000077');
  assert.equal(a.accountLink, 'https://steamcommunity.com/profiles/76561198000000077');
  const b = parseAccountLine('login:pass' + ':'.repeat(9) + 'https://steamcommunity.com/id/customname:');
  assert.equal(b.accountId, '');
});
