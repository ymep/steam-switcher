'use strict';

/**
 * Проверка VAC Live / VAC Ban по Steam:
 *  1) вход в Steam (steam-user) с паролем и кодом Steam Guard из shared_secret;
 *  2) запрос CS2 Game Coordinator (cheating_penalty_level, penalty_reason, VAC-флаг);
 *  3) страница Steam Community GCPD (730, вкладка matchmaking) — срок окончания бана/кулдауна.
 */

const { generateSteamGuard } = require('./sda');

const VAC_LIVE_TTL_MS = 6 * 60 * 60 * 1000;
const VAC_LIVE_ERROR_TTL_MS = 20 * 60 * 1000;
const VAC_LIVE_REASONS = new Set([8, 13, 14, 19, 20, 21]);
const VAC_LIVE_REASON_LABELS = {
  8: 'Overwatch (cheating)',
  13: 'Untrusted ban',
  14: 'Untrusted / Overwatch ban',
  19: 'VAC Live (irregular gameplay)',
  20: 'VAC Live (irregular gameplay)',
  21: 'VAC Live (party member flagged)',
};

const CS2_APP_ID = 730;
const MSG_CLIENT_WELCOME = 4004;
const MSG_CLIENT_HELLO = 4006;
const MSG_MM_CLIENT_TO_GC_HELLO = 9109;
const MSG_MM_GC_TO_CLIENT_HELLO = 9110;
const MSG_MM_GC_TO_CLIENT_ABANDON = 9112;
const MSG_SERVER_NOTIFICATION_FOR_USER_PENALTY = 9118;
const MSG_CLIENT_REQUEST_PLAYERS_PROFILE = 9127;
const MSG_PLAYERS_PROFILE = 9128;
const SO_GAME_ACCOUNT_CLIENT_TYPE_ID = 7;
const DEFAULT_CS2_CLIENT_VERSION = 2000955;
const CS2_VERSION_FALLBACK_URL = 'https://raw.githubusercontent.com/SteamDatabase/GameTracking-CS2/master/game/csgo/steam.inf';
const GCPD_URL = (steamId64) => `https://steamcommunity.com/profiles/${steamId64}/gcpd/730/?tab=matchmaking&l=english`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* -------------------------------------------------------------------------- */
/*  Protobuf wire-формат для сообщений CS2 GC                                 */
/* -------------------------------------------------------------------------- */

function encodeVarint(value) {
  let v = typeof value === 'bigint' ? value : BigInt(value >>> 0);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v & 0x7fn));
  return Buffer.from(out);
}

function encodeVarintField(fieldNumber, value) {
  return Buffer.concat([encodeVarint((fieldNumber << 3) | 0), encodeVarint(value)]);
}

function decodeProtoFields(buf) {
  const fields = [];
  let offset = 0;
  const readVarint = () => {
    let result = 0n;
    let shift = 0n;
    while (offset < buf.length && shift < 70n) {
      const byte = buf[offset++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
    }
    return null;
  };
  while (offset < buf.length) {
    const tag = readVarint();
    if (tag === null) break;
    const wireType = Number(tag & 0x7n);
    const fieldNumber = Number(tag >> 3n);
    if (fieldNumber <= 0) break;
    if (wireType === 0) {
      const v = readVarint();
      if (v === null) break;
      fields.push({ fieldNumber, wireType, varint: v });
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break;
      const v = buf.readBigUInt64LE(offset);
      offset += 8;
      fields.push({ fieldNumber, wireType, fixed64: v });
    } else if (wireType === 2) {
      const lenBig = readVarint();
      if (lenBig === null) break;
      const len = Number(lenBig);
      if (len < 0 || offset + len > buf.length) break;
      fields.push({ fieldNumber, wireType, bytes: buf.subarray(offset, offset + len) });
      offset += len;
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break;
      fields.push({ fieldNumber, wireType, fixed32: buf.readUInt32LE(offset) });
      offset += 4;
    } else {
      break;
    }
  }
  return fields;
}

function getUint32(fields, fieldNumber) {
  for (const field of fields) {
    if (field.fieldNumber !== fieldNumber) continue;
    if (field.varint !== undefined) return Number(field.varint & 0xffffffffn);
    if (field.fixed32 !== undefined) return field.fixed32;
  }
  return null;
}

function getAllBytes(fields, fieldNumber) {
  return fields.filter((field) => field.fieldNumber === fieldNumber && field.bytes).map((field) => field.bytes);
}

/* -------------------------------------------------------------------------- */
/*  Чистые парсеры                                                            */
/* -------------------------------------------------------------------------- */

function decodeHtml(value) {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function cleanCell(html) {
  return decodeHtml(html)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseGmtTimestamp(value) {
  const text = cleanCell(value).trim();
  if (!text) return '';
  const iso = text
    .replace(/\s+GMT$/i, 'Z')
    .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})Z$/i, '$1T$2Z');
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString();
}

