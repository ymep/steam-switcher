'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { FIELD_KEYS, FIELD_DEFS } = require('./fields');
const { emptyFields, normalizeAccountObject, parseAccountText, cleanValue } = require('./accountFormat');
const { normalizeSteamId, isValidSharedSecret, parseMaFileText } = require('./sda');
const { parseVdf, getKey } = require('./vdf');
const { parseLoginUsersObject, parseConfigAccounts } = require('./steamReader');

const MAX_FILE_SIZE = 4 * 1024 * 1024;
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'steamapps', 'appcache', 'depotcache', 'dumps', 'logs', 'graphics',
  'resource', 'clientui', 'tenfoot', 'controller_base', 'public', 'millennium', 'bin', 'package',
  'steamui', 'friends', 'userdata', 'htmlcache', 'webview_data', '.cache',
]);

function walkFiles(rootDir, options = {}) {
  const maxDepth = options.maxDepth ?? 7;
  const maxFiles = options.maxFiles ?? 5000;
  const files = [];
  const queue = [{ dir: rootDir, depth: 0 }];

  while (queue.length && files.length < maxFiles) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (depth < maxDepth && !SKIP_DIRS.has(entry.name.toLowerCase())) {
          queue.push({ dir: full, depth: depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.size > MAX_FILE_SIZE) continue;
      files.push({
        full,
        name: entry.name,
        lower: entry.name.toLowerCase(),
        rel: path.relative(rootDir, full),
        size: stat.size,
      });
    }
  }
  return files;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

function createSdaFields(sda, fileName) {
  const fields = emptyFields();
  fields.login = sda.login || '';
  fields.accountId = sda.steamId64 || '';
  fields.accountUsername = sda.personaName || '';
  fields.sharedSecret = sda.sharedSecret || '';
  fields.mfaFile = fileName || '';
  return {
    fields,
    mfa: { ...sda.mfa, fileName: fileName || '' },
    warnings: sda.warnings || [],
  };
}

function sdaFieldsToRecord(sda, fileName) {
  const base = createSdaFields(sda, fileName);
  return {
    ...base.fields,
    mfa: base.mfa,
    sources: ['sda', 'steamdata'],
    savedSession: false,
    lastUsedAt: '',
    steamMeta: null,
    warnings: base.warnings,
    _mfaFileName: fileName || '',
  };
}

function looksLikeSda(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return Boolean(obj.shared_secret || obj.sharedSecret) && Boolean(obj.account_name || obj.accountName || obj.steamid || obj.SteamID || obj.identity_secret);
}

function looksLikeAccountObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const normalized = normalizeAccountObject(obj);
  if (!normalized.login) return false;
  // Защита от случайных JSON вроде package.json.
  return Boolean(normalized.password || normalized.sharedSecret || normalized.email || normalized.accountId || normalized.accountLink || normalized.mfaFile);
}

