'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseVdf, getKey } = require('./vdf');
const { normalizeSteamId } = require('./sda');

function readUtf8(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

function safeParseVdf(text) {
  if (!text) return { value: null, error: 'Файл не найден' };
  try {
    return { value: parseVdf(text), error: null };
  } catch (err) {
    return { value: null, error: err.message || 'Ошибка VDF' };
  }
}

function parseTimestamp(value) {
  const num = Number.parseInt(value, 10);
  if (!Number.isFinite(num) || num <= 0) return null;
  // Steam пишет Unix-время в секундах.
  const ms = num > 1e12 ? num : num * 1000;
  return ms;
}

/**
 * Чистая функция: loginusers.vdf -> аккаунты.
 */
function parseLoginUsersObject(root) {
  const result = {};
  if (!root || typeof root !== 'object') return result;
  const usersKey = Object.keys(root).find((key) => key.toLowerCase() === 'users');
  const users = usersKey ? root[usersKey] : root;
  if (!users || typeof users !== 'object') return result;

  for (const [rawId, info] of Object.entries(users)) {
    if (!info || typeof info !== 'object') continue;
    const normalizedId = normalizeSteamId(rawId);
    if (!normalizedId) continue;
    const login = String(getKey(info, 'AccountName', '') || '').trim();
    const persona = String(getKey(info, 'PersonaName', '') || '').trim();
    const remember = String(getKey(info, 'RememberPassword', '0')) === '1';
    const autoLogin = String(getKey(info, 'AutoLogin', '0')) === '1';
    const timestamp = parseTimestamp(getKey(info, 'timestamp', ''));

    result[normalizedId.steamId64] = {
      login,
      accountId: normalizedId.steamId64,
      accountUsername: persona,
      savedSession: remember || autoLogin,
      autoLogin,
      rememberPassword: remember,
      lastUsedAt: timestamp,
    };
  }
  return result;
}

/**
 * Чистая функция: config.vdf -> список { login, steamId64 } из секции Accounts.
 */
function parseConfigAccounts(root) {
  const list = [];
  if (!root || typeof root !== 'object') return list;

  // Ищем секцию Accounts с записями SteamID на любой глубине дерева config.vdf.
  function findAccountsNode(node) {
    if (!node || typeof node !== 'object') return null;
    for (const [key, value] of Object.entries(node)) {
      if (key.toLowerCase() === 'accounts' && value && typeof value === 'object') {
        const hasSteamIds = Object.values(value).some((item) => item && typeof item === 'object' && getKey(item, 'SteamID'));
        if (hasSteamIds) return value;
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        const found = findAccountsNode(value);
        if (found) return found;
      }
    }
    return null;
  }

  const accounts = findAccountsNode(root);
  if (!accounts) return list;
  for (const [login, info] of Object.entries(accounts)) {
    if (!info || typeof info !== 'object') continue;
    const rawId = getKey(info, 'SteamID', '');
    const normalized = normalizeSteamId(rawId);
    if (!normalized) continue;
    list.push({ login: login.trim(), steamId64: normalized.steamId64 });
  }
  return list;
}

function countConnectCache(steamDir) {
  const candidates = [
    path.join(steamDir, 'local.vdf'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Steam', 'local.vdf') : '',
  ].filter(Boolean);

  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const parsed = safeParseVdf(readUtf8(file));
    if (!parsed.value) continue;
    let count = 0;
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key.toLowerCase() === 'connectcache' && value && typeof value === 'object') {
          count += Object.keys(value).length;
        } else if (value && typeof value === 'object') {
          visit(value);
        }
      }
    };
    visit(parsed.value);
    if (count > 0 || file.startsWith(steamDir)) return count;
  }
  return 0;
}

function formatTimestamp(ms) {
  if (!ms) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

/**
 * Читает установленный Steam (или копию SteamData) и возвращает найденные аккаунты.
 */
function readSteamAccounts(steamDir) {
  const warnings = [];
  const accountsBySteamId = new Map();
  const loginUsersFile = path.join(steamDir, 'config', 'loginusers.vdf');
  const configFile = path.join(steamDir, 'config', 'config.vdf');

  // 1. loginusers.vdf — основной источник логинов, ников и сохранённых сессий.
  let loginUsers = {};
  if (fs.existsSync(loginUsersFile)) {
    const parsed = safeParseVdf(readUtf8(loginUsersFile));
    if (parsed.value) {
      loginUsers = parseLoginUsersObject(parsed.value);
    } else {
      warnings.push(`loginusers.vdf: ${parsed.error}`);
    }
  } else {
    warnings.push('loginusers.vdf не найден');
  }

  for (const [steamId64, info] of Object.entries(loginUsers)) {
    if (!info.login) continue;
    accountsBySteamId.set(steamId64, {
      login: info.login,
      accountId: steamId64,
      accountUsername: info.accountUsername || '',
      savedSession: info.savedSession,
      autoLogin: info.autoLogin,
      rememberPassword: info.rememberPassword,
      lastUsedAt: info.lastUsedAt ? formatTimestamp(info.lastUsedAt) : '',
      sources: ['steam'],
      steamMeta: {
        accountName: info.login,
        personaName: info.accountUsername || '',
        savedSession: info.savedSession,
      },
    });
  }

  // 2. config.vdf -> Accounts: логины, которые уже входили, но не попали в loginusers.
  let configAccountCount = 0;
  if (fs.existsSync(configFile)) {
    const parsed = safeParseVdf(readUtf8(configFile));
    if (parsed.value) {
      for (const item of parseConfigAccounts(parsed.value)) {
        configAccountCount += 1;
        if (!item.login) continue;
        const existing = accountsBySteamId.get(item.steamId64);
        if (existing) continue;
        const duplicateByLogin = [...accountsBySteamId.values()].some((acc) => acc.login.toLowerCase() === item.login.toLowerCase());
        if (duplicateByLogin) continue;
        accountsBySteamId.set(item.steamId64, {
          login: item.login,
          accountId: item.steamId64,
          accountUsername: '',
          savedSession: false,
          autoLogin: false,
          rememberPassword: false,
          lastUsedAt: '',
          sources: ['steam'],
          steamMeta: { accountName: item.login, personaName: '', savedSession: false },
        });
      }
    } else {
      warnings.push(`config.vdf: ${parsed.error}`);
    }
  } else {
    warnings.push('config.vdf не найден');
  }

  // 3. Текущий аккаунт: AutoLogin=1 с самым свежим timestamp.
  const autoLoginCandidates = Object.values(loginUsers).filter((item) => item.autoLogin && item.login);
  autoLoginCandidates.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  const currentAutoLogin = autoLoginCandidates[0]?.login || '';

  let ssfnFiles = 0;
  try {
    ssfnFiles = fs.readdirSync(steamDir).filter((name) => /^ssfn/i.test(name)).length;
  } catch {
    // ignore
  }

  let userdataIds = [];
  try {
    const dir = path.join(steamDir, 'userdata');
    userdataIds = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name) && entry.name !== '0')
      .map((entry) => entry.name);
  } catch {
    // ignore
  }

  return {
    accounts: [...accountsBySteamId.values()],
    currentAutoLogin,
    meta: {
      loginUsersCount: Object.keys(loginUsers).length,
      configAccountsCount: configAccountCount,
      connectCacheCount: countConnectCache(steamDir),
      ssfnFiles,
      userdataDirs: userdataIds.length,
      loginUsersFile,
      configFile,
    },
    warnings,
  };
}

module.exports = {
  readSteamAccounts,
  parseLoginUsersObject,
  parseConfigAccounts,
  countConnectCache,
  readUtf8,
};
