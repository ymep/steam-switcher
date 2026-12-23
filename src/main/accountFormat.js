'use strict';

const { FIELD_DEFS, FIELD_KEYS } = require('./fields');
const {
  parseMaFileObject,
  normalizeSteamId,
  isValidSharedSecret,
  decodeSharedSecret,
} = require('./sda');

const MAX_FIELD_LENGTH = 16384;
const DELIMITER_CHOICES = [':', ';', '|', '_', '\t'];

function emptyFields() {
  return Object.fromEntries(FIELD_KEYS.map((key) => [key, '']));
}

function cleanValue(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) value = value.map((item) => cleanValue(item)).filter(Boolean).join(', ');
  if (typeof value === 'object') return '';
  return String(value).replace(/\0/g, '').trim().slice(0, MAX_FIELD_LENGTH);
}

function isEmailLike(value) {
  return /^[^\s@:;|]+@[^\s@:;|]+\.[^\s@:;|]+$/i.test(String(value || '').trim());
}

function isUrlLike(value) {
  return /^(https?:\/\/|www\.)\S+$/i.test(String(value || '').trim());
}

function isJsonContainer(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  if (text[0] === '{') {
    const next = text.slice(1).trimStart()[0];
    return next === '"' || next === '}' || next === "'";
  }
  if (text[0] === '[') {
    const next = text.slice(1).trimStart()[0];
    return next === '{' || next === '"' || next === '[' || next === ']';
  }
  return false;
}

function isJsonObjectString(value) {
  const text = String(value || '').trim();
  return text.startsWith('{') && text.endsWith('}');
}

/**
 * Находит конец JSON-объекта/массива, начиная с позиции start (символ { или [).
 * Учитывает строки и экранирование.
 */
