'use strict';

const crypto = require('node:crypto');

const STEAM_ID64_BASE = 76561197960265728n;
const GUARD_ALPHABET = '23456789BCDFGHJKMNPQRTVWXY';
const GUARD_PERIOD = 30;

function normalizeSteamId(value) {
  if (value === null || value === undefined) return null;
  let raw = String(value).trim();
  if (!raw) return null;

  // SteamID3: [U:1:12345] или U:1:12345
  const id3 = raw.match(/^\[?U:1:(\d+)\]?$/i);
  if (id3) {
    const accountId = BigInt(id3[1]);
    if (accountId > 0xffffffffn) return null;
    return formatSteamId(STEAM_ID64_BASE + accountId);
  }

  if (!/^\d{1,20}$/.test(raw)) return null;
  try {
    let id = BigInt(raw);
    if (id >= STEAM_ID64_BASE && id < STEAM_ID64_BASE + 0x100000000n) {
      return formatSteamId(id);
    }
    // AccountID (32 бита), например 58473269 из папки userdata.
    if (id > 0n && id <= 0xffffffffn) {
      id += STEAM_ID64_BASE;
      return formatSteamId(id);
    }
  } catch {
    return null;
  }
  return null;
}

function formatSteamId(id) {
  const accountId = id - STEAM_ID64_BASE;
  return {
    steamId64: id.toString(),
    accountId32: accountId.toString(),
    steamId3: `[U:1:${accountId.toString()}]`,
  };
}

function steamId64ToAccountId(steamId64) {
  const normalized = normalizeSteamId(steamId64);
  return normalized ? normalized.accountId32 : null;
}

/**
 * Декодирует shared_secret из base64 (в т.ч. base64url) или hex.
 */
function decodeSharedSecret(secret) {
  let raw = String(secret ?? '').trim().replace(/\s+/g, '');
  if (!raw) {
    const error = new Error('Shared Secret не указан');
    error.code = 'EMPTY_SHARED_SECRET';
    throw error;
  }

  let buffer;
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length % 2 === 0 && raw.length >= 10) {
    buffer = Buffer.from(raw, 'hex');
  } else {
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
      const error = new Error('Shared Secret не похож на base64 или hex');
      error.code = 'INVALID_SHARED_SECRET';
      throw error;
    }
    raw = raw.replace(/-/g, '+').replace(/_/g, '/');
    raw += '='.repeat((4 - (raw.length % 4)) % 4);
    buffer = Buffer.from(raw, 'base64');
  }

  if (buffer.length < 5) {
    const error = new Error('Shared Secret слишком короткий');
    error.code = 'INVALID_SHARED_SECRET';
    throw error;
  }
  return buffer;
}

function isValidSharedSecret(secret) {
  try {
    decodeSharedSecret(secret);
    return true;
  } catch {
    return false;
  }
}

/**
 * Steam Guard TOTP: HMAC-SHA1(secret, floor(time / 30)), 5 символов из алфавита Steam.
 */
function generateSteamGuard(sharedSecret, timeOffsetSeconds = 0, nowMs = Date.now()) {
  const secret = Buffer.isBuffer(sharedSecret) ? sharedSecret : decodeSharedSecret(sharedSecret);
  const unixSeconds = Math.floor(nowMs / 1000) + Math.trunc(Number(timeOffsetSeconds) || 0);
  const counter = Math.floor(unixSeconds / GUARD_PERIOD);

  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuffer.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', secret).update(counterBuffer).digest();
  const start = hmac[hmac.length - 1] & 0x0f;
  const fullCode = ((hmac[start] & 0x7f) << 24)
    | ((hmac[start + 1] & 0xff) << 16)
    | ((hmac[start + 2] & 0xff) << 8)
    | (hmac[start + 3] & 0xff);

  let codeInt = fullCode;
  let code = '';
  for (let i = 0; i < 5; i += 1) {
    code += GUARD_ALPHABET[codeInt % GUARD_ALPHABET.length];
    codeInt = Math.floor(codeInt / GUARD_ALPHABET.length);
  }

  const secondsRemaining = GUARD_PERIOD - (unixSeconds % GUARD_PERIOD);
  return {
    code,
    secondsRemaining,
    period: GUARD_PERIOD,
    progress: secondsRemaining / GUARD_PERIOD,
    serverTime: unixSeconds,
  };
}

function cleanString(value, max = 4096) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).trim().slice(0, max);
}

/**
 * Разбирает объект .maFile от Steam Desktop Authenticator.
 */
function parseMaFileObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    const error = new Error('maFile не является JSON-объектом');
    error.code = 'BAD_MAFILE';
    throw error;
  }

  const session = obj.Session && typeof obj.Session === 'object' ? obj.Session : {};
  const sharedSecret = cleanString(obj.shared_secret || obj.sharedSecret || obj.sharedSecret || '');
  const login = cleanString(obj.account_name || obj.accountName || obj.username || '');
  const steamIdRaw = obj.steamid || obj.steam_id || obj.SteamID || obj.steamId || session.SteamID || '';
  const steamId = normalizeSteamId(steamIdRaw);

  if (!sharedSecret) {
    const error = new Error('В maFile отсутствует shared_secret');
    error.code = 'NO_SHARED_SECRET';
    throw error;
  }
  decodeSharedSecret(sharedSecret);

  const warnings = [];
  if (!login) warnings.push('В maFile не указан account_name');
  if (!steamId && steamIdRaw) warnings.push('Не удалось распознать SteamID из maFile');

  return {
    login,
    personaName: cleanString(obj.persona_name || obj.personaName || ''),
    steamId64: steamId ? steamId.steamId64 : '',
    accountId32: steamId ? steamId.accountId32 : '',
    sharedSecret,
    mfa: {
      sharedSecret,
      identitySecret: cleanString(obj.identity_secret || obj.identitySecret || ''),
      deviceId: cleanString(obj.device_id || obj.deviceId || ''),
      steamId: steamId ? steamId.steamId64 : cleanString(steamIdRaw),
      revokeCode: cleanString(obj.revocation_code || obj.revoke_code || obj.revokeCode || obj.revocationCode || ''),
      uri: cleanString(obj.uri || ''),
      fullyEnrolled: obj.fully_enrolled !== undefined ? Boolean(obj.fully_enrolled) : true,
      tokenGid: cleanString(obj.token_gid || obj.tokenGid || ''),
    },
    warnings,
  };
}

function parseMaFileText(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''));
  } catch {
    const error = new Error('Файл не является корректным JSON maFile');
    error.code = 'BAD_MAFILE_JSON';
    throw error;
  }
  return parseMaFileObject(parsed);
}

module.exports = {
  GUARD_PERIOD,
  normalizeSteamId,
  steamId64ToAccountId,
  decodeSharedSecret,
  isValidSharedSecret,
  generateSteamGuard,
  parseMaFileObject,
  parseMaFileText,
};
