'use strict';

const { generateSteamGuard } = require('./sda');

/**
 * Получение refresh-token Steam для входа в клиент (platform type SteamClient).
 * Токен затем шифруется DPAPI и кладётся в local.vdf (см. steamLogin.js).
 */

function sharedSecretOf(account) {
  return String(account?.mfa?.sharedSecret || account?.sharedSecret || '').trim();
}

function canObtainRefreshToken(account) {
  if (!account || typeof account !== 'object') return false;
  const login = String(account.login || '').trim();
  const password = String(account.password || '');
  return Boolean(login && password && sharedSecretOf(account));
}

function decodeRefreshTokenPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/** Токен пригоден, если это JWT с неистёкшим exp (с запасом). */
function isUsableRefreshToken(token, nowMs = Date.now(), marginMs = 5 * 60 * 1000) {
  const payload = decodeRefreshTokenPayload(token);
  if (!payload) return false;
  if (typeof payload.sub !== 'string' || !/^\d{17}$/.test(payload.sub)) return false;
  if (typeof payload.exp === 'number' && payload.exp * 1000 <= nowMs + marginMs) return false;
  return true;
}

async function obtainSteamRefreshToken(account, options = {}) {
  if (!canObtainRefreshToken(account)) {
    const error = new Error('Для получения токена входа нужны логин, пароль и Steam Guard (shared_secret)');
    error.code = 'NO_CREDENTIALS';
    throw error;
  }
  let steamSession;
  try {
    steamSession = options.steamSession || require('steam-session');
  } catch (err) {
    const error = new Error(`Не удалось загрузить steam-session: ${err.message}`);
    error.code = 'STEAM_SESSION_UNAVAILABLE';
    throw error;
  }
  const { LoginSession, EAuthTokenPlatformType } = steamSession;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 30000;
  const login = String(account.login || '').trim();
  const password = String(account.password || '');
  const shared = sharedSecretOf(account);
  const session = new LoginSession(EAuthTokenPlatformType.SteamClient, {
    machineFriendlyName: 'Steam Switcher',
  });

  let timer = null;
  try {
    const authenticated = new Promise((resolve, reject) => {
      session.once('authenticated', resolve);
      session.once('error', (err) => reject(err instanceof Error ? err : new Error(String(err || 'Ошибка входа в Steam'))));
      session.once('timeout', () => reject(new Error('Steam не ответил вовремя')));
    });
    // Не даём unhandled rejection, если ошибка придёт после гонки с таймаутом.
    authenticated.catch(() => {});

    const guardCode = generateSteamGuard(shared).code;
    await session.startWithCredentials({ accountName: login, password, steamGuardCode: guardCode });
    if (!session.refreshToken) {
      await Promise.race([
        authenticated,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Steam не ответил вовремя')), timeoutMs);
        }),
      ]);
    }
    const token = session.refreshToken;
    if (!token || typeof token !== 'string') throw new Error('Steam не вернул refresh token');
    return token;
  } catch (err) {
    const error = new Error(`Не удалось получить токен входа Steam: ${err?.message || err}`);
    error.code = err?.code || 'STEAM_TOKEN_FAILED';
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    try { session.removeAllListeners?.(); } catch { /* ignore */ }
    try { session.on?.('error', () => {}); } catch { /* ignore */ }
  }
}

module.exports = {
  canObtainRefreshToken,
  decodeRefreshTokenPayload,
  isUsableRefreshToken,
  obtainSteamRefreshToken,
};