function mergeRecord(bucket, incoming, source) {
  for (const key of FIELD_KEYS) {
    const value = cleanValue(incoming[key]);
    if (!value) continue;
    if (key === 'sharedSecret') {
      if (!bucket[key] || (!isValidSharedSecret(bucket[key]) && isValidSharedSecret(value))) bucket[key] = value;
      continue;
    }
    if (key === 'mfaFile') {
      if (!bucket[key]) bucket[key] = value;
      continue;
    }
    if (!bucket[key]) bucket[key] = value;
  }

  const rawId = normalizeSteamId(incoming.accountId);
  if (rawId) {
    bucket.accountId = rawId.steamId64;
    bucket.steamId64 = rawId.steamId64;
  } else if (incoming.accountId && !bucket.accountId) {
    bucket.accountId = cleanValue(incoming.accountId);
  }

  if (incoming.mfa && typeof incoming.mfa === 'object') {
    const existing = bucket.mfa || {};
    bucket.mfa = {
      ...existing,
      ...Object.fromEntries(Object.entries(incoming.mfa).filter(([, value]) => value !== '' && value !== undefined && value !== null)),
    };
  }
  if (bucket.sharedSecret && !bucket.mfa) {
    try {
      if (isValidSharedSecret(bucket.sharedSecret)) {
        bucket.mfa = {
          sharedSecret: bucket.sharedSecret,
          steamId: bucket.steamId64 || bucket.accountId || '',
        };
      }
    } catch {
      // некорректный секрет отметим предупреждением ниже
    }
  }
  if (bucket.mfa && bucket.sharedSecret) bucket.mfa.sharedSecret = bucket.sharedSecret;

  bucket.sources = Array.isArray(bucket.sources) ? bucket.sources : [];
  const addSource = (value) => {
    if (value && !bucket.sources.includes(value)) bucket.sources.push(value);
  };
  addSource(source);
  for (const item of incoming.sources || []) addSource(item);

  if (incoming.savedSession) bucket.savedSession = true;
  if (incoming.autoLogin) bucket.autoLogin = true;
  if (incoming.rememberPassword) bucket.rememberPassword = true;
  if (incoming.country && !bucket.country) bucket.country = cleanValue(incoming.country).slice(0, 128);
  if (incoming.extra && typeof incoming.extra === 'object' && !Array.isArray(incoming.extra)) {
    bucket.extra = { ...(bucket.extra || {}) };
    for (const [key, value] of Object.entries(incoming.extra)) {
      const cleaned = cleanValue(value);
      if (cleaned && bucket.extra[key] === undefined) bucket.extra[key] = cleaned;
    }
  }
  if (incoming.lastUsedAt) {
    const incomingTime = Date.parse(incoming.lastUsedAt);
    const existingTime = bucket.lastUsedAt ? Date.parse(bucket.lastUsedAt) : 0;
    if (!Number.isNaN(incomingTime) && incomingTime > (existingTime || 0)) bucket.lastUsedAt = incoming.lastUsedAt;
  }
  if (incoming.steamMeta) {
    bucket.steamMeta = { ...(bucket.steamMeta || {}), ...incoming.steamMeta };
  }
  if (incoming.warnings?.length) {
    bucket.warnings = [...new Set([...(bucket.warnings || []), ...incoming.warnings])];
  }
  if (incoming._mfaFileName) bucket._mfaFileName = bucket._mfaFileName || incoming._mfaFileName;
}

function buildBuckets() {
  const buckets = [];

  function findMatch(record) {
    const idInfo = normalizeSteamId(record.accountId);
    const id = idInfo ? idInfo.steamId64 : '';
    const login = cleanValue(record.login).toLowerCase();
    const byId = id ? buckets.find((bucket) => bucket.steamId64 === id) : null;
    if (byId) return byId;
    if (login) {
      const byLogin = buckets.find((bucket) => cleanValue(bucket.login).toLowerCase() === login);
      if (byLogin) {
        if (!id || !byLogin.steamId64 || byLogin.steamId64 === id) return byLogin;
      }
    }
    if (id) {
      // SDA без логина может совпасть с записью, где уже известен SteamID в accountId.
      return buckets.find((bucket) => normalizeSteamId(bucket.accountId)?.steamId64 === id) || null;
    }
    return null;
  }

  function add(record, source) {
    if (!record) return;
    const idInfo = normalizeSteamId(record.accountId);
    if (!cleanValue(record.login) && !idInfo) return;
    let bucket = findMatch(record);
    if (!bucket) {
      bucket = { ...emptyFields(), note: '', sources: [], savedSession: false, lastUsedAt: '', warnings: [] };
      buckets.push(bucket);
    }
    const withId = idInfo ? { ...record, accountId: idInfo.steamId64 } : record;
    mergeRecord(bucket, withId, source);
  }

  return { buckets, add };
}

/**
 * Сканирует папку SteamData / резервную копию Steam / maFiles и собирает аккаунты.
 */