function findJsonEnd(line, start) {
  const stack = [];
  let inString = false;
  let escaped = false;

  for (let i = start; i < line.length; i += 1) {
    const ch = line[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length === 0) return -1;
      const expected = stack.pop();
      if (ch !== expected) return -1;
      if (stack.length === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Разбирает строку по разделителю с поддержкой:
 *  - кавычек "..." / '...' (внутри кавычек разделитель не работает);
 *  - встроенного JSON ({...} / [...]) — двоеточия и разделители внутри JSON игнорируются;
 *  - URL со схемой https:// и портом (для разделителя ':');
 *  - экранирования разделителя обратной косой чертой.
 */
function splitLineFields(line, delimiter = ':') {
  const delim = delimiter === '\\t' ? '\t' : delimiter;
  const fields = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];

    if (quote) {
      if (ch === '\\' && i + 1 < line.length) {
        const next = line[i + 1];
        if (next === quote || next === '\\') {
          current += next;
          i += 1;
        } else if (next === 'n') {
          current += '\n';
          i += 1;
        } else {
          current += ch;
        }
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    // Встроенный JSON в начале поля: { ... } или [ ... ] — единое поле.
    if ((ch === '{' || ch === '[') && current.trim() === '' && isJsonContainer(line.slice(i))) {
      const end = findJsonEnd(line, i);
      if (end === -1) {
        const error = new Error('Незакрытый JSON внутри строки аккаунта');
        error.code = 'UNCLOSED_JSON';
        throw error;
      }
      current = line.slice(i, end);
      i = end - 1;
      continue;
    }

    if ((ch === '"' || ch === "'") && current.trim() === '') {
      current = '';
      quote = ch;
      continue;
    }

    if (ch === '\\' && line[i + 1] === delim) {
      current += delim;
      i += 1;
      continue;
    }

    if (ch === delim) {
      if (delim === ':') {
        const rest = line.slice(i + 1);
        const schemeColon = rest.startsWith('//') && /https?$/i.test(current);
        const portColon = /^https?:\/\/\S*$/i.test(current) && /^\d{1,5}(?:[/?#]|$)/.test(rest);
        if (schemeColon) {
          current += '://';
          i += 2;
          continue;
        }
        if (portColon) {
          current += ':';
          continue;
        }
      }
      fields.push(current);
      current = '';
      continue;
    }

    current += ch;
  }

  if (quote) {
    const error = new Error('Незакрытая кавычка в строке');
    error.code = 'UNCLOSED_QUOTE';
    throw error;
  }

  fields.push(current);
  return fields;
}

function countDelimiter(line, delimiter) {
  try {
    const parts = splitLineFields(line, delimiter);
    return parts.length;
  } catch {
    return 0;
  }
}

/**
 * Автоматически определяет разделитель строки: ':', ';', '|', '_' или табуляция.
 */
function detectDelimiter(line) {
  const text = String(line || '').trim();
  if (!text) return ':';
  if (text.startsWith('{')) return ':';

  let best = ':';
  let bestScore = -Infinity;

  for (const delim of DELIMITER_CHOICES) {
    let parts;
    try {
      parts = splitLineFields(text, delim);
    } catch {
      continue;
    }
    const count = parts.length;
    if (count < 2) continue;
    // '_' слишком часто встречается внутри обычных слов: в авторежиме берём его только для длинных строк.
    if (delim === '_' && count < 4) continue;

    let score = 0;
    if (count === 19) score += 150;
    else if (count === 18) score += 135;
    else if (count >= 12 && count <= 22) score += 95 - Math.abs(count - 18) * 3;
    else if (count < 12) score += count * 3;
    if (count > 22) score -= (count - 22) * 14;

    const first = (parts[0] || '').trim();
    const second = (parts[1] || '').trim();
    if (first && !isUrlLike(first) && first.length <= 64 && !/\s/.test(first)) score += 14;
    if (second) score += 5;

    // Разделитель '_' часто встречается внутри логинов и ссылок — выбираем его только при явном перевесе.
    if (delim === '_' && (text.includes('://') || text.includes('@'))) score -= 18;
    if (delim === '\t' && count >= 18) score += 10;

    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }

  return best;
}

function stripWrappingQuotes(value) {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).replace(/\\(["'\\])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
    }
  }
  return trimmed;
}

function canonicalKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

const ALIASES = (() => {
  const map = {};
  for (const field of FIELD_DEFS) {
    map[canonicalKey(field.key)] = field.key;
    map[canonicalKey(field.format)] = field.key;
  }
  return {
    ...map,
    accountname: 'login',
    steamlogin: 'login',
    steamaccount: 'login',
    username: 'login',
    pass: 'password',
    steampassword: 'password',
    oldpassword: 'oldEmailPassword',
    secretanswer: 'securityAnswer',
    marketurl: 'marketLink',
    profilelink: 'accountLink',
    steamid: 'accountId',
    steamid64: 'accountId',
    steamid3: 'accountId',
    personaname: 'accountUsername',
    displayname: 'accountUsername',
    mafile: 'mfaFile',
    mafilepath: 'mfaFile',
    twofa: 'twoFa',
    '2fa': 'twoFa',
    twofactor: 'twoFa',
    twofactorcode: 'twoFa',
    note: 'note',
    notes: 'note',
  };
})();

/**
 * Приводит произвольный объект (JSON, maFile-подобный) к полям аккаунта.
 */
function normalizeAccountObject(raw) {
  const result = { ...emptyFields(), note: '', country: '', extra: null, mfa: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;

  const source = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) && !raw.login && !raw.account_name
    ? { ...raw.data, ...raw }
    : raw;

  for (const [rawKey, rawValue] of Object.entries(source)) {
    const key = ALIASES[canonicalKey(rawKey)];
    if (!key) continue;
    const value = cleanValue(rawValue);
    if (!value) continue;
    if (!result[key]) result[key] = value;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/*  Разбор встроенного maFile и дополнительных полей                   */
/* ------------------------------------------------------------------ */

function urlsFromText(text) {
  return String(text || '').match(/https?:\/\/[^\s,;|"']+/gi) || [];
}

function extractSteamIdFromLinks(text) {
  const source = String(text || '');
  const profile = source.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
  if (profile) return normalizeSteamId(profile[1]);
  const anyId = source.match(/\b(7656119\d{10})\b/);
  return anyId ? normalizeSteamId(anyId[1]) : null;
}

function mergeMfa(base, patch) {
  if (!base) return patch ? { ...patch } : null;
  if (!patch) return { ...base };
  const merged = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== '' && value !== undefined && value !== null) merged[key] = value;
  }
  return merged;
}

function applyInlineMaFile(fields, mfa, extras, warnings) {
  const candidate = fields.mfaFile;
  if (!isJsonObjectString(candidate)) return mfa;
  try {
    const parsed = parseMaFileObject(JSON.parse(candidate));
    const nextMfa = mergeMfa(mfa, { ...parsed.mfa, fileName: '' });
    if (parsed.login && !fields.login) fields.login = parsed.login;
    if (parsed.personaName && !fields.accountUsername) fields.accountUsername = parsed.personaName;
    if (parsed.sharedSecret && (!fields.sharedSecret || !isValidSharedSecret(fields.sharedSecret))) {
      fields.sharedSecret = parsed.sharedSecret;
    }
    if (parsed.steamId64 && !normalizeSteamId(fields.accountId)) fields.accountId = parsed.steamId64;
    extras.inlineMaFile = true;
    return nextMfa;
  } catch (err) {
    extras.malformedMaFile = true;
    warnings.push(`Встроенный maFile не удалось разобрать: ${err.message}`);
    return mfa;
  }
}

function finalizeParsed(fields, { mfa = null, extras = {}, warnings = [], format = 'standard' } = {}) {
  const cleanExtras = {};
  for (const [key, value] of Object.entries(extras || {})) {
    const cleaned = cleanValue(value);
    if (cleaned) cleanExtras[key] = cleaned;
  }

  let nextMfa = mfa ? mergeMfa(null, mfa) : null;

  // maFile может быть передан как JSON прямо в поле mfa_file (в т.ч. в 19-полевом формате).
  nextMfa = applyInlineMaFile(fields, nextMfa, cleanExtras, warnings);

  // Ссылки могут содержать SteamID.
  if (!normalizeSteamId(fields.accountId)) {
    const fromLinks = extractSteamIdFromLinks(`${fields.accountLink} ${fields.accountLinks}`);
    if (fromLinks) fields.accountId = fromLinks.steamId64;
  }

  const idInfo = normalizeSteamId(fields.accountId);
  if (idInfo) fields.accountId = idInfo.steamId64;

  if (fields.sharedSecret && !isValidSharedSecret(fields.sharedSecret)) {
    warnings.push('Shared Secret имеет неверный формат (ожидается base64)');
  }

  if (nextMfa) {
    if (fields.sharedSecret && isValidSharedSecret(fields.sharedSecret)) nextMfa.sharedSecret = fields.sharedSecret;
    if (!fields.sharedSecret && nextMfa.sharedSecret && isValidSharedSecret(nextMfa.sharedSecret)) {
      fields.sharedSecret = nextMfa.sharedSecret;
    }
    if (!nextMfa.sharedSecret) nextMfa = null;
  } else if (fields.sharedSecret && isValidSharedSecret(fields.sharedSecret)) {
    nextMfa = { sharedSecret: fields.sharedSecret };
  }

  if (nextMfa) {
    nextMfa = { ...nextMfa };
    if (!nextMfa.accountName) nextMfa.accountName = fields.login || '';
    if (!nextMfa.steamId && idInfo) nextMfa.steamId = idInfo.steamId64;
    if (!nextMfa.sharedSecret) nextMfa.sharedSecret = fields.sharedSecret;
  }

  const country = cleanExtras.country || '';
  const result = { ...emptyFields(), ...fields };
  for (const key of FIELD_KEYS) result[key] = cleanValue(fields[key]);
  result.steamId64 = idInfo ? idInfo.steamId64 : '';
  result.mfa = nextMfa;
  result.note = '';
  if (country) result.country = country;
  if (Object.keys(cleanExtras).length) result.extra = cleanExtras;
  result._warnings = warnings;
  result._format = format;
  return result;
}

function normalizeMfaFromObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const pick = (key) => cleanValue(obj[key]);
  const mfa = {
    sharedSecret: pick('shared_secret') || pick('sharedSecret'),
    identitySecret: pick('identity_secret') || pick('identitySecret'),
    deviceId: pick('device_id') || pick('deviceId'),
    steamId: pick('steamid') || pick('steamId') || pick('SteamID'),
    revokeCode: pick('revocation_code') || pick('revoke_code') || pick('revokeCode') || pick('revocationCode'),
    uri: pick('uri'),
    fileName: '',
    accountName: pick('account_name') || pick('accountName'),
    fullyEnrolled: obj.fully_enrolled !== undefined ? Boolean(obj.fully_enrolled) : undefined,
    tokenGid: pick('token_gid') || pick('tokenGid'),
  };
  if (!mfa.sharedSecret && !mfa.identitySecret && !mfa.deviceId && !mfa.uri) return null;
  return mfa;
}

function validateFields(fields) {
  const warnings = [];
  const login = cleanValue(fields.login);
  if (!login) {
    const error = new Error('Не указан логин Steam');
    error.code = 'LOGIN_REQUIRED';
    throw error;
  }
  if (/\s/.test(login)) warnings.push('Логин содержит пробелы — проверьте строку');
  return warnings;
}

/* ------------------------------------------------------------------ */
/*  Основной формат (19 полей)                                         */
/* ------------------------------------------------------------------ */

function parseCanonicalFields(rawFields) {
  const fields = emptyFields();
  const warnings = [];
  if (rawFields.length > FIELD_KEYS.length) {
    warnings.push(`Лишние поля (${rawFields.length - FIELD_KEYS.length}) проигнорированы — проверьте разделители и кавычки`);
  }
  FIELD_KEYS.forEach((key, index) => {
    fields[key] = cleanValue(rawFields[index] ?? '');
  });
  return { fields, warnings };
}

/**
 * Расширенный 18-полевой формат магазинов/выгрузок (LZT и похожие):
 *  [0] login, [1] password, [2..7] email-слоты, [8] ссылка на профиль,
 *  [9] доп. ссылки, [10] item_id/SteamID, [11] страна, [12] email, [13] пароль почты,
 *  [14] shared_secret, [15] maFile (JSON или путь), [16] identity_secret, [17] 2FA.
 */
function parseExtendedFields(rawFields) {
  const f = rawFields.map((value) => cleanValue(value));
  const fields = emptyFields();
  const extras = {};
  const warnings = [];
  let mfa = null;

  fields.login = f[0] || '';
  fields.password = f[1] || '';

  const lateEmail = isEmailLike(f[12]);
  const earlyEmail = isEmailLike(f[2]);
  if (lateEmail) {
    fields.email = f[12];
    fields.emailPassword = f[13] || '';
  } else if (earlyEmail) {
    fields.email = f[2];
    fields.emailPassword = f[3] || '';
  } else {
    fields.email = f[12] || f[2] || '';
    fields.emailPassword = f[13] || f[3] || '';
  }
  fields.oldEmailPassword = f[4] || '';
  fields.securityAnswer = f[5] || '';
  fields.recoveryEmail = f[6] || '';
  fields.recoveryEmailPassword = f[7] || '';

  if (isUrlLike(f[8])) fields.accountLink = f[8];
  else if (f[8]) extras.field_9 = f[8];
  fields.accountLinks = f[9] || '';

  const links = urlsFromText([f[8], f[9]].join(' '));
  const market = links.find((url) => /lzt\.market|market\.csgo|tm\.market|market/i.test(url));
  if (market) fields.marketLink = market;

  if (f[10]) {
    const idInfo = normalizeSteamId(f[10]);
    if (idInfo) fields.accountId = idInfo.steamId64;
    else if (/^\d{1,12}$/.test(f[10])) fields.itemId = f[10];
    else extras.field_11 = f[10];
  }

  if (f[11]) {
    if (!isEmailLike(f[11]) && !isUrlLike(f[11])) extras.country = f[11];
    else if (isEmailLike(f[11]) && !fields.email) fields.email = f[11];
  }

  if (f[14] && isValidSharedSecret(f[14])) fields.sharedSecret = f[14];
  else if (f[14]) extras.field_15 = f[14];

  if (f[15]) {
    fields.mfaFile = f[15];
    if (isJsonObjectString(f[15])) {
      try {
        const sda = parseMaFileObject(JSON.parse(f[15]));
        mfa = mergeMfa(mfa, sda.mfa);
        extras.inlineMaFile = '1';
        if (!fields.login) fields.login = sda.login;
        if (!fields.accountUsername && sda.personaName) fields.accountUsername = sda.personaName;
        if (sda.steamId64 && !normalizeSteamId(fields.accountId)) fields.accountId = sda.steamId64;
        if (!fields.sharedSecret) fields.sharedSecret = sda.sharedSecret;
      } catch (err) {
        extras.malformedMaFile = '1';
        warnings.push(`Встроенный maFile не удалось разобрать: ${err.message}`);
      }
    }
  }

  if (f[16]) {
    if (isValidSharedSecret(f[16]) && !isUrlLike(f[16])) {
      mfa = mergeMfa(mfa, { identitySecret: f[16] });
    } else {
      extras.field_17 = f[16];
    }
  }

  fields.twoFa = f[17] || '';
  for (let i = 18; i < f.length; i += 1) {
    if (f[i]) extras[`field_${i + 1}`] = f[i];
  }

  return { fields, mfa, extras, warnings, format: 'extended' };
}

/**
 * Определяет, является ли строка расширенным форматом (18 полей / встроенный maFile).
 */
function looksLikeExtendedLayout(rawFields) {
  const f = rawFields.map((value) => cleanValue(value));
  if (isJsonObjectString(f[15])) return true;
  const profileLink = isUrlLike(f[8]) && /steamcommunity\.com|steamcommunity\.com\/profiles/i.test(f[8]);
  const country = Boolean(f[11]) && !isEmailLike(f[11]) && !isUrlLike(f[11]);
  const lateEmail = isEmailLike(f[12]);
  const manyLinks = Boolean(f[9]) && urlsFromText(f[9]).length >= 2;
  if (profileLink && (lateEmail || country) && !isJsonObjectString(f[17]) && rawFields.length <= 22) return true;
  if (rawFields.length === 18 && profileLink && manyLinks) return true;
  return false;
}

function isJsonDocumentText(text) {
  return text.startsWith('[') || text.startsWith('{');
}

/**
 * Парсит одну строку аккаунта.
 * options.delimiter: 'auto' (по умолчанию), ':', ';', '|', '_', '\t'
 * options.dialect: 'auto' | 'canonical' | 'extended'
 */
function parseAccountLine(line, options = {}) {
  const source = String(line ?? '').replace(/^\uFEFF/, '').trim();
  if (!source) {
    const error = new Error('Пустая строка');
    error.code = 'EMPTY';
    throw error;
  }

  if (source.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      const error = new Error('Некорректный JSON в строке');
      error.code = 'BAD_JSON';
      throw error;
    }
    if (Array.isArray(parsed) || (parsed && Array.isArray(parsed.accounts))) {
      const error = new Error('Массив аккаунтов должен быть передан отдельным JSON-файлом');
      error.code = 'ARRAY_LINE';
      throw error;
    }
    return accountFromObject(parsed);
  }

  const requestedDelimiter = options.delimiter && options.delimiter !== 'auto' ? options.delimiter : null;
  const delimiter = requestedDelimiter || detectDelimiter(source);
  const rawFields = splitLineFields(source, delimiter);

  if (rawFields.length < 2) {
    const error = new Error('Строка не похожа на формат аккаунта: нужно минимум два поля (логин и пароль) через разделитель');
    error.code = 'UNRECOGNIZED';
    throw error;
  }

  const dialect = options.dialect || 'auto';
  const cleanedFields = rawFields.map((value) => cleanValue(value));
  let extended = dialect === 'extended';
  if (dialect === 'auto') {
    const jsonMaFileAt15 = isJsonObjectString(cleanedFields[15]);
    const profileAt8 = /steamcommunity\.com\/profiles\/\d{17}/i.test(cleanedFields[8] || '');
    if (jsonMaFileAt15 && (profileAt8 || cleanedFields.length !== FIELD_KEYS.length)) {
      // Встроенный maFile в 16-м поле (индекс 15) — признак расширенного формата.
      extended = true;
    } else if (cleanedFields.length === 18 && looksLikeExtendedLayout(rawFields)) {
      extended = true;
    }
  }
  let parsed;
  if (extended) {
    parsed = parseExtendedFields(rawFields);
  } else {
    const canonical = parseCanonicalFields(rawFields);
    parsed = { ...canonical, mfa: null, extras: {}, format: 'standard' };
  }

  const fieldWarnings = validateFields(parsed.fields);
  const warnings = [...parsed.warnings, ...fieldWarnings];
  const result = finalizeParsed(parsed.fields, {
    mfa: parsed.mfa,
    extras: parsed.extras || {},
    warnings,
    format: parsed.format,
  });
  result._delimiter = delimiter;
  return result;
}

function accountFromObject(raw) {
  const normalized = normalizeAccountObject(raw);

  // Объект в стиле maFile (shared_secret + account_name/steamid/identity_secret).
  if (raw && typeof raw === 'object' && (raw.shared_secret || raw.sharedSecret)
    && (raw.account_name || raw.accountName || raw.steamid || raw.SteamID || raw.identity_secret || raw.identitySecret)) {
    const sda = parseMaFileObject(raw);
    if (!normalized.login) normalized.login = sda.login;
    if (!normalized.accountId) normalized.accountId = sda.steamId64;
    if (!normalized.accountUsername) normalized.accountUsername = sda.personaName;
    if (!normalized.sharedSecret) normalized.sharedSecret = sda.sharedSecret;
    if (!normalized.mfaFile) normalized.mfaFile = JSON.stringify(raw);
    const warnings = validateFields(normalized);
    return finalizeParsed(normalized, { mfa: sda.mfa, extras: {}, warnings, format: 'mafile' });
  }

  // Вложенный объект mfa/maFile.
  let mfa = normalizeMfaFromObject(raw?.mfa) || normalizeMfaFromObject(raw?.maFile);
  const extras = {};
  if (typeof raw?.country === 'string' && cleanValue(raw.country)) extras.country = raw.country;
  if (raw?.extra && typeof raw.extra === 'object' && !Array.isArray(raw.extra)) {
    for (const [key, value] of Object.entries(raw.extra)) {
      const cleaned = cleanValue(value);
      if (cleaned && extras[key] === undefined) extras[key] = cleaned;
    }
  }
  let inlineExtra = null;
  if (isJsonObjectString(normalized.mfaFile)) inlineExtra = normalized.mfaFile;
  const warnings = validateFields(normalized);
  const finalized = finalizeParsed(normalized, { mfa, extras, warnings, format: 'json' });
  if (inlineExtra) finalized.mfaFile = inlineExtra;
  return finalized;
}

function parseJsonDocument(parsed, baseLabel = 'JSON') {
  const accounts = [];
  const errors = [];
  const pushObject = (obj, index) => {
    try {
      accounts.push(accountFromObject(obj));
    } catch (err) {
      errors.push({ line: index + 1, message: err.message || `Ошибка в элементе ${baseLabel}`, code: err.code || 'BAD_ACCOUNT' });
    }
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item, index) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) pushObject(item, index);
      else errors.push({ line: index + 1, message: 'Элемент массива не является объектом', code: 'BAD_ITEM' });
    });
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.accounts)) {
      parsed.accounts.forEach((item, index) => {
        if (item && typeof item === 'object') pushObject(item, index);
        else errors.push({ line: index + 1, message: 'Элемент accounts не является объектом', code: 'BAD_ITEM' });
      });
    } else if (Array.isArray(parsed.maFiles)) {
      errors.push({ line: 1, message: 'Это manifest.json от SDA — выберите папку maFiles целиком', code: 'SDA_MANIFEST' });
    } else {
      pushObject(parsed, 0);
    }
  } else {
    errors.push({ line: 1, message: 'JSON не содержит объекта или массива аккаунтов', code: 'BAD_JSON' });
  }
  return { accounts, errors };
}