function cellIsNegative(value) {
  const v = cleanCell(value).toLowerCase();
  return !v || ['no', 'none', 'false', '0', 'нет', '—', '-'].includes(v) || /^no\b/.test(v) || /^0\b/.test(v);
}

/**
 * Разбирает HTML вкладки Matchmaking из GCPD CS2:
 *  - таблицы «Competitive Cooldown Expiration / Level»;
 *  - строки/упоминания VAC Live и VAC Ban (если Steam их показывает).
 */
function parseGcpdMatchmaking(html, options = {}) {
  const source = String(html || '');
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const result = {
    ok: false,
    vacLive: false,
    vacBan: false,
    vacUntil: '',
    cooldownUntil: '',
    cooldownLevel: 0,
    cooldownLevelSeen: false,
    tables: [],
    error: '',
  };

  const tables = [];
  for (const tableMatch of source.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [];
    for (const rowMatch of tableMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...rowMatch[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) => cleanCell(m[1]));
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  result.tables = tables;
  result.ok = tables.length > 0 || /generic_kv_table/i.test(source);

  const applyPair = (labelRaw, valueRaw) => {
    const label = cleanCell(labelRaw);
    const value = cleanCell(valueRaw);
    if (!label) return;
    const lower = label.toLowerCase();
    const date = parseGmtTimestamp(value);

    if (lower.includes('cooldown expiration') || lower.includes('penalty expiration')) {
      if (date) result.cooldownUntil = date;
      return;
    }
    if (lower.includes('cooldown level') || lower.includes('penalty level')) {
      const num = Number((value.match(/\d+/) || [])[0]);
      if (Number.isFinite(num)) {
        result.cooldownLevel = Math.max(result.cooldownLevel, num);
        result.cooldownLevelSeen = true;
      }
      return;
    }
    if (/vac\s*live|vaclive|vac_live|вак\s*лайв/i.test(label)) {
      if (!cellIsNegative(value)) result.vacLive = true;
      if (date) result.vacUntil = date;
      else if (!cellIsNegative(value) && /до\s|until|expir|end|окончан/i.test(`${label} ${value}`)) {
        // Дата может быть в самом значении в другом формате — уже разобрана выше.
      }
      return;
    }
    if (/vac\s*ban|vacbanned|вак\s*бан/i.test(label)) {
      if (!cellIsNegative(value)) result.vacBan = true;
      if (date) result.vacUntil = result.vacUntil || date;
    }
  };

  for (const rows of tables) {
    const header = rows[0];
    const looksLikeHeader = rows.length > 1 && rows.slice(1).some((row) => row.length === header.length);
    if (looksLikeHeader && header.length >= 2) {
      for (const row of rows.slice(1)) {
        const vacLiveBefore = result.vacLive;
        for (let i = 0; i < header.length; i += 1) applyPair(header[i], row[i] || '');
        // Дата окончания может лежать в соседней колонке той же строки (например, «VAC Live | Ban Expiration»).
        if (result.vacLive && (result.vacUntil === '' || (!vacLiveBefore && result.vacUntil === ''))) {
          const anyDate = row.map((cell) => parseGmtTimestamp(cell)).find(Boolean);
          if (anyDate) result.vacUntil = anyDate;
        }
      }
    } else if (rows.length) {
      for (const row of rows) {
        if (row.length >= 2) applyPair(row[0], row.slice(1).join(' '));
      }
    }
  }

  // Общие упоминания VAC Live / VAC Ban в тексте страницы.
  const text = cleanCell(source.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));
  if (/vac\s*live/i.test(text)) result.vacLive = true;
  if (/vac\s*ban(?:s)?\s+on\s+record/i.test(text)) result.vacBan = true;

  // Если дата окончания уже в прошлом — бан не активен.
  if (result.vacUntil) {
    const untilMs = Date.parse(result.vacUntil);
    if (Number.isFinite(untilMs) && untilMs <= nowMs) result.vacUntil = '';
  }
  if (result.cooldownUntil) {
    const untilMs = Date.parse(result.cooldownUntil);
    if (Number.isFinite(untilMs) && untilMs <= nowMs) result.cooldownUntil = '';
  }
  // VAC Live в CS2: активный бан/кулдаун с датой окончания, но без «Cooldown Level»
  // (у обычных кулдаунов за выход/грифинг уровень указан числом).
  if (result.cooldownUntil && !result.cooldownLevelSeen && !result.vacLive) {
    result.vacLive = true;
    result.vacUntil = result.vacUntil || result.cooldownUntil;
  }
  return result;
}

