'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  parseSteamProfileXml,
  fetchSteamProfile,
  downloadAvatar,
  refreshSteamProfile,
  createProfileService,
} = require('../src/main/steamProfile');

const ID = '76561198000000001';

function profileXml(overrides = {}) {
  const data = {
    id: ID,
    name: 'Demo Persona',
    avatar: 'https://avatars.fastly.steamstatic.com/abc_full.jpg',
    vacBanned: '0',
    tradeBanState: 'None',
    limited: '0',
    privacy: 'public',
    ...overrides,
  };
  return `<?xml version="1.0"?><profile><steamID64>${data.id}</steamID64><steamID><![CDATA[${data.name}]]></steamID><privacyState>${data.privacy}</privacyState><avatarFull><![CDATA[${data.avatar}]]></avatarFull><vacBanned>${data.vacBanned}</vacBanned><tradeBanState>${data.tradeBanState}</tradeBanState><isLimitedAccount>${data.limited}</isLimitedAccount></profile>`;
}

function jsonResponse(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] || null },
    text: async () => body,
    arrayBuffer: async () => (typeof body === 'string' ? Buffer.from(body) : body),
  };
}

test('parseSteamProfileXml: ник, аватар, VAC Ban, VAC Live', () => {
  const clean = parseSteamProfileXml(profileXml(), Date.parse('2026-12-21T10:00:00Z'));
  assert.equal(clean.steamId64, ID);
  assert.equal(clean.personaName, 'Demo Persona');
  assert.equal(clean.avatarUrl, 'https://avatars.fastly.steamstatic.com/abc_full.jpg');
  assert.equal(clean.vacBanned, false);
  assert.equal(clean.vacLive, false);
  assert.equal(clean.tradeBanState, 'None');
  assert.equal(clean.checkedAt, '2026-12-21T10:00:00.000Z');

  const banned = parseSteamProfileXml(profileXml({ vacBanned: '1' }));
  assert.equal(banned.vacBanned, true);
  assert.equal(banned.vacLive, null, 'при VAC Ban без явного тега VAC Live статус неизвестен');

  const live = parseSteamProfileXml(profileXml({ vacBanned: '0' }) + '');
  assert.equal(live.vacLive, false);
  const explicit = parseSteamProfileXml(`<profile><steamID64>${ID}</steamID64><vacBanned>0</vacBanned><vacLive>1</vacLive></profile>`);
  assert.equal(explicit.vacLive, true);
  assert.equal(explicit.vacLiveExplicit, true);

  assert.equal(parseSteamProfileXml(`<profile><steamID64>${ID}</steamID64></profile>`).vacBanned, null);
  assert.throws(() => parseSteamProfileXml('<html>error</html>'), /не XML профиля/);
});

test('fetchSteamProfile: успешный запрос и ошибки', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return jsonResponse(profileXml());
  };
  const profile = await fetchSteamProfile(ID, { fetchImpl });
  assert.equal(profile.personaName, 'Demo Persona');
  assert.match(calls[0].url, /steamcommunity\.com\/profiles\/76561198000000001\?xml=1/);
  assert.ok(calls[0].options.signal, 'должен передаваться AbortSignal для таймаута');

  await assert.rejects(fetchSteamProfile('123', { fetchImpl }), /Некорректный SteamID64/);
  await assert.rejects(
    fetchSteamProfile(ID, { fetchImpl: async () => jsonResponse('nope', 500) }),
    (err) => err.code === 'PROFILE_HTTP',
  );
  await assert.rejects(
    fetchSteamProfile(ID, { fetchImpl: async () => jsonResponse(profileXml({ id: '76561198000000002' })) }),
    (err) => err.code === 'PROFILE_MISMATCH',
  );
});