/**
 * Парсит многострочный текст: строки формата (с автоопределением разделителя),
 * JSON-массив, JSONL или одиночный JSON-объект.
 */
function parseAccountText(text, options = {}) {
  const normalized = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const trimmedAll = normalized.trim();
  if (!trimmedAll) return { accounts: [], errors: [], lines: 0 };

  // Целиком JSON (массив / объект с accounts / одиночный объект).
  if (isJsonDocumentText(trimmedAll)) {
    // Если весь текст разбирается как JSON — это один документ; иначе обработаем как JSONL ниже.
    try {
      const parsed = JSON.parse(trimmedAll);
      return { ...parseJsonDocument(parsed), lines: 1 };
    } catch {
      // возможно, JSONL или несколько JSON-строк подряд
    }
  }

  const accounts = [];
  const errors = [];
  const lines = normalized.split('\n');
  let processed = 0;

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    processed += 1;
    try {
      const parsed = parseAccountLine(line, options);
      accounts.push(parsed);
    } catch (err) {
      errors.push({ line: index + 1, message: err.message || 'Ошибка разбора строки', code: err.code || 'PARSE_ERROR' });
    }
  });

  return { accounts, errors, lines: processed };
}

function needsQuoting(value) {
  if (value === '') return false;
  if (value !== value.trim()) return true;
  if (/["'\n\r\t]/.test(value)) return true;
  if (isJsonObjectString(value) || (value.startsWith('[') && value.endsWith(']'))) return true;
  try {
    return splitLineFields(value, ':').length > 1;
  } catch {
    return true;
  }
}

function quoteValue(value) {
  return '"' + value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '')
    .replace(/\t/g, ' ') + '"';
}

function formatFieldValue(value) {
  const str = value === null || value === undefined ? '' : String(value);
  return needsQuoting(str) ? quoteValue(str) : str;
}

/**
 * Сериализует аккаунт обратно в 19-полевой формат (разделитель ':').
 */
function formatAccountLine(account) {
  return FIELD_KEYS.map((key) => formatFieldValue(account?.[key] ?? '')).join(':');
}

function formatAccounts(accounts) {
  return accounts.map(formatAccountLine).join('\n') + (accounts.length ? '\n' : '');
}

function tokenize(line, options = {}) {
  const source = String(line ?? '').trim();
  const delimiter = options.delimiter && options.delimiter !== 'auto' ? options.delimiter : detectDelimiter(source);
  return splitLineFields(source, delimiter).map((part) => part.trim());
}

module.exports = {
  FIELD_KEYS,
  DELIMITER_CHOICES,
  emptyFields,
  normalizeAccountObject,
  parseAccountLine,
  parseAccountText,
  formatAccountLine,
  formatAccounts,
  formatFieldValue,
  tokenize,
  splitLineFields,
  detectDelimiter,
  cleanValue,
  canonicalKey,
  isEmailLike,
  isUrlLike,
  looksLikeExtendedLayout,
};