function scanSteamData(rootDir, options = {}) {
  const root = path.resolve(String(rootDir || ''));
  if (!rootDir || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    const error = new Error('Папка не найдена');
    error.code = 'DIR_NOT_FOUND';
    throw error;
  }

  let files;
  if (Array.isArray(options.filePaths) && options.filePaths.length) {
    // Сканирование только явно выбранных файлов (диалог выбора файлов).
    files = options.filePaths.map((filePath) => {
      const full = path.resolve(filePath);
      const name = path.basename(full);
      let size = 0;
      try { size = fs.statSync(full).size; } catch { size = 0; }
      return { full, name, lower: name.toLowerCase(), rel: name, size };
    });
  } else {
    files = walkFiles(root, options);
  }
  const { buckets, add } = buildBuckets();
  const stats = {
    root,
    filesScanned: files.length,
    loginUsersFiles: 0,
    configFiles: 0,
    sdaFiles: 0,
    textFiles: 0,
    jsonFiles: 0,
    manifestFiles: 0,
    ssfnFiles: 0,
    textAccounts: 0,
    sdaAccounts: 0,
    steamAccounts: 0,
    errors: [],
    manifestNames: [],
  };

  const loginUsersById = new Map();
  const loginUsersList = [];
  const configAccounts = [];

  // Сначала SDA и текстовые аккаунты, затем Steam и конфиги — порядок влияет лишь на приоритет полей.
  for (const file of files) {
    if (/^ssfn/i.test(file.name)) {
      stats.ssfnFiles += 1;
      continue;
    }

    if (file.lower === 'loginusers.vdf') {
      const text = readText(file.full);
      if (!text) continue;
      try {
        const users = parseLoginUsersObject(parseVdf(text));
        stats.loginUsersFiles += 1;
        for (const [steamId64, info] of Object.entries(users)) {
          if (!info.login) continue;
          loginUsersById.set(steamId64, { ...(loginUsersById.get(steamId64) || {}), ...info });
        }
      } catch (err) {
        stats.errors.push({ file: file.rel, message: `loginusers.vdf: ${err.message}` });
      }
      continue;
    }

    if (file.lower === 'config.vdf') {
      const text = readText(file.full);
      if (!text) continue;
      try {
        configAccounts.push(...parseConfigAccounts(parseVdf(text)));
        stats.configFiles += 1;
      } catch (err) {
        stats.errors.push({ file: file.rel, message: `config.vdf: ${err.message}` });
      }
      continue;
    }

    if (file.lower === 'manifest.json') {
      const text = readText(file.full);
      if (!text) continue;
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed.maFiles)) {
          stats.manifestFiles += 1;
          stats.manifestNames.push(...parsed.maFiles.filter((name) => typeof name === 'string'));
          continue;
        }
      } catch {
        // не манифест SDA — попробуем как обычный JSON ниже
      }
    }

    if (file.lower.endsWith('.mafile')) {
      const text = readText(file.full);
      if (!text) continue;
      try {
        const sda = parseMaFileText(text);
        stats.sdaFiles += 1;
        stats.sdaAccounts += 1;
        add(sdaFieldsToRecord(sda, file.name), 'sda');
      } catch (err) {
        stats.errors.push({ file: file.rel, message: `maFile: ${err.message}` });
      }
      continue;
    }

    if (file.lower.endsWith('.json')) {
      const text = readText(file.full);
      if (!text) continue;
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        continue;
      }

      const candidates = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.accounts) ? parsed.accounts : [parsed]);
      let added = 0;
      for (const item of candidates) {
        if (looksLikeSda(item)) {
          try {
            const sda = parseMaFileText(JSON.stringify(item));
            stats.sdaFiles += 1;
            stats.sdaAccounts += 1;
            add(sdaFieldsToRecord(sda, file.name), 'sda');
            added += 1;
          } catch (err) {
            stats.errors.push({ file: file.rel, message: `SDA JSON: ${err.message}` });
          }
        } else if (looksLikeAccountObject(item)) {
          const normalized = normalizeAccountObject(item);
          stats.jsonFiles += 1;
          stats.textAccounts += 1;
          add({ ...normalized, sources: ['text', 'steamdata'] }, 'text');
          added += 1;
        }
      }
      if (added === 0 && candidates.length === 1 && candidates[0] && looksLikeAccountObject(candidates[0])) {
        const normalized = normalizeAccountObject(candidates[0]);
        stats.jsonFiles += 1;
        stats.textAccounts += 1;
        add({ ...normalized, sources: ['text', 'steamdata'] }, 'text');
      }
      continue;
    }

    const isTextCandidate = /\.(txt|csv|list|acc|accounts)$/i.test(file.name)
      || /(?:^|[_\-. ])(accounts?|accs?|steam|logins?|sda|мафайл|аккаунты)(?:[_\-. ]|$)/i.test(file.name);
    if (isTextCandidate) {
      const text = readText(file.full);
      if (!text) continue;
      const parsed = parseAccountText(text);
      if (parsed.accounts.length > 0) {
        stats.textFiles += 1;
        for (const account of parsed.accounts) {
          stats.textAccounts += 1;
          add({
            ...normalizeAccountObject(account),
            mfa: account.mfa || null,
            country: account.country || '',
            extra: account.extra || null,
            sources: ['text', 'steamdata'],
          }, 'text');
        }
      } else if (parsed.errors.length > 0 && /accounts?\.(txt|csv)$/i.test(file.name)) {
        stats.errors.push({ file: file.rel, message: `Не удалось разобрать строки: ${parsed.errors.length}` });
      }
    }
  }

  // loginusers: предпочитаем свежую запись по timestamp.
  for (const [steamId64, info] of loginUsersById) {
    loginUsersList.push({ steamId64, ...info });
  }
  loginUsersList.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  for (const info of loginUsersList) {
    stats.steamAccounts += 1;
    add({
      ...emptyFields(),
      login: info.login,
      accountId: info.steamId64,
      accountUsername: info.accountUsername || '',
      savedSession: Boolean(info.savedSession),
      autoLogin: Boolean(info.autoLogin),
      rememberPassword: Boolean(info.rememberPassword),
      lastUsedAt: info.lastUsedAt ? new Date(info.lastUsedAt).toISOString() : '',
      sources: ['steam', 'steamdata'],
      steamMeta: {
        accountName: info.login,
        personaName: info.accountUsername || '',
        savedSession: Boolean(info.savedSession),
      },
    }, 'steam');
  }

  // config.vdf: добираем логины, которых нет в loginusers.vdf.
  for (const info of configAccounts) {
    const exists = buckets.some((bucket) => bucket.steamId64 === info.steamId64
      || cleanValue(bucket.login).toLowerCase() === info.login.toLowerCase());
    if (exists) continue;
    stats.steamAccounts += 1;
    add({
      ...emptyFields(),
      login: info.login,
      accountId: info.steamId64,
      sources: ['steam', 'steamdata'],
      steamMeta: { accountName: info.login, personaName: '', savedSession: false },
    }, 'steam');
  }

  // Финализация: выбираем актуальный SteamID, проверяем секрет, чистим служебные поля.
  const accounts = buckets.map((bucket) => {
    const account = { ...emptyFields(), note: '' };
    for (const def of FIELD_DEFS) account[def.key] = cleanValue(bucket[def.key]);

    const idInfo = normalizeSteamId(account.accountId) || normalizeSteamId(bucket.steamId64);
    if (idInfo) {
      account.accountId = idInfo.steamId64;
      account.steamId64 = idInfo.steamId64;
    } else {
      account.steamId64 = '';
    }

    if (account.sharedSecret && !isValidSharedSecret(account.sharedSecret)) {
      bucket.warnings = [...(bucket.warnings || []), 'Shared Secret имеет неверный формат'];
    }
    if (bucket.mfa && (bucket.mfa.sharedSecret || account.sharedSecret)) {
      const mfa = { ...bucket.mfa };
      mfa.sharedSecret = account.sharedSecret || mfa.sharedSecret || '';
      mfa.steamId = mfa.steamId || account.steamId64 || '';
      mfa.accountName = mfa.accountName || account.login;
      if (!account.sharedSecret && mfa.sharedSecret) account.sharedSecret = mfa.sharedSecret;
      account.mfa = mfa;
    } else {
      account.mfa = null;
    }

    account.sources = bucket.sources.length ? [...new Set(bucket.sources)] : ['steamdata'];
    account.savedSession = Boolean(bucket.savedSession);
    if (bucket.autoLogin) account.autoLogin = true;
    if (bucket.rememberPassword) account.rememberPassword = true;
    account.lastUsedAt = bucket.lastUsedAt || '';
    if (bucket.steamMeta) account.steamMeta = bucket.steamMeta;
    if (bucket.country) account.country = bucket.country;
    if (bucket.extra && Object.keys(bucket.extra).length) account.extra = bucket.extra;
    account.warnings = [...new Set(bucket.warnings || [])];
    return account;
  }).filter((account) => account.login || account.steamId64);

  // Если рядом с аккаунтом нет логина, но есть SteamID — логин берём из loginusers (уже смерджено выше).
  stats.totalAccounts = accounts.length;
  stats.uniqueSteamAccounts = accounts.filter((account) => account.sources.includes('steam')).length;
  stats.mafileAccounts = accounts.filter((account) => account.mfa || isValidSharedSecret(account.sharedSecret)).length;

  return { accounts, stats };
}

module.exports = {
  scanSteamData,
  mergeRecord,
  looksLikeSda,
  looksLikeAccountObject,
};