test('downloadAvatar: проверка домена, типа и размера', async () => {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const okFetch = async () => jsonResponse(image, 200, { 'content-type': 'image/jpeg' });
  const result = await downloadAvatar('https://avatars.fastly.steamstatic.com/abc_full.jpg', { fetchImpl: okFetch });
  assert.equal(result.extension, 'jpg');
  assert.deepEqual(result.buffer, image);

  await assert.rejects(downloadAvatar('https://evil.example.com/a.jpg', { fetchImpl: okFetch }), (err) => err.code === 'BAD_AVATAR_HOST');
  await assert.rejects(downloadAvatar('http://avatars.fastly.steamstatic.com/a.jpg', { fetchImpl: okFetch }), (err) => err.code === 'BAD_AVATAR_HOST');
  await assert.rejects(
    downloadAvatar('https://avatars.fastly.steamstatic.com/a.jpg', { fetchImpl: async () => jsonResponse('<html>', 200, { 'content-type': 'text/html' }) }),
    (err) => err.code === 'AVATAR_NOT_IMAGE',
  );
  await assert.rejects(
    downloadAvatar('https://avatars.fastly.steamstatic.com/a.jpg', { fetchImpl: async () => jsonResponse('x', 404, { 'content-type': 'image/jpeg' }) }),
    (err) => err.code === 'AVATAR_HTTP',
  );
});

