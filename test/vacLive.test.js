'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseGcpdMatchmaking,
  describeCs2Penalty,
  createVacLiveService,
  hasVacLiveCredentials,
  normalizeCooldownSeconds,
} = require('../src/main/vacLive');

const NOW = Date.parse('2026-12-22T10:00:00Z');

test('GCPD matchmaking: кулдаун и дата окончания', () => {
  const html = `<div id="personaldata_elements_container">
    <table class="generic_kv_table"><tr>
      <th>Competitive Cooldown Expiration</th><th>Competitive Cooldown Level</th><th>Acknowledged</th>
    </tr><tr><td>2027-01-19 18:45:06 GMT</td><td>1</td><td>No</td></tr></table>
    <br/><table class="generic_kv_table"><tr><th>Matchmaking Mode</th><th>Last Match</th></tr>
      <tr><td>Competitive</td><td>2026-12-20 08:02:50 GMT</td></tr></table>
  </div>`;
  const parsed = parseGcpdMatchmaking(html, { nowMs: NOW });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.vacLive, false);
  assert.equal(parsed.vacBan, false);
  assert.equal(parsed.cooldownUntil, '2027-01-19T18:45:06.000Z');
  assert.equal(parsed.cooldownLevel, 1);
  assert.equal(parsed.vacUntil, '');
  assert.equal(parsed.tables.length, 2);
});

test('GCPD matchmaking: VAC Live и дата окончания бана', () => {
  const live = parseGcpdMatchmaking(`<table class="generic_kv_table">
    <tr><th>VAC Live</th><th>Ban Expiration</th></tr>
    <tr><td>Yes</td><td>2027-06-30 12:00:00 GMT</td></tr>
  </table>`, { nowMs: NOW });
  assert.equal(live.vacLive, true);
  assert.equal(live.vacUntil, '2027-06-30T12:00:00.000Z');

  const liveOnly = parseGcpdMatchmaking('<table class="generic_kv_table"><tr><th>VAC Live Ban</th><th>Level</th></tr><tr><td>Active</td><td>3</td></tr></table>', { nowMs: NOW });
  assert.equal(liveOnly.vacLive, true);
  assert.equal(liveOnly.vacUntil, '');

  const vacBan = parseGcpdMatchmaking('<table class="generic_kv_table"><tr><th>VAC Bans</th><th>Days Since Last Ban</th></tr><tr><td>1</td><td>12</td></tr></table>', { nowMs: NOW });
  assert.equal(vacBan.vacBan, true);
  assert.equal(vacBan.vacLive, false);

  const clean = parseGcpdMatchmaking('<table class="generic_kv_table"><tr><th>VAC Bans</th></tr><tr><td>No</td></tr></table>', { nowMs: NOW });
  assert.equal(clean.vacBan, false);
  assert.equal(clean.vacLive, false);

  // Просроченная дата не считается активным баном.
  const expired = parseGcpdMatchmaking(`<table class="generic_kv_table"><tr><th>VAC Live Expiration</th></tr><tr><td>2026-12-01 00:00:00 GMT</td></tr></table>`, { nowMs: NOW });
  assert.equal(expired.vacLive, true);
  assert.equal(expired.vacUntil, '');
});

test("GCPD matchmaking: будущий кулдаун с пустым Cooldown Level — VAC Live (как у zukrassupthatbitch5)", () => {
  const html = `<table class="generic_kv_table"><tr>
      <th>Competitive Cooldown Expiration</th><th>Competitive Cooldown Level</th><th>Acknowledged</th>
    </tr><tr><td>2027-01-21 17:48:35 GMT</td><td>&nbsp;</td><td>No</td></tr></table>`;
  const parsed = parseGcpdMatchmaking(html, { nowMs: NOW });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.cooldownUntil, "2027-01-21T17:48:35.000Z");
  assert.equal(parsed.cooldownLevelSeen, false);
  assert.equal(parsed.vacLive, true);
  assert.equal(parsed.vacUntil, "2027-01-21T17:48:35.000Z");
  assert.equal(parsed.vacBan, false);

  // Пустая ячейка (без &nbsp;) — тоже VAC Live.
  const empty = parseGcpdMatchmaking(`<table class="generic_kv_table"><tr>
      <th>Competitive Cooldown Expiration</th><th>Competitive Cooldown Level</th>
    </tr><tr><td>2027-01-19 18:45:06 GMT</td><td></td></tr></table>`, { nowMs: NOW });
  assert.equal(empty.cooldownLevelSeen, false);
  assert.equal(empty.vacLive, true);
  assert.equal(empty.vacUntil, "2027-01-19T18:45:06.000Z");

  // Просроченный кулдаун с пустым уровнем — не активный бан.
  const expired = parseGcpdMatchmaking(`<table class="generic_kv_table"><tr>
      <th>Competitive Cooldown Expiration</th><th>Competitive Cooldown Level</th>
    </tr><tr><td>2026-12-01 00:00:00 GMT</td><td>&nbsp;</td></tr></table>`, { nowMs: NOW });
  assert.equal(expired.cooldownUntil, "");
  assert.equal(expired.vacLive, false);

  // Уровень 1 (обычный кулдаун) — не VAC Live; уровень 0 тоже считается указанным.
  const lvl1 = parseGcpdMatchmaking(`<table class="generic_kv_table"><tr>
      <th>Competitive Cooldown Expiration</th><th>Competitive Cooldown Level</th>
    </tr><tr><td>2026-12-22 13:48:35 GMT</td><td>1</td></tr></table>`, { nowMs: NOW });
  assert.equal(lvl1.cooldownLevelSeen, true);
  assert.equal(lvl1.cooldownLevel, 1);
  assert.equal(lvl1.vacLive, false);
  assert.equal(lvl1.vacUntil, "");
  const lvl0 = parseGcpdMatchmaking(`<table class="generic_kv_table"><tr>
      <th>Competitive Cooldown Expiration</th><th>Competitive Cooldown Level</th>
    </tr><tr><td>2026-12-22 13:48:35 GMT</td><td>0</td></tr></table>`, { nowMs: NOW });
  assert.equal(lvl0.cooldownLevelSeen, true);
  assert.equal(lvl0.vacLive, false);
});

