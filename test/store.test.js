'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, sanitizeSettings, sanitizeCustomize, DEFAULT_CUSTOMIZE, DEFAULT_SETTINGS, sanitizeColumnOrder, sanitizeVacPartOrder } = require('../src/main/store');
const { createAesFallbackCodec } = require('../src/main/vault');
const { parseAccountText } = require('../src/main/accountFormat');

const SHARED = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
const SEED = 'unit-test-seed';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-store-'));
  const file = path.join(dir, 'vault.bin');
  const store = createStore({
    file,
    backupRoot: path.join(dir, 'backups'),
    codec: createAesFallbackCodec(SEED),
    fallbackSeed: SEED,
    now: () => Date.parse('2026-12-21T10:00:00Z'),
  });
  store.load();
  return { dir, file, store };
}

test('хранилище: создание, шифрование и повторная загрузка', () => {
  const { dir, file, store } = tempStore();
  const account = store.addAccount({ login: 'alpha', password: 'SuperSecretPassword', email: 'a@example.com', sharedSecret: SHARED });
  assert.equal(account.login, 'alpha');
  assert.equal(account.mfa.sharedSecret, SHARED);
  assert.equal(store.accounts.length, 1);

  const raw = fs.readFileSync(file, 'utf8');
  assert.equal(raw.includes('SuperSecretPassword'), false, 'пароль не должен лежать в файле открытым текстом');
  assert.equal(raw.includes('alpha'), false, 'логин не должен лежать в файле открытым текстом');
  const envelope = JSON.parse(raw);
  assert.equal(envelope.format, 'SWV1');
  assert.equal(envelope.codec, 'aes-256-gcm-fallback');

  const loaded = createStore({ file, codec: createAesFallbackCodec(SEED), fallbackSeed: SEED });
  loaded.load();
  assert.equal(loaded.accounts.length, 1);
  assert.equal(loaded.accounts[0].password, 'SuperSecretPassword');
  assert.equal(loaded.accounts[0].mfa.sharedSecret, SHARED);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('хранилище: неверный ключ не расшифровывает vault', () => {
  const { dir, file, store } = tempStore();
  store.addAccount({ login: 'alpha', password: 'p' });
  const wrong = createStore({ file, codec: createAesFallbackCodec('other-seed'), fallbackSeed: 'other-seed' });
  assert.throws(() => wrong.load(), /Не удалось расшифровать/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('аккаунты: дубликаты, обновление, избранное, удаление', () => {
  const { dir, store } = tempStore();
  const a = store.addAccount({ login: 'Alpha', password: 'p1', extra: { foo: 'bar' }, country: 'Canada' });
  assert.equal(a.country, 'Canada');
  assert.equal(a.extra.foo, 'bar');
  assert.throws(() => store.addAccount({ login: 'alpha', password: 'p2' }), /уже есть/);
  assert.throws(() => store.addAccount({ login: '', password: 'p2' }), /логин/i);
  assert.throws(() => store.addAccount({ login: 'gamma', accountId: '76561198000000001' }) && store.addAccount({ login: 'delta', accountId: '76561198000000001' }), /уже есть/);

  const b = store.updateAccount(a.id, { password: 'p2', note: 'заметка', email: 'a@example.com' });
  assert.equal(b.password, 'p2');
  assert.equal(b.email, 'a@example.com');
  assert.equal(b.login, 'Alpha');
  assert.equal(b.country, 'Canada');
  assert.throws(() => store.updateAccount('missing', { login: 'x' }), /не найден/);

  store.toggleFavorite(a.id);
  assert.equal(store.getAccount(a.id).favorite, true);
  const totalBefore = store.accounts.length;
  const removed = store.deleteAccounts(store.accounts.map((acc) => acc.id));
  assert.equal(removed.removed, totalBefore);
  assert.equal(removed.remaining, 0);
  assert.equal(store.accounts.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('импорт: объединение по логину и SteamID, ручной ввод не затирает пустыми полями', () => {
  const { dir, store } = tempStore();
  const parsedText = parseAccountText('alpha:pass1:alpha@example.com\nbeta|pass2').accounts;
  let result = store.mergeImported(parsedText, { source: 'text' });
  assert.equal(result.added, 2);
  assert.equal(result.total, 2);

  // Steam-импорт: тот же логин, но с SteamID и персоной — должен обновить, а не создать дубль.
  result = store.mergeImported([
    { login: 'alpha', accountId: '76561198000000001', accountUsername: 'Alpha Persona', savedSession: true, sources: ['steam'], lastUsedAt: '2026-12-20T00:00:00.000Z' },
    { login: 'gamma', accountId: '76561198000000003', accountUsername: 'Gamma', savedSession: false, sources: ['steam'] },
  ], { source: 'steam' });
  assert.equal(result.added, 1);
  assert.equal(result.updated, 1);
  assert.equal(store.accounts.length, 3);
  const alpha = store.accounts.find((account) => account.login === 'alpha');
  assert.equal(alpha.password, 'pass1');
  assert.equal(alpha.steamId64, '76561198000000001');
  assert.equal(alpha.accountUsername, 'Alpha Persona');
  assert.equal(alpha.savedSession, true);
  assert.ok(alpha.sources.includes('text') && alpha.sources.includes('steam'));

  // SDA-импорт заполняет shared secret, не удаляя пароль.
  result = store.mergeImported([
    { login: 'alpha', accountId: '76561198000000001', sharedSecret: SHARED, mfa: { sharedSecret: SHARED, identitySecret: 'idsecret', deviceId: 'android:1' }, sources: ['sda'], mfaFile: 'alpha.maFile' },
  ], { source: 'sda' });
  assert.equal(result.added, 0);
  assert.equal(result.updated, 1);
  const alphaAfter = store.accounts.find((account) => account.login === 'alpha');
  assert.equal(alphaAfter.password, 'pass1');
  assert.equal(alphaAfter.mfa.sharedSecret, SHARED);
  assert.equal(alphaAfter.mfa.identitySecret, 'idsecret');
  assert.equal(alphaAfter.mfaFile, 'alpha.maFile');

  // Текстовый импорт без sharedSecret и без флага savedSession не должен сбрасывать сохранённую сессию.
  store.mergeImported([{ login: 'alpha', password: 'newpass', sources: ['text'] }], { source: 'text' });
  const alphaFinal = store.accounts.find((account) => account.login === 'alpha');
  assert.equal(alphaFinal.password, 'newpass');
  assert.equal(alphaFinal.savedSession, true);

  // Повторный идентичный импорт ничего не добавляет.
  result = store.mergeImported([{ login: 'beta', password: 'pass2' }], { source: 'text' });
  assert.equal(result.added, 0);
  assert.equal(result.skipped, 1);

  // Экспорт в 19-полевой формат.
  const exported = store.exportAccounts([alphaFinal.id]);
  assert.match(exported, /^alpha:newpass:alpha@example\.com:/);
  assert.ok(exported.includes(SHARED));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('настройки: кастомизация интерфейса — валидация и значения по умолчанию', () => {
  assert.equal(DEFAULT_SETTINGS.customize.vacIcon, true);
  assert.equal(DEFAULT_SETTINGS.customize.vacShowDate, true);
  assert.equal(DEFAULT_SETTINGS.customize.vacShowDays, false);
  assert.equal(DEFAULT_SETTINGS.customize.actionsStyle, 'both');
  assert.equal(DEFAULT_SETTINGS.customize.tableStickyHeader, true);
  assert.equal(DEFAULT_SETTINGS.customize.tableStickyToolbar, true);

  const custom = sanitizeCustomize({
    vacIcon: false,
    vacShowDays: true,
    vacShowDate: false,
    vacColor: '#00AAFF',
    vacCleanColor: 'bad',
    actionsStyle: 'icon',
    securityGuardColor: '',
    unknownKey: 'ignored',
  }, DEFAULT_CUSTOMIZE);
  assert.equal(custom.vacIcon, false);
  assert.equal(custom.vacShowDays, true);
  assert.equal(custom.vacShowDate, false);
  assert.equal(custom.vacColor, '#00aaff');
  assert.equal(custom.vacCleanColor, '');
  assert.equal(custom.actionsStyle, 'icon');
  assert.equal(custom.securityGuardColor, '');
  assert.equal(Object.prototype.hasOwnProperty.call(custom, 'unknownKey'), false);
  assert.deepEqual(Object.keys(custom), Object.keys(DEFAULT_CUSTOMIZE), 'порядок и состав ключей стабильны');

  // Частичный патч сохраняет остальные значения из base.
  const patched = sanitizeCustomize({ actionsStyle: 'text' }, custom);
  assert.equal(patched.actionsStyle, 'text');
  assert.equal(patched.vacIcon, false);
  assert.equal(patched.vacColor, '#00aaff');
  const invalid = sanitizeCustomize({ actionsStyle: 'weird', vacColor: '#12', tableStriped: 'yes' }, patched);
  assert.equal(invalid.actionsStyle, 'text', 'некорректный стиль кнопки игнорируется');
  assert.equal(invalid.vacColor, '#00aaff', 'некорректный цвет игнорируется');
  assert.equal(invalid.tableStriped, false);

  const settings = sanitizeSettings({ customize: { vacIcon: false, vacShowDays: true, actionsColor: '#123456' } });
  assert.equal(settings.customize.vacIcon, false);
  assert.equal(settings.customize.vacShowDays, true);
  assert.equal(settings.customize.actionsColor, '#123456');
  assert.equal(settings.customize.vacShowLabel, true, 'незаданные ключи берутся по умолчанию');
  const cleared = sanitizeSettings({ customize: { actionsColor: '' } }, settings);
  assert.equal(cleared.customize.actionsColor, '');
  assert.equal(cleared.customize.vacIcon, false, 'предыдущие настройки кастомизации сохраняются');

  // Кастомизация сохраняется в vault и переживает перезагрузку.
  const { dir, file, store } = tempStore();
  store.updateSettings({ customize: { vacIcon: false, vacShowDays: true, vacColor: '#00aaff', actionsStyle: 'icon', tableStriped: true } });
  const loaded = createStore({ file, codec: createAesFallbackCodec(SEED), fallbackSeed: SEED });
  loaded.load();
  assert.equal(loaded.settings.customize.vacIcon, false);
  assert.equal(loaded.settings.customize.vacShowDays, true);
  assert.equal(loaded.settings.customize.vacColor, '#00aaff');
  assert.equal(loaded.settings.customize.actionsStyle, 'icon');
  assert.equal(loaded.settings.customize.tableStriped, true);
  assert.equal(loaded.settings.customize.tableStickyHeader, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('настройки: раскладка строки — порядок столбцов, флаг под аватаром, части VAC', () => {
  assert.equal(DEFAULT_SETTINGS.columnOrder.join(','), 'steamId,email,security,vac,source,country');
  assert.equal(DEFAULT_CUSTOMIZE.flagPlacement, 'column');
  assert.deepEqual(DEFAULT_CUSTOMIZE.vacPartOrder, ['icon', 'label', 'date', 'days']);
  assert.equal(DEFAULT_CUSTOMIZE.vacLiveText, '');

  const custom = sanitizeCustomize({
    flagPlacement: 'under-avatar',
    vacLiveText: '  Мой бан  ',
    vacBanText: 'BAN!',
    vacPartOrder: ['date', 'break', 'label', 'label', 'oops', 'days', 'icon'],
  }, DEFAULT_CUSTOMIZE);
  assert.equal(custom.flagPlacement, 'under-avatar');
  assert.equal(custom.vacLiveText, 'Мой бан');
  assert.equal(custom.vacBanText, 'BAN!');
  assert.deepEqual(custom.vacPartOrder, ['date', 'break', 'label', 'days', 'icon']);

  const invalid = sanitizeCustomize({ flagPlacement: 'weird', vacPartOrder: 'nope', vacLiveText: 'x'.repeat(40), vacDateOrder: 'ymd', vacDateSeparator: ' / ', vacDaysStyle: 'compact' }, custom);
  assert.equal(invalid.flagPlacement, 'under-avatar', 'некорректное размещение флага игнорируется');
  assert.deepEqual(invalid.vacPartOrder, ['icon', 'label', 'date', 'days'], 'некорректный порядок частей сбрасывается на канонический');
  assert.equal(invalid.vacLiveText.length, 24, 'подпись ограничена 24 символами');
  assert.equal(invalid.vacDateOrder, 'ymd');
  assert.equal(invalid.vacDateSeparator, ' / ', 'свой разделитель даты сохраняется (до 3 символов)');
  assert.equal(invalid.vacDaysStyle, 'compact');
  const scalarSeparator = sanitizeCustomize({ vacDateSeparator: '   ' }, DEFAULT_CUSTOMIZE);
  assert.equal(scalarSeparator.vacDateSeparator, '   ', 'разделитель из пробелов допустим');
  const goodFormat = sanitizeCustomize({ vacDateOrder: 'mdy', vacDateSeparator: '/', vacDaysStyle: 'full' }, DEFAULT_CUSTOMIZE);
  assert.equal(goodFormat.vacDateOrder, 'mdy');
  assert.equal(goodFormat.vacDateSeparator, '/');
  assert.equal(goodFormat.vacDaysStyle, 'full');
  const fallbackFormat = sanitizeCustomize({ vacDateOrder: 'bad', vacDaysStyle: 'bad', vacDateSeparator: '' }, goodFormat);
  assert.equal(fallbackFormat.vacDateOrder, 'mdy', 'некорректный порядок даты игнорируется');
  assert.equal(fallbackFormat.vacDaysStyle, 'full', 'некорректный формат дней игнорируется');
  assert.equal(fallbackFormat.vacDateSeparator, '.', 'пустой разделитель заменяется точкой');
  assert.deepEqual(sanitizeVacPartOrder(['break', 'icon', 'icon', 'bad']), ['break', 'icon', 'label', 'date', 'days']);
  assert.equal(sanitizeCustomize({ vacPartOrder: ['days', 'date', 'label', 'icon'] }, null).vacPartOrder.join(','), 'days,date,label,icon');

  assert.deepEqual(sanitizeColumnOrder(['country', 'email', 'bad', 'email']), ['country', 'email', 'steamId', 'security', 'vac', 'source']);
  const settings = sanitizeSettings({ columnOrder: ['source', 'country'] }, DEFAULT_SETTINGS);
  assert.deepEqual(settings.columnOrder, ['source', 'country', 'steamId', 'email', 'security', 'vac']);
  assert.deepEqual(sanitizeSettings({ customize: { flagPlacement: 'under-avatar' } }).columnOrder, ['steamId', 'email', 'security', 'vac', 'source', 'country']);

  const { dir, file, store } = tempStore();
  store.updateSettings({ columnOrder: ['source', 'vac', 'security', 'email', 'steamId', 'country'], customize: { flagPlacement: 'under-avatar', vacPartOrder: ['date', 'break', 'days', 'icon', 'label'], vacLiveText: 'LIVE' } });
  const loaded = createStore({ file, codec: createAesFallbackCodec(SEED), fallbackSeed: SEED });
  loaded.load();
  assert.deepEqual(loaded.settings.columnOrder, ['source', 'vac', 'security', 'email', 'steamId', 'country']);
  assert.equal(loaded.settings.customize.flagPlacement, 'under-avatar');
  assert.deepEqual(loaded.settings.customize.vacPartOrder, ['date', 'break', 'days', 'icon', 'label']);
  assert.equal(loaded.settings.customize.vacLiveText, 'LIVE');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('профиль Steam важнее сохранённого ника в списке и карточке', () => {
  const { personaOf, toSummary, previewAccount } = require('../src/main/ipc');
  const account = {
    id: 'a1', login: 'demo', accountUsername: 'Старый ник', profile: { personaName: 'Новый ник' },
  };
  assert.equal(personaOf(account), 'Новый ник');
  assert.equal(toSummary(account, null).persona, 'Новый ник');
  assert.equal(previewAccount(account).persona, 'Новый ник');
  // Если свежего профиля нет — используется сохранённый ник / логин.
  assert.equal(personaOf({ login: 'demo', accountUsername: 'Старый ник' }), 'Старый ник');
  assert.equal(personaOf({ login: 'demo' }), 'demo');
});

test('настройки: валидация и сохранение', () => {
  const { dir, file, store } = tempStore();
  assert.equal(store.settings.theme, 'light');
  assert.equal(store.settings.closeToTray, true);
  const updated = store.updateSettings({ theme: 'dark', closeToTray: false, trayRecentLimit: 99, unknown: true, steamPath: ' C:\\Steam ' });
  assert.equal(updated.theme, 'dark');
  assert.equal(updated.closeToTray, false);
  assert.equal(updated.trayRecentLimit, 8);
  assert.equal(updated.steamPath, 'C:\\Steam');
  assert.equal('unknown' in updated, false);
  assert.equal(sanitizeSettings({ theme: 'neon' }).theme, 'light');
  assert.equal(sanitizeSettings({ theme: 'custom' }).theme, 'custom');
  // Новые настройки: цвет темы, отображение страны, ширины столбцов.
  assert.equal(sanitizeSettings({ themeColor: ' #3B82F6 ' }).themeColor, '#3b82f6');
  assert.equal(sanitizeSettings({ themeColor: '' }).themeColor, '');
  assert.equal(sanitizeSettings({ themeColor: 'red' }).themeColor, '');
  assert.equal(sanitizeSettings({ countryDisplay: 'code' }).countryDisplay, 'code');
  assert.equal(sanitizeSettings({ countryDisplay: 'flag' }).countryDisplay, 'flag');
  assert.equal(sanitizeSettings({ countryDisplay: 'name' }).countryDisplay, 'name');
  assert.equal(sanitizeSettings({ countryDisplay: 'weird' }).countryDisplay, 'flag-code');
  assert.deepEqual(sanitizeSettings({ columnWidths: { account: 260.4, steamId: 150, email: 10, bogus: 200, actions: 90 } }).columnWidths, { account: 260, steamId: 150, actions: 90 });
  assert.deepEqual(sanitizeSettings({ columnWidths: 'nope' }).columnWidths, {});
  const withOptions = store.updateSettings({ themeColor: '#7c5cf0', countryDisplay: 'code', columnWidths: { account: 250, email: 180 } });
  assert.equal(withOptions.themeColor, '#7c5cf0');
  assert.equal(withOptions.countryDisplay, 'code');
  assert.deepEqual(withOptions.columnWidths, { account: 250, email: 180 });
  // Частичное обновление настроек не сбрасывает остальные новые поля.
  const partial = store.updateSettings({ language: 'en' });
  assert.equal(partial.themeColor, '#7c5cf0');
  assert.equal(partial.countryDisplay, 'code');
  assert.deepEqual(partial.columnWidths, { account: 250, email: 180 });
  store.updateSettings({ themeColor: '', countryDisplay: 'flag-code', columnWidths: {} });

  const loaded = createStore({ file, codec: createAesFallbackCodec(SEED), fallbackSeed: SEED });
  loaded.load();
  assert.equal(loaded.settings.theme, 'dark');
  assert.equal(loaded.settings.closeToTray, false);
  assert.equal(loaded.settings.steamPath, 'C:\\Steam');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('очистка аккаунтов не сбрасывает настройки', () => {
  const { dir, store } = tempStore();
  store.addAccount({ login: 'a', password: 'b' });
  store.updateSettings({ theme: 'dark' });
  const res = store.clearAccounts();
  assert.equal(res.removed, 1);
  assert.equal(store.accounts.length, 0);
  assert.equal(store.settings.theme, 'dark');
  fs.rmSync(dir, { recursive: true, force: true });
});


test("хранилище: refresh-token Steam сохраняется в vault и не отдаётся в renderer", () => {
  const { dir, file, store } = tempStore();
  const account = store.addAccount({ login: "delta", password: "p1", accountId: "76561198000000099", sharedSecret: SHARED });
  const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "EdDSA" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ iss: "steam", sub: "76561198000000099", exp: 1816198084 })).toString("base64url");
  const token = header + "." + payload + ".signature";
  const updated = store.updateAccount(account.id, { steamRefreshToken: token });
  assert.equal(updated.steamRefreshToken, token);
  assert.equal(updated.password, "p1");
  assert.equal(updated.steamId64, "76561198000000099");
  assert.equal(updated.mfa.sharedSecret, SHARED);

  const raw = fs.readFileSync(file, "utf8");
  assert.equal(raw.includes(token), false, "токен не должен лежать в vault открытым текстом");

  const loaded = createStore({ file, codec: createAesFallbackCodec(SEED), fallbackSeed: SEED });
  loaded.load();
  assert.equal(loaded.accounts[0].steamRefreshToken, token);

  const { toSummary, toDetail } = require("../src/main/ipc");
  const current = null;
  assert.equal("steamRefreshToken" in toSummary(loaded.accounts[0], current), false);
  assert.equal("steamRefreshToken" in toDetail(loaded.accounts[0], current), false);

  const cleared = store.updateAccount(account.id, { steamRefreshToken: "not a token" });
  assert.equal(cleared.steamRefreshToken, "");
  assert.equal(cleared.password, "p1");
  fs.rmSync(dir, { recursive: true, force: true });
});