test('refreshSteamProfile: сохраняет аватар в avatarsDir', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-profile-'));
  const fetchImpl = async (url) => {
    if (String(url).includes('steamcommunity.com')) return jsonResponse(profileXml());
    return jsonResponse(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]), 200, { 'content-type': 'image/jpeg' });
  };
  const res = await refreshSteamProfile(ID, { fetchImpl, avatarsDir: dir, nowMs: Date.parse('2026-12-21T10:00:00Z') });
  assert.equal(res.profile.vacBanned, false);
  assert.equal(res.profile.vacLive, false);
  assert.equal(res.avatar.file, `steam-${ID}.jpg`);
  assert.ok(fs.existsSync(path.join(dir, `steam-${ID}.jpg`)));
  assert.equal(res.avatar.contentType, 'image/jpeg');
  assert.match(res.avatar.hash, /^[a-zA-Z0-9]+$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createProfileService: очередь обновляет профиль, ник и аватар, не трогая свежие записи', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-profile-svc-'));
  const accounts = new Map([[1, { id: 1, login: 'demo', steamId64: ID, accountUsername: '', profile: null, avatar: null }]]);
  let updates = 0;
  let changes = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('steamcommunity.com')) return jsonResponse(profileXml());
    return jsonResponse(Buffer.from([0xff, 0xd8, 0xff, 1]), 200, { 'content-type': 'image/jpeg' });
  };
  const service = createProfileService({
    getAccount: (id) => accounts.get(id) || null,
    getAccounts: () => [...accounts.values()],
    updateAccount: (id, patch) => {
      updates += 1;
      const current = accounts.get(id);
      const next = { ...current, ...patch };
      accounts.set(id, next);
      return next;
    },
    avatarsDir: dir,
    isEnabled: () => true,
    onChanged: () => { changes += 1; },
    fetchImpl,
    now: () => Date.parse('2026-12-21T10:00:00Z'),
  });
  service.requestAll({ force: true });
  const started = Date.now();
  while (service.pending > 0 || updates === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (Date.now() - started > 3000) throw new Error('profile service timeout');
  }
  await new Promise((resolve) => setTimeout(resolve, 160));
  const updated = accounts.get(1);
  assert.equal(updated.accountUsername, 'Demo Persona');
  assert.equal(updated.profile.vacBanned, false);
  assert.equal(updated.profile.vacLive, false);
  assert.equal(updated.avatar.file, `steam-${ID}.jpg`);
  assert.equal(updates, 1);
  assert.equal(changes, 1);

  // Свежий профиль повторно не запрашивается.
  assert.equal(service.isEligible(accounts.get(1), false), false);
  service.requestAll();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(updates, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createProfileService: force обновляет даже свежий профиль, обычный запрос — пропускает', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-profile-force-'));
  const nowMs = Date.parse('2026-12-21T10:00:00Z');
  const accounts = new Map([[1, {
    id: 1, login: 'demo', steamId64: ID, accountUsername: '',
    profile: { ok: true, checkedAt: new Date(nowMs).toISOString(), avatarUrl: 'https://avatars.fastly.steamstatic.com/mock_full.jpg' },
    avatar: { file: 'old.jpg' },
  }]]);
  let calls = 0;
  let updates = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (String(url).includes('steamcommunity.com')) return jsonResponse(profileXml());
    return jsonResponse(Buffer.from([0xff, 0xd8, 0xff, 1]), 200, { 'content-type': 'image/jpeg' });
  };
  const service = createProfileService({
    getAccount: (id) => accounts.get(id) || null,
    getAccounts: () => [...accounts.values()],
    updateAccount: (id, patch) => {
      updates += 1;
      const next = { ...accounts.get(id), ...patch };
      accounts.set(id, next);
      return next;
    },
    avatarsDir: dir,
    isEnabled: () => true,
    fetchImpl,
    now: () => nowMs,
  });
  assert.equal(service.isEligible(accounts.get(1), false), false);
  service.requestAll();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls, 0, 'свежий профиль без force не запрашивается');
  assert.equal(updates, 0);

  service.requestAll({ force: true });
  const started = Date.now();
  while (service.pending > 0 || updates === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (Date.now() - started > 3000) throw new Error('profile force timeout');
  }
  assert.ok(calls >= 1, 'force запускает повторный запрос профиля');
  assert.equal(updates, 1);
  assert.equal(accounts.get(1).profile.ok, true);
  assert.equal(accounts.get(1).profile.vacBanned, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createProfileService: обновляет изменившийся ник и не перекачивает аватар с тем же URL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-profile-nick-'));
  const nowMs = Date.parse('2026-12-21T10:00:00Z');
  const accounts = new Map([[1, {
    id: 1, login: 'demo', steamId64: ID, accountUsername: 'Старый ник',
    profile: { ok: true, checkedAt: new Date(nowMs - 60 * 60 * 1000).toISOString() },
    avatar: null,
  }]]);
  let profileCalls = 0;
  let avatarCalls = 0;
  let updates = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('steamcommunity.com')) {
      profileCalls += 1;
      return jsonResponse(profileXml({ name: 'Новый ник' }));
    }
    avatarCalls += 1;
    return jsonResponse(Buffer.from([0xff, 0xd8, 0xff, 1]), 200, { 'content-type': 'image/jpeg' });
  };
  const service = createProfileService({
    getAccount: (id) => accounts.get(id) || null,
    getAccounts: () => [...accounts.values()],
    updateAccount: (id, patch) => {
      updates += 1;
      const next = { ...accounts.get(id), ...patch };
      accounts.set(id, next);
      return next;
    },
    avatarsDir: dir,
    isEnabled: () => true,
    fetchImpl,
    now: () => nowMs,
  });
  service.requestRefresh([1], { force: true });
  let started = Date.now();
  while (updates === 0 || service.pending > 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (Date.now() - started > 3000) throw new Error('profile nick timeout');
  }
  assert.equal(accounts.get(1).accountUsername, 'Новый ник', 'ник обновляется из профиля Steam');
  assert.equal(accounts.get(1).profile.personaName, 'Новый ник');
  assert.equal(avatarCalls, 1, 'аватар скачан один раз');
  const firstHash = accounts.get(1).avatar.hash;
  assert.match(firstHash, /^[0-9a-f]{16}$/);

  service.requestRefresh([1], { force: true });
  started = Date.now();
  while (updates < 2 || service.pending > 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (Date.now() - started > 3000) throw new Error('profile second force timeout');
  }
  assert.equal(profileCalls, 2);
  assert.equal(avatarCalls, 1, 'аватар с тем же URL повторно не скачивается');
  assert.equal(accounts.get(1).avatar.hash, firstHash);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createProfileService: ошибка сети сохраняется как profile.ok=false и не роняет приложение', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-profile-err-'));
  const accounts = new Map([[1, { id: 1, login: 'demo', steamId64: ID, profile: null, avatar: null }]]);
  const service = createProfileService({
    getAccount: (id) => accounts.get(id) || null,
    getAccounts: () => [...accounts.values()],
    updateAccount: (id, patch) => { const next = { ...accounts.get(id), ...patch }; accounts.set(id, next); return next; },
    avatarsDir: dir,
    isEnabled: () => true,
    fetchImpl: async () => { throw new Error('network down'); },
    now: () => Date.parse('2026-12-21T10:00:00Z'),
  });
  service.requestRefresh([1], { force: true });
  const started = Date.now();
  while (service.pending > 0 || !accounts.get(1).profile) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (Date.now() - started > 3000) throw new Error('profile service timeout');
  }
  assert.equal(accounts.get(1).profile.ok, false);
  assert.match(accounts.get(1).profile.error, /network down/);
  fs.rmSync(dir, { recursive: true, force: true });
});