test('GCPD matchmaking: пустая/чужая страница', () => {
  const parsed = parseGcpdMatchmaking('<html><body>Steam Community :: profile</body></html>', { nowMs: NOW });
  assert.equal(parsed.ok, false);
  assert.equal(parsed.vacLive, false);
  assert.equal(parsed.cooldownUntil, '');
});

test('CS2 GC: причины и уровень читерского бана → VAC Live', () => {
  assert.equal(describeCs2Penalty(null, 0).vacLive, false);
  assert.equal(describeCs2Penalty(4, 0).vacLive, false, 'обычный кулдаун за выход из матча — не VAC Live');
  for (const reason of [8, 13, 14, 19, 20, 21]) {
    const res = describeCs2Penalty(reason, 0);
    assert.equal(res.vacLive, true, `причина ${reason} — VAC Live`);
    assert.match(res.label, /VAC Live|Overwatch|Untrusted/);
  }
  const lvl = describeCs2Penalty(4, 2);
  assert.equal(lvl.vacLive, true);
  assert.match(lvl.label, /VAC Live \(lvl 2\)/);
  assert.equal(normalizeCooldownSeconds(60, NOW), 60);
  assert.equal(normalizeCooldownSeconds(Math.floor(NOW / 1000) + 120, NOW), 120);
  assert.equal(normalizeCooldownSeconds(null, NOW), 0);
});

test('VAC Live: проверка по учётным данным и кэширование результата', async () => {
  let nowMs = NOW;
  const accounts = new Map([
    [1, { id: 1, login: 'demo', password: 'secret', steamId64: '76561198000000001', mfa: { sharedSecret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAA=' }, profile: null }],
    [2, { id: 2, login: 'nocreds', steamId64: '76561198000000002', profile: null }],
  ]);
  assert.equal(hasVacLiveCredentials(accounts.get(1)), true);
  assert.equal(hasVacLiveCredentials({ login: 'x', password: 'y', steamId64: '76561198000000001' }), false, 'без Steam Guard нельзя войти');

  let checks = 0;
  let failNext = false;
  let changes = 0;
  const service = createVacLiveService({
    getAccount: (id) => accounts.get(id) || null,
    getAccounts: () => [...accounts.values()],
    updateAccount: (id, patch) => {
      const next = { ...accounts.get(id), ...patch };
      accounts.set(id, next);
      return next;
    },
    isEnabled: () => true,
    onChanged: () => { changes += 1; },
    now: () => nowMs,
    delayMs: 0,
    checkImpl: async () => {
      checks += 1;
      if (failNext) throw new Error('Неверный пароль');
      return {
        ok: true,
        checkedAt: new Date(nowMs).toISOString(),
        vacLive: true,
        vacBanned: true,
        vacUntil: '2027-06-30T12:00:00.000Z',
        cooldownUntil: '2027-06-30T12:00:00.000Z',
        cooldownLevel: 2,
      };
    },
  });

  assert.equal(service.isEligible(accounts.get(2)), false, 'аккаунт без пароля/Guard пропускается');
  service.requestAll();
  const started = Date.now();
  while (service.pending > 0 || !accounts.get(1).profile) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (Date.now() - started > 3000) throw new Error('vacLive service timeout');
  }
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(checks, 1);
  assert.equal(accounts.get(1).profile.vacLive, true);
  assert.equal(accounts.get(1).profile.vacBanned, true);
  assert.equal(accounts.get(1).profile.vacUntil, '2027-06-30T12:00:00.000Z');
  assert.equal(accounts.get(1).profile.vacCooldownUntil, '2027-06-30T12:00:00.000Z');
  assert.equal(accounts.get(1).profile.vacCheckedAt, new Date(NOW).toISOString());
  assert.equal(changes, 1);
  assert.equal(accounts.get(2).profile, null, 'аккаунт без данных для входа не проверяется');

  // Свежая проверка повторно не запускается.
  assert.equal(service.isEligible(accounts.get(1)), false);
  service.requestAll();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(checks, 1);

  // Ошибка проверки сохраняется и не затирает прошлый результат; повтор — после error TTL.
  failNext = true;
  service.requestRefresh([1], { force: true });
  const started2 = Date.now();
  while (!accounts.get(1).profile.vacCheckError) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (Date.now() - started2 > 3000) throw new Error('vacLive error timeout');
  }
  assert.equal(checks, 2);
  assert.match(accounts.get(1).profile.vacCheckError, /Неверный пароль/);
  assert.equal(accounts.get(1).profile.vacLive, true, 'старый статус VAC Live не затёрт ошибкой');
  assert.equal(service.isEligible(accounts.get(1)), false, 'после ошибки повтор не сразу');
  nowMs += 21 * 60 * 1000;
  assert.equal(service.isEligible(accounts.get(1)), true, 'после error TTL проверка повторяется');

  // Через TTL успешной проверки аккаунт снова проверяется.
  nowMs += 7 * 60 * 60 * 1000;
  assert.equal(service.isEligible(accounts.get(1)), true);
  service._reset();
});