/** Расшифровка причины кулдауна/бана CS2: cheating_penalty_level > 0 или «читерские» причины → VAC Live. */
function describeCs2Penalty(reasonCode, cheatingPenaltyLevel) {
  const level = Number(cheatingPenaltyLevel) || 0;
  if (level > 0) return { vacLive: true, label: `VAC Live (lvl ${level})` };
  const reason = reasonCode === null || reasonCode === undefined ? null : Number(reasonCode);
  if (reason !== null && VAC_LIVE_REASONS.has(reason)) {
    return { vacLive: true, label: VAC_LIVE_REASON_LABELS[reason] || `VAC Live (reason ${reason})` };
  }
  return { vacLive: false, label: reason === null ? '' : `Cooldown #${reason}` };
}

function normalizeCooldownSeconds(raw, nowMs = Date.now()) {
  if (raw === null || !Number.isFinite(raw) || raw <= 0) return 0;
  const nowSec = Math.floor(nowMs / 1000);
  const tenYears = 10 * 365 * 24 * 60 * 60;
  if (raw > nowSec - 86400 && raw < nowSec + tenYears) return Math.max(0, Math.floor(raw - nowSec));
  return Math.floor(raw);
}

function hasVacLiveCredentials(account) {
  if (!account) return false;
  const shared = account.mfa?.sharedSecret || account.sharedSecret;
  return Boolean(account.login && account.password && shared && account.steamId64);
}

/* -------------------------------------------------------------------------- */
/*  Сетевые запросы                                                           */
/* -------------------------------------------------------------------------- */

async function responseWithTimeout(fetchImpl, url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { redirect: 'follow', ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

let cachedCs2Version = { version: 0, at: 0 };

async function resolveCs2ClientVersion(fetchImpl, timeoutMs = 4000) {
  if (cachedCs2Version.version && Date.now() - cachedCs2Version.at < 60 * 60 * 1000) return cachedCs2Version.version;
  try {
    const response = await responseWithTimeout(fetchImpl, CS2_VERSION_FALLBACK_URL, { headers: { 'User-Agent': UA } }, timeoutMs);
    if (response.ok) {
      const text = await response.text();
      const match = text.match(/ClientVersion\s*=\s*(\d+)/i);
      const version = match ? Number(match[1]) : 0;
      if (version > 2000000) {
        cachedCs2Version = { version, at: Date.now() };
        return version;
      }
    }
  } catch { /* используем запасную версию */ }
  return cachedCs2Version.version || DEFAULT_CS2_CLIENT_VERSION;
}

function queryCs2Gc(client, options = {}) {
  const version = options.clientVersion || DEFAULT_CS2_CLIENT_VERSION;
  const accountId32 = options.accountId32 || (client.steamID ? client.steamID.accountid : 0);
  const nowFn = options.now || (() => Date.now());
  const gcTimeoutMs = options.gcTimeoutMs || 14000;
  const settleMs = options.gcSettleMs || 1400;
  return new Promise((resolve) => {
    const state = {
      ok: false,
      penaltySeconds: 0,
      penaltyReason: null,
      cheatingPenaltyLevel: 0,
      vacBanned: false,
      gcVacCode: 0,
    };
    let done = false;
    let welcomeReceived = false;
    let helloInterval = null;
    let settleTimer = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(hardTimer);
      if (helloInterval) clearInterval(helloInterval);
      if (settleTimer) clearTimeout(settleTimer);
      client.removeListener('receivedFromGC', onGc);
      try { client.gamesPlayed([]); } catch { /* ignore */ }
      resolve(state);
    };
    const scheduleSettle = () => { if (!settleTimer) settleTimer = setTimeout(finish, settleMs); };
    const applyMatchmakingHello = (buf) => {
      const nowMs = nowFn();
      const fields = decodeProtoFields(buf);
      const rawSeconds = getUint32(fields, 4);
      const rawReason = getUint32(fields, 5);
      const vac = getUint32(fields, 6);
      const level = getUint32(fields, 17);
      const secs = normalizeCooldownSeconds(rawSeconds, nowMs);
      if (secs > state.penaltySeconds) state.penaltySeconds = secs;
      if (rawReason !== null && (secs > 0 || state.penaltySeconds > 0)) {
        if (state.penaltyReason === null || rawReason > 0) state.penaltyReason = rawReason;
      }
      if (vac !== null && vac > 0) {
        state.vacBanned = true;
        state.gcVacCode = Math.max(state.gcVacCode, vac);
      }
      // Поле 17 в CMsgGCCStrike15_v2_MatchmakingGC2ClientHello — player_level, не уровень VAC Live.
      state.ok = true;
    };
    const applyPenaltyNotification = (buf) => {
      const fields = decodeProtoFields(buf);
      const reason = getUint32(fields, 2);
      const rawSeconds = getUint32(fields, 3);
      const cheatLvl = getUint32(fields, 5);
      const secs = normalizeCooldownSeconds(rawSeconds, nowFn());
      if (secs > state.penaltySeconds) state.penaltySeconds = secs;
      if (reason !== null && (reason > 0 || state.penaltyReason === null)) state.penaltyReason = reason;
      if (cheatLvl !== null && cheatLvl > 0) state.cheatingPenaltyLevel = Math.max(state.cheatingPenaltyLevel, Math.min(cheatLvl, 1000));
      state.ok = true;
    };
    const applyClientWelcome = (buf) => {
      try {
        const welcomeFields = decodeProtoFields(buf);
        for (const cacheBuf of getAllBytes(welcomeFields, 3)) {
          const cacheFields = decodeProtoFields(cacheBuf);
          for (const objBuf of getAllBytes(cacheFields, 2)) {
            const objFields = decodeProtoFields(objBuf);
            if (getUint32(objFields, 1) !== SO_GAME_ACCOUNT_CLIENT_TYPE_ID) continue;
          }
        }
      } catch { /* ignore */ }
    };
    const sendClientHello = () => {
      if (done || welcomeReceived) return;
      const payload = Buffer.concat([
        encodeVarintField(1, version),
        encodeVarintField(3, 0),
        encodeVarintField(4, 0),
        encodeVarintField(9, 0),
      ]);
      try { client.sendToGC(CS2_APP_ID, MSG_CLIENT_HELLO, {}, payload); } catch { /* ignore */ }
    };
    const onGc = (appid, msgType, payload) => {
      if (done || appid !== CS2_APP_ID) return;
      try {
        if (msgType === MSG_CLIENT_WELCOME) {
          welcomeReceived = true;
          if (helloInterval) { clearInterval(helloInterval); helloInterval = null; }
          applyClientWelcome(payload);
          try { client.sendToGC(CS2_APP_ID, MSG_MM_CLIENT_TO_GC_HELLO, {}, Buffer.alloc(0)); } catch { /* ignore */ }
          try {
            client.sendToGC(CS2_APP_ID, MSG_CLIENT_REQUEST_PLAYERS_PROFILE, {}, Buffer.concat([
              encodeVarintField(3, accountId32),
              encodeVarintField(4, 32),
            ]));
          } catch { /* ignore */ }
        } else if (msgType === MSG_MM_GC_TO_CLIENT_HELLO) {
          applyMatchmakingHello(payload);
          scheduleSettle();
        } else if (msgType === MSG_PLAYERS_PROFILE) {
          const fields = decodeProtoFields(payload);
          const profiles = getAllBytes(fields, 2);
          if (profiles[0]) applyMatchmakingHello(profiles[0]);
          scheduleSettle();
        } else if (msgType === MSG_SERVER_NOTIFICATION_FOR_USER_PENALTY) {
          applyPenaltyNotification(payload);
          scheduleSettle();
        } else if (msgType === MSG_MM_GC_TO_CLIENT_ABANDON) {
          const fields = decodeProtoFields(payload);
          const secs = normalizeCooldownSeconds(getUint32(fields, 3), nowFn());
          const reason = getUint32(fields, 4);
          if (secs > state.penaltySeconds) {
            state.penaltySeconds = secs;
            if (reason !== null) state.penaltyReason = reason;
          }
          state.ok = true;
        }
      } catch { /* ignore malformed GC packets */ }
    };
    const hardTimer = setTimeout(finish, gcTimeoutMs);
    client.on('receivedFromGC', onGc);
    try {
      client.gamesPlayed([CS2_APP_ID]);
    } catch {
      finish();
      return;
    }
    setTimeout(sendClientHello, 300);
    helloInterval = setInterval(sendClientHello, 1600);
  });
}

async function fetchGcpdMatchmaking(steamId64, cookies, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || 10000;
  const headers = {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml',
    'Accept-Language': 'en-US,en;q=0.8',
  };
  if (Array.isArray(cookies) && cookies.length) headers.Cookie = cookies.join('; ');
  try {
    const response = await responseWithTimeout(fetchImpl, GCPD_URL(steamId64), { headers }, timeoutMs);
    if (!response.ok) return { ...parseGcpdMatchmaking(''), error: `GCPD HTTP ${response.status}` };
    const html = await response.text();
    return parseGcpdMatchmaking(html, { nowMs: options.nowMs });
  } catch (err) {
    return { ...parseGcpdMatchmaking(''), error: err.message || 'GCPD недоступен' };
  }
}

/**
 * Полная проверка одного аккаунта: VAC Live, VAC Ban и срок окончания бана/кулдауна.
 */
async function checkVacLiveAccount(account, options = {}) {
  if (!hasVacLiveCredentials(account)) {
    const error = new Error('Для проверки VAC Live нужны логин, пароль, Steam Guard и SteamID');
    error.code = 'NO_CREDENTIALS';
    throw error;
  }
  let SteamUser;
  try {
    SteamUser = options.SteamUser || require('steam-user');
  } catch (err) {
    const error = new Error(`Не удалось загрузить steam-user: ${err.message}`);
    error.code = 'NO_STEAM_USER';
    throw error;
  }
  const fetchImpl = options.fetchImpl || fetch;
  const nowFn = options.now || (() => Date.now());
  const logonTimeoutMs = options.logonTimeoutMs || 25000;
  const webSessionTimeoutMs = options.webSessionTimeoutMs || 12000;
  const shared = account.mfa?.sharedSecret || account.sharedSecret;
  const steamId64 = String(account.steamId64 || '').trim();

  const client = new SteamUser({
    autoRelogin: false,
    enablePicsCache: false,
    dataDirectory: null,
  });

  let cmVacBans = 0;
  let cmVacAppIds = [];
  let limitations = { limited: false, community: false, locked: false };
  let cookiesResolve;
  let cookiesSettled = false;
  const cookiesPromise = new Promise((resolve) => { cookiesResolve = resolve; });
  const finishCookies = (cookies) => {
    if (cookiesSettled) return;
    cookiesSettled = true;
    cookiesResolve(Array.isArray(cookies) ? cookies : []);
  };

  client.on('vacBans', (num, appids) => {
    if (Number(num) > 0) cmVacBans = Math.max(cmVacBans, Number(num));
    if (Array.isArray(appids)) cmVacAppIds = appids.map(Number);
  });
  client.on('accountLimitations', (limited, community, locked) => {
    limitations = { limited: Boolean(limited), community: Boolean(community), locked: Boolean(locked) };
  });
  client.on('steamGuard', (_domain, callback) => {
    try {
      callback(generateSteamGuard(shared).code);
    } catch {
      try { client.logOff(); } catch { /* ignore */ }
    }
  });
  client.on('webSession', (_sessionId, cookies) => {
    if (Array.isArray(cookies) && cookies.length) finishCookies(cookies);
  });
  client.on('error', () => { /* обрабатывается через промис logon */ });

  const waitLogon = new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Steam не ответил вовремя (таймаут входа)'));
    }, logonTimeoutMs);
    client.once('loggedOn', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    });
    client.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(err.message || 'Ошибка входа в Steam'));
    });
    client.once('disconnected', (eresult, msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(msg || `Steam разорвал соединение (${eresult})`));
    });
  });

  try {
    const twoFactorCode = generateSteamGuard(shared).code;
    client.logOn({
      accountName: account.login,
      password: String(account.password),
      twoFactorCode,
      machineName: 'Steam Switcher',
      autoRelogin: false,
      dontRememberMachine: true,
    });
    await waitLogon;

    const cookies = await Promise.race([
      cookiesPromise,
      new Promise((resolve) => setTimeout(() => resolve([]), webSessionTimeoutMs)),
    ]);

    const clientVersion = await resolveCs2ClientVersion(fetchImpl, options.versionTimeoutMs || 4000);
    const [gc, gcpd] = await Promise.all([
      queryCs2Gc(client, {
        clientVersion,
        accountId32: client.steamID ? client.steamID.accountid : Number(account.steamId64 || 0),
        gcTimeoutMs: options.gcTimeoutMs || 14000,
        gcSettleMs: options.gcSettleMs || 1400,
        now: nowFn,
      }),
      fetchGcpdMatchmaking(steamId64, cookies, {
        fetchImpl,
        timeoutMs: options.gcpdTimeoutMs || 10000,
        nowMs: nowFn(),
      }),
    ]);

    const penalty = describeCs2Penalty(gc.penaltyReason, gc.cheatingPenaltyLevel);
    const vacLive = Boolean(penalty.vacLive || gcpd.vacLive);
    let vacUntil = gcpd.vacUntil || '';
    if (!vacUntil && vacLive) {
      if (gcpd.cooldownUntil) vacUntil = gcpd.cooldownUntil;
      else if (gc.penaltySeconds > 0) vacUntil = new Date(nowFn() + gc.penaltySeconds * 1000).toISOString();
    }
    const vacBanned = Boolean(cmVacBans > 0 || gc.vacBanned || gcpd.vacBan || vacLive);
    return {
      ok: true,
      checkedAt: new Date(nowFn()).toISOString(),
      vacLive,
      vacBanned,
      vacUntil,
      cooldownUntil: gcpd.cooldownUntil || '',
      cooldownLevel: Math.max(gcpd.cooldownLevel || 0, gc.cheatingPenaltyLevel || 0),
      penaltyReason: gc.penaltyReason,
      penaltyLabel: penalty.label,
      gcVacCode: gc.gcVacCode || 0,
      cmVacBans,
      cmVacAppIds,
      gcpdOk: gcpd.ok,
      gcpdError: gcpd.error || '',
      source: vacLive ? (penalty.vacLive ? 'cs2-gc' : 'gcpd') : 'steam',
    };
  } finally {
    try { client.removeAllListeners(); } catch { /* ignore */ }
    try { client.on('error', () => {}); } catch { /* ignore */ }
    try { client.logOff(); } catch { /* ignore */ }
  }
}

/* -------------------------------------------------------------------------- */
/*  Очередь фоновой проверки VAC Live                                         */
/* -------------------------------------------------------------------------- */

function createVacLiveService({
  getAccount,
  getAccounts,
  updateAccount,
  isEnabled,
  onChanged,
  checkImpl,
  now,
  logger,
  ttlMs = VAC_LIVE_TTL_MS,
  errorTtlMs = VAC_LIVE_ERROR_TTL_MS,
  delayMs = 900,
}) {
  const queue = [];
  const queued = new Set();
  const forced = new Set();
  const inFlight = new Set();
  let running = false;
  let changedTimer = null;
  const nowFn = now || (() => Date.now());
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function notifyChanged() {
    if (!onChanged) return;
    if (changedTimer) return;
    changedTimer = setTimeout(() => {
      changedTimer = null;
      try { onChanged(); } catch (err) { logger?.(err); }
    }, 120);
  }

  function isEligible(account, force = false) {
    if (!hasVacLiveCredentials(account)) return false;
    if (typeof isEnabled === 'function' && !isEnabled()) return false;
    if (force) return true;
    const profile = account.profile || {};
    const checkedAt = Date.parse(profile.vacCheckedAt || 0) || 0;
    if (!checkedAt) return true;
    if (profile.vacCheckError) return nowFn() - checkedAt > errorTtlMs;
    return nowFn() - checkedAt > ttlMs;
  }

  function requestRefresh(accountIds, options = {}) {
    const ids = Array.isArray(accountIds) ? accountIds : [accountIds];
    for (const id of ids) {
      if (!id || inFlight.has(id) || queued.has(id)) continue;
      const account = getAccount(id);
      if (!isEligible(account, Boolean(options.force))) continue;
      queue.push(id);
      queued.add(id);
      if (options.force) forced.add(id);
    }
    processQueue().catch((err) => logger?.(err));
  }

  function requestAll(options = {}) {
    const accounts = typeof getAccounts === 'function' ? getAccounts() : [];
    requestRefresh(accounts.map((account) => account.id), options);
  }

  async function processQueue() {
    if (running) return;
    running = true;
    try {
      let first = true;
      while (queue.length) {
        const id = queue.shift();
        queued.delete(id);
        const wasForced = forced.delete(id);
        const account = getAccount(id);
        if (!isEligible(account, wasForced) || inFlight.has(id)) continue;
        if (!first && delayMs > 0) await sleep(delayMs);
        first = false;
        inFlight.add(id);
        try {
          const check = typeof checkImpl === 'function' ? checkImpl : checkVacLiveAccount;
          const result = await check(getAccount(id));
          const latest = getAccount(id);
          if (!latest) continue;
          const prev = latest.profile || {};
          const checkedAt = result.checkedAt || new Date(nowFn()).toISOString();
          const profile = {
            ...prev,
            ok: prev.ok !== undefined ? prev.ok : true,
            checkedAt: prev.checkedAt || checkedAt,
            vacBanned: result.vacBanned === true ? true : (result.vacBanned === false ? (prev.vacBanned === true ? true : false) : (prev.vacBanned ?? null)),
            vacLive: result.vacLive === true,
            vacUntil: result.vacLive === true ? (result.vacUntil || '') : '',
            vacCheckedAt: checkedAt,
            vacCooldownUntil: result.cooldownUntil || '',
            vacCheckError: '',
          };
          updateAccount(id, { profile });
          notifyChanged();
        } catch (err) {
          const latest = getAccount(id);
          if (latest) {
            const prev = latest.profile || { ok: true, checkedAt: '', vacBanned: null, vacLive: null };
            updateAccount(id, {
              profile: {
                ...prev,
                vacCheckedAt: new Date(nowFn()).toISOString(),
                vacCheckError: (err && err.message) || 'Ошибка проверки VAC Live',
              },
            });
            notifyChanged();
          }
          logger?.(err);
        } finally {
          inFlight.delete(id);
        }
      }
    } finally {
      running = false;
      if (queue.length) processQueue().catch((err) => logger?.(err));
    }
  }

  return {
    requestRefresh,
    requestAll,
    isEligible,
    get pending() { return queue.length + inFlight.size; },
    _reset() { queue.length = 0; queued.clear(); forced.clear(); inFlight.clear(); running = false; },
  };
}

module.exports = {
  VAC_LIVE_TTL_MS,
  VAC_LIVE_ERROR_TTL_MS,
  VAC_LIVE_REASONS,
  DEFAULT_CS2_CLIENT_VERSION,
  hasVacLiveCredentials,
  parseGcpdMatchmaking,
  parseGmtTimestamp,
  describeCs2Penalty,
  normalizeCooldownSeconds,
  resolveCs2ClientVersion,
  fetchGcpdMatchmaking,
  queryCs2Gc,
  checkVacLiveAccount,
  createVacLiveService,
  encodeVarintField,
  decodeProtoFields,
  getUint32,
  getAllBytes,
  _setCachedCs2Version(version) { cachedCs2Version = { version, at: Date.now() }; },
};
