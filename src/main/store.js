'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { FIELD_KEYS } = require('./fields');
const { cleanValue, formatAccounts } = require('./accountFormat');
const { normalizeSteamId, isValidSharedSecret } = require('./sda');
const {
  saveVault,
  loadVault,
  createSafeStorageCodec,
  createAesFallbackCodec,
} = require('./vault');

const CUSTOMIZE_BOOL_KEYS = [
  'securityIcons', 'securityLabels',
  'vacIcon', 'vacShowLabel', 'vacShowDate', 'vacShowDays',
  'flagGloss',
  'tableStriped', 'tableStickyHeader', 'tableStickyToolbar', 'tableRowLines',
];
const CUSTOMIZE_COLOR_KEYS = [
  'accountNameColor', 'accountLoginColor',
  'securityGuardColor', 'securitySdaColor', 'securityTwofaColor', 'securityNoneColor',
  'vacColor', 'vacCleanColor',
  'countryCodeColor',
  'actionsColor',
  'sourceColor', 'tableHeaderColor',
];
const ACTIONS_STYLES = new Set(['both', 'icon', 'text']);
const FLAG_PLACEMENTS = new Set(['column', 'under-avatar', 'before-name', 'after-name', 'hidden']);
const VAC_DATE_ORDERS = new Set(['dmy', 'mdy', 'ymd']);
const VAC_DAYS_STYLES = new Set(['left', 'compact', 'full']);
const VAC_PART_PARTS = ['icon', 'label', 'date', 'days'];
const VAC_PART_TOKENS = [...VAC_PART_PARTS, 'break'];

const DEFAULT_CUSTOMIZE = Object.freeze({
  accountNameColor: '',
  accountLoginColor: '',
  securityIcons: true,
  securityLabels: true,
  securityGuardColor: '',
  securitySdaColor: '',
  securityTwofaColor: '',
  securityNoneColor: '',
  vacIcon: true,
  vacShowLabel: true,
  vacShowDate: true,
  vacShowDays: false,
  vacLiveText: '',
  vacBanText: '',
  vacPartOrder: ['icon', 'label', 'date', 'days'],
  vacDateOrder: 'dmy',
  vacDateSeparator: '.',
  vacDaysStyle: 'left',
  vacColor: '',
  vacCleanColor: '',
  countryCodeColor: '',
  flagGloss: true,
  flagPlacement: 'column',
  actionsStyle: 'both',
  actionsColor: '',
  sourceColor: '',
  tableHeaderColor: '',
  tableStriped: false,
  tableStickyHeader: true,
  tableStickyToolbar: true,
  tableRowLines: true,
});

const DEFAULT_NICK_PROFILE = Object.freeze([
  '2ch',
  'jane air',
  'gl0wrm',
  'Remembered Fragrance',
  'my mates are died in gates',
  'eliaNNNN',
]);

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'light',
  themeColor: '',
  language: 'ru',
  accentColor: '#f48120',
  steamPath: '',
  closeToTray: true,
  minimizeToTray: false,
  startWithWindows: false,
  trayRecentLimit: 5,
  autoCopyGuard: true,
  hideSecurityCard: false,
  loadSteamAvatars: true,
  showAvatars: true,
  showLogin: true,
  compactRows: false,
  vacDisplay: 'live',
  countryDisplay: 'flag-code',
  autoUpdateCheck: true,
  updateFeed: '',
  skippedUpdateVersion: '',
  nickFolder: '',
  nickProfile: [...DEFAULT_NICK_PROFILE],
  nickFavorites: [],
  columnWidths: {},
  columnOrder: ['steamId', 'email', 'security', 'vac', 'source', 'country'],
  visibleColumns: ['steamId', 'email', 'security', 'vac', 'source'],
  customize: { ...DEFAULT_CUSTOMIZE },
  accountFilters: [
    { id: 'favorite', type: 'favorite', name: '' },
    { id: 'guard', type: 'guard', name: '' },
    { id: 'steam', type: 'steam', name: '' },
  ],
});

const THEMES = new Set(['light', 'dark', 'system', 'custom']);
const LANGUAGES = new Set(['ru', 'en']);
const COLUMN_KEYS = ['steamId', 'email', 'security', 'vac', 'source', 'country'];
const FILTER_TYPES = new Set(['favorite', 'guard', 'noGuard', 'steam', 'sda', 'vacBan', 'noVacBan', 'hasPassword', 'noPassword', 'mafile', 'custom']);
const VAC_DISPLAY = new Set(['live', 'all', 'off']);
const COUNTRY_DISPLAY = new Set(['flag-code', 'code', 'flag', 'name']);
const COLUMN_WIDTH_KEYS = ['account', ...COLUMN_KEYS, 'actions'];

function nowIso(now) {
  const value = typeof now === 'function' ? now() : now;
  return new Date(value ?? Date.now()).toISOString();
}

function selectCodec(safeStorage, fallbackSeed) {
  try {
    return createSafeStorageCodec(safeStorage);
  } catch {
    return createAesFallbackCodec(fallbackSeed);
  }
}

function sanitizeAccountIds(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const result = [];
  for (const value of input) {
    const id = cleanValue(value).slice(0, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= 5000) break;
  }
  return result;
}

function cloneFilters(filters) {
  if (!Array.isArray(filters)) return null;
  const seen = new Set();
  const result = [];
  for (const raw of filters) {
    if (!raw || typeof raw !== 'object') continue;
    if (!FILTER_TYPES.has(raw.type)) continue;
    let id = cleanValue(raw.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    if (!id || seen.has(id)) id = crypto.randomUUID();
    seen.add(id);
    const entry = { id, type: raw.type, name: cleanValue(raw.name).slice(0, 48) };
    if (raw.type === 'custom') entry.accountIds = sanitizeAccountIds(raw.accountIds);
    result.push(entry);
    if (result.length >= 24) break;
  }
  return result;
}

function sanitizeVacPartOrder(input) {
  const source = Array.isArray(input) ? input : [];
  const result = [];
  for (const raw of source) {
    const token = String(raw || '');
    if (!VAC_PART_TOKENS.includes(token)) continue;
    if (token !== 'break' && result.includes(token)) continue;
    if (result.length >= 16) break;
    result.push(token);
  }
  for (const token of VAC_PART_PARTS) {
    if (!result.includes(token)) result.push(token);
  }
  return result;
}

function sanitizeColumnOrder(input, fallback = null) {
  const source = Array.isArray(input) ? input : (Array.isArray(fallback) ? fallback : []);
  const result = [];
  for (const raw of source) {
    const key = String(raw || '');
    if (COLUMN_KEYS.includes(key) && !result.includes(key)) result.push(key);
  }
  for (const key of COLUMN_KEYS) {
    if (!result.includes(key)) result.push(key);
  }
  return result;
}

function sanitizeCustomize(input, base = DEFAULT_CUSTOMIZE) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const previous = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
  const result = { ...DEFAULT_CUSTOMIZE, ...previous };
  for (const key of CUSTOMIZE_BOOL_KEYS) {
    if (typeof source[key] === 'boolean') result[key] = source[key];
  }
  for (const key of CUSTOMIZE_COLOR_KEYS) {
    if (typeof source[key] !== 'string') continue;
    const value = source[key].trim();
    if (!value) result[key] = '';
    else if (/^#[0-9a-fA-F]{6}$/.test(value)) result[key] = value.toLowerCase();
  }
  if (typeof source.actionsStyle === 'string' && ACTIONS_STYLES.has(source.actionsStyle)) {
    result.actionsStyle = source.actionsStyle;
  }
  if (typeof source.flagPlacement === 'string' && FLAG_PLACEMENTS.has(source.flagPlacement)) {
    result.flagPlacement = source.flagPlacement;
  }
  for (const key of ['vacLiveText', 'vacBanText']) {
    if (typeof source[key] === 'string') result[key] = cleanValue(source[key]).slice(0, 24);
  }
  if (typeof source.vacDateOrder === 'string' && VAC_DATE_ORDERS.has(source.vacDateOrder)) {
    result.vacDateOrder = source.vacDateOrder;
  }
  if (typeof source.vacDaysStyle === 'string' && VAC_DAYS_STYLES.has(source.vacDaysStyle)) {
    result.vacDaysStyle = source.vacDaysStyle;
  }
  if (typeof source.vacDateSeparator === 'string') {
    const raw = source.vacDateSeparator.replace(/[\u0000-\u001f]/g, '').slice(0, 3);
    result.vacDateSeparator = raw || '.';
  }
  result.vacPartOrder = sanitizeVacPartOrder(source.vacPartOrder !== undefined ? source.vacPartOrder : result.vacPartOrder);
  // Оставляем только известные ключи в стабильном порядке.
  const clean = {};
  for (const key of CUSTOMIZE_COLOR_KEYS) clean[key] = result[key] || '';
  for (const key of CUSTOMIZE_BOOL_KEYS) clean[key] = Boolean(result[key]);
  clean.actionsStyle = ACTIONS_STYLES.has(result.actionsStyle) ? result.actionsStyle : DEFAULT_CUSTOMIZE.actionsStyle;
  clean.flagPlacement = FLAG_PLACEMENTS.has(result.flagPlacement) ? result.flagPlacement : DEFAULT_CUSTOMIZE.flagPlacement;
  clean.vacLiveText = cleanValue(result.vacLiveText).slice(0, 24);
  clean.vacBanText = cleanValue(result.vacBanText).slice(0, 24);
  clean.vacPartOrder = sanitizeVacPartOrder(result.vacPartOrder);
  clean.vacDateOrder = VAC_DATE_ORDERS.has(result.vacDateOrder) ? result.vacDateOrder : DEFAULT_CUSTOMIZE.vacDateOrder;
  clean.vacDateSeparator = String(result.vacDateSeparator ?? '.').replace(/[\u0000-\u001f]/g, '').slice(0, 3) || '.';
  clean.vacDaysStyle = VAC_DAYS_STYLES.has(result.vacDaysStyle) ? result.vacDaysStyle : DEFAULT_CUSTOMIZE.vacDaysStyle;
  // Порядок как в DEFAULT_CUSTOMIZE.
  return Object.fromEntries(Object.keys(DEFAULT_CUSTOMIZE).map((key) => [key, clean[key]]));
}

function sanitizeSettings(input, base = DEFAULT_SETTINGS) {
  const source = input && typeof input === 'object' ? input : {};
  const result = { ...base };
  if (typeof source.theme === 'string' && THEMES.has(source.theme)) result.theme = source.theme;
  if (typeof source.language === 'string' && LANGUAGES.has(source.language)) result.language = source.language;
  if (typeof source.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(source.accentColor.trim())) {
    result.accentColor = source.accentColor.trim().toLowerCase();
  }
  if (typeof source.themeColor === 'string') {
    const value = source.themeColor.trim();
    if (!value) result.themeColor = '';
    else if (/^#[0-9a-fA-F]{6}$/.test(value)) result.themeColor = value.toLowerCase();
  }
  if (typeof source.steamPath === 'string') result.steamPath = source.steamPath.trim().slice(0, 1024);
  for (const key of [
    'closeToTray', 'minimizeToTray', 'startWithWindows', 'autoCopyGuard',
    'hideSecurityCard', 'loadSteamAvatars', 'showAvatars', 'showLogin', 'compactRows', 'autoUpdateCheck',
  ]) {
    if (typeof source[key] === 'boolean') result[key] = source[key];
  }
  if (typeof source.updateFeed === 'string') {
    const value = source.updateFeed.trim().slice(0, 512);
    result.updateFeed = /^https?:\/\/\S+$/i.test(value) ? value : '';
  }
  if (typeof source.skippedUpdateVersion === 'string') {
    result.skippedUpdateVersion = source.skippedUpdateVersion.trim().replace(/^v/i, '').slice(0, 32);
  }
  if (typeof source.nickFolder === 'string') result.nickFolder = source.nickFolder.trim().slice(0, 1024);
  if (source.nickProfile !== undefined) {
    const list = Array.isArray(source.nickProfile) ? source.nickProfile : [];
    const clean = [];
    for (const raw of list) {
      if (typeof raw !== 'string') continue;
      const value = raw.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 48);
      if (!value || clean.includes(value)) continue;
      clean.push(value);
      if (clean.length >= 48) break;
    }
    result.nickProfile = clean;
  } else {
    result.nickProfile = [...(base.nickProfile || DEFAULT_NICK_PROFILE)];
  }
  if (source.nickFavorites !== undefined) {
    const list = Array.isArray(source.nickFavorites) ? source.nickFavorites : [];
    const clean = [];
    for (const raw of list) {
      if (typeof raw !== 'string') continue;
      const value = raw.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 48);
      if (!value || clean.includes(value)) continue;
      clean.push(value);
      if (clean.length >= 300) break;
    }
    result.nickFavorites = clean;
  } else {
    result.nickFavorites = [...(base.nickFavorites || [])];
  }
  if (typeof source.vacDisplay === 'string' && VAC_DISPLAY.has(source.vacDisplay)) {
    result.vacDisplay = source.vacDisplay;
  }
  if (typeof source.countryDisplay === 'string' && COUNTRY_DISPLAY.has(source.countryDisplay)) {
    result.countryDisplay = source.countryDisplay;
  }
  if (source.columnWidths !== undefined) {
    const widths = source.columnWidths && typeof source.columnWidths === 'object' && !Array.isArray(source.columnWidths)
      ? source.columnWidths
      : {};
    const clean = {};
    for (const key of COLUMN_WIDTH_KEYS) {
      const num = Number(widths[key]);
      if (Number.isFinite(num) && num >= 40 && num <= 1200) clean[key] = Math.round(num);
    }
    result.columnWidths = clean;
  }
  if (source.trayRecentLimit !== undefined) {
    const num = Number(source.trayRecentLimit);
    if (Number.isFinite(num)) result.trayRecentLimit = Math.min(8, Math.max(3, Math.round(num)));
  }
  if (source.visibleColumns !== undefined) {
    const list = Array.isArray(source.visibleColumns) ? source.visibleColumns : [];
    result.visibleColumns = [...new Set(list.filter((key) => COLUMN_KEYS.includes(key)))];
  }
  if (source.columnOrder !== undefined) {
    result.columnOrder = sanitizeColumnOrder(source.columnOrder, base.columnOrder);
  } else {
    result.columnOrder = sanitizeColumnOrder(base.columnOrder, null);
  }
  if (source.accountFilters !== undefined) {
    const filters = cloneFilters(source.accountFilters);
    if (filters) result.accountFilters = filters;
  }
  if (source.customize !== undefined) {
    result.customize = sanitizeCustomize(source.customize, base.customize || DEFAULT_CUSTOMIZE);
  } else {
    result.customize = sanitizeCustomize(base.customize || DEFAULT_CUSTOMIZE, DEFAULT_CUSTOMIZE);
  }
  return result;
}

function sanitizeProfile(input, fallback = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : fallback;
  if (!source || typeof source !== 'object') return null;
  const bool = (value) => (value === true ? true : value === false ? false : null);
  const profile = {
    ok: Boolean(source.ok),
    checkedAt: cleanValue(source.checkedAt),
    personaName: cleanValue(source.personaName),
    avatarUrl: cleanValue(source.avatarUrl),
    vacBanned: bool(source.vacBanned),
    vacLive: bool(source.vacLive),
    vacUntil: cleanValue(source.vacUntil || source.vacBanEnd || source.vacLiveUntil || ''),
    vacCheckedAt: cleanValue(source.vacCheckedAt),
    vacCooldownUntil: cleanValue(source.vacCooldownUntil),
    vacCheckError: cleanValue(source.vacCheckError),
    tradeBanState: cleanValue(source.tradeBanState),
    isLimitedAccount: bool(source.isLimitedAccount),
    privacyState: cleanValue(source.privacyState),
    error: cleanValue(source.error),
  };
  return Object.values(profile).some((value) => value !== '' && value !== null && value !== false) ? profile : null;
}

function sanitizeAvatar(input, fallback = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : fallback;
  if (!source || typeof source !== 'object') return null;
  const file = cleanValue(source.file).replace(/[^a-zA-Z0-9._-]/g, '');
  if (!file) return null;
  return {
    file,
    sourceUrl: cleanValue(source.sourceUrl),
    contentType: cleanValue(source.contentType),
    fetchedAt: cleanValue(source.fetchedAt),
    hash: cleanValue(source.hash).replace(/[^a-zA-Z0-9]/g, ''),
  };
}

function sanitizeMfa(input, fallback = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : fallback;
  if (!source || typeof source !== 'object') return null;
  const mfa = {
    sharedSecret: cleanValue(source.sharedSecret),
    identitySecret: cleanValue(source.identitySecret),
    deviceId: cleanValue(source.deviceId),
    steamId: cleanValue(source.steamId),
    revokeCode: cleanValue(source.revokeCode),
    uri: cleanValue(source.uri),
    fileName: cleanValue(source.fileName),
    accountName: cleanValue(source.accountName),
    fullyEnrolled: source.fullyEnrolled !== undefined ? Boolean(source.fullyEnrolled) : undefined,
    tokenGid: cleanValue(source.tokenGid),
  };
  const hasAny = Object.entries(mfa).some(([key, value]) => key !== 'fullyEnrolled' && value);
  return hasAny ? mfa : null;
}

function sanitizeExtra(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (!/^[a-zA-Z0-9_.-]{1,40}$/.test(key)) continue;
    const cleaned = cleanValue(value);
    if (cleaned) result[key] = cleaned;
  }
  return Object.keys(result).length ? result : null;
}

/**
 * Приводит запись аккаунта к каноническому виду, не добавляя служебных полей.
 */
function normalizeAccount(input, base = null) {
  const source = input && typeof input === 'object' ? input : {};
  const previous = base || {};
  const account = {};

  for (const key of FIELD_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) account[key] = cleanValue(source[key]);
    else account[key] = cleanValue(previous[key]);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'note')) account.note = cleanValue(source.note);
  else account.note = cleanValue(previous.note);

  if (Object.prototype.hasOwnProperty.call(source, 'country')) account.country = cleanValue(source.country).slice(0, 128);
  else account.country = cleanValue(previous.country).slice(0, 128);

  // Refresh-token для автоматического входа в клиент Steam (не отдаётся в renderer).
  const rawRefreshToken = Object.prototype.hasOwnProperty.call(source, 'steamRefreshToken')
    ? source.steamRefreshToken
    : previous.steamRefreshToken;
  const refreshToken = cleanValue(rawRefreshToken);
  account.steamRefreshToken = refreshToken && refreshToken.length <= 4096
    && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(refreshToken)
    ? refreshToken
    : '';

  if (Object.prototype.hasOwnProperty.call(source, 'extra')) account.extra = sanitizeExtra(source.extra);
  else account.extra = sanitizeExtra(previous.extra);

  if (Object.prototype.hasOwnProperty.call(source, 'profile')) account.profile = sanitizeProfile(source.profile);
  else account.profile = sanitizeProfile(previous.profile);

  if (Object.prototype.hasOwnProperty.call(source, 'avatar')) account.avatar = sanitizeAvatar(source.avatar);
  else account.avatar = sanitizeAvatar(previous.avatar);

  const rawMfa = Object.prototype.hasOwnProperty.call(source, 'mfa') ? source.mfa : previous.mfa;
  let mfa = rawMfa === null ? null : sanitizeMfa(rawMfa);

  // Если shared_secret изменён вручную — синхронизируем его с mfa.
  if (Object.prototype.hasOwnProperty.call(source, 'sharedSecret')) {
    if (account.sharedSecret && isValidSharedSecret(account.sharedSecret)) {
      mfa = { ...(mfa || {}), sharedSecret: account.sharedSecret };
    } else if (!account.sharedSecret && mfa) {
      mfa = { ...mfa, sharedSecret: '' };
    }
  }
  if (!account.sharedSecret && mfa?.sharedSecret) account.sharedSecret = mfa.sharedSecret;
  if (account.sharedSecret && !mfa && isValidSharedSecret(account.sharedSecret)) {
    mfa = { sharedSecret: account.sharedSecret };
  }
  if (mfa && account.sharedSecret) mfa.sharedSecret = account.sharedSecret;

  account.mfa = mfa;

  const idInfo = normalizeSteamId(account.accountId)
    || normalizeSteamId(source.steamId64)
    || normalizeSteamId(previous.steamId64);
  if (idInfo) {
    account.steamId64 = idInfo.steamId64;
    // Если в account_id было что-то нераспознанное, но SteamID известен — приводим к SteamID64.
    if (!account.accountId) account.accountId = idInfo.steamId64;
  } else {
    account.steamId64 = '';
  }
  if (mfa && !mfa.steamId && account.steamId64) mfa.steamId = account.steamId64;
  if (mfa && !mfa.accountName && account.login) mfa.accountName = account.login;
  return account;
}

function findByLoginOrSteamId(accounts, login, steamId64, excludeId = null) {
  const lower = String(login || '').trim().toLowerCase();
  return accounts.find((acc) => {
    if (excludeId && acc.id === excludeId) return false;
    if (steamId64 && acc.steamId64 === steamId64) return true;
    return Boolean(lower) && String(acc.login || '').trim().toLowerCase() === lower;
  }) || null;
}

function createStore(options = {}) {
  const file = options.file;
  const backupRoot = options.backupRoot || (file ? path.join(path.dirname(file), 'backups') : '');
  const fallbackSeed = options.fallbackSeed || 'steam-switcher-local-vault';
  const now = options.now || (() => Date.now());
  let codec = options.codec || selectCodec(options.safeStorage, fallbackSeed);
  let state = null;
  let encryptionMode = codec.name;

  function defaultState() {
    const stamp = nowIso(now);
    return {
      version: 1,
      createdAt: stamp,
      updatedAt: stamp,
      settings: { ...DEFAULT_SETTINGS },
      accounts: [],
    };
  }

  function persist() {
    state.updatedAt = nowIso(now);
    if (file) saveVault(file, state, codec);
  }

  function load() {
    if (!file) {
      state = defaultState();
      return;
    }
    const loaded = loadVault(file, { safeStorage: options.safeStorage, fallbackSeed });
    if (!loaded) {
      state = defaultState();
      persist();
      return;
    }
    const data = loaded.data && typeof loaded.data === 'object' ? loaded.data : {};
    state = {
      version: 1,
      createdAt: data.createdAt || nowIso(now),
      updatedAt: data.updatedAt || nowIso(now),
      settings: sanitizeSettings(data.settings),
      accounts: [],
    };
    // При загрузке доверяем расшифрованному файлу, но пересобираем поля аккаунтов.
    for (const raw of Array.isArray(data.accounts) ? data.accounts : []) {
      if (!raw || typeof raw !== 'object') continue;
      const normalized = normalizeAccount(raw);
      if (!normalized.login && !normalized.steamId64) continue;
      const stamp = raw.createdAt || nowIso(now);
      state.accounts.push({
        id: raw.id || crypto.randomUUID(),
        ...normalized,
        sources: Array.isArray(raw.sources) ? [...new Set(raw.sources.map(String))] : ['manual'],
        savedSession: Boolean(raw.savedSession),
        favorite: Boolean(raw.favorite),
        lastUsedAt: raw.lastUsedAt || '',
        createdAt: stamp,
        updatedAt: raw.updatedAt || stamp,
      });
    }
  }

  function getAccount(id) {
    return state.accounts.find((acc) => acc.id === id) || null;
  }

  function addAccount(data) {
    const normalized = normalizeAccount(data);
    if (!normalized.login) {
      const error = new Error('Укажите логин Steam');
      error.code = 'LOGIN_REQUIRED';
      throw error;
    }
    const duplicate = findByLoginOrSteamId(state.accounts, normalized.login, normalized.steamId64);
    if (duplicate) {
      const error = new Error(`Аккаунт «${duplicate.login}» уже есть в списке`);
      error.code = 'DUPLICATE_ACCOUNT';
      throw error;
    }
    const stamp = nowIso(now);
    const account = {
      id: crypto.randomUUID(),
      ...normalized,
      sources: ['manual'],
      savedSession: false,
      favorite: Boolean(data?.favorite),
      lastUsedAt: '',
      createdAt: stamp,
      updatedAt: stamp,
    };
    state.accounts.push(account);
    persist();
    return account;
  }

  function updateAccount(id, patch, options = {}) {
    const existing = getAccount(id);
    if (!existing) {
      const error = new Error('Аккаунт не найден');
      error.code = 'NOT_FOUND';
      throw error;
    }
    const normalized = normalizeAccount(patch || {}, existing);
    if (!normalized.login) {
      const error = new Error('Укажите логин Steam');
      error.code = 'LOGIN_REQUIRED';
      throw error;
    }
    const duplicate = findByLoginOrSteamId(state.accounts, normalized.login, normalized.steamId64, id);
    if (duplicate) {
      const error = new Error(`Аккаунт «${duplicate.login}» уже есть в списке`);
      error.code = 'DUPLICATE_ACCOUNT';
      throw error;
    }
    const updated = {
      ...existing,
      ...normalized,
      favorite: typeof patch?.favorite === 'boolean' ? patch.favorite : existing.favorite,
      updatedAt: nowIso(now),
    };
    const index = state.accounts.findIndex((acc) => acc.id === id);
    state.accounts[index] = updated;
    if (!options.deferPersist) persist();
    return updated;
  }

  function deleteAccounts(ids) {
    const remove = new Set(Array.isArray(ids) ? ids : [ids]);
    const before = state.accounts.length;
    state.accounts = state.accounts.filter((acc) => !remove.has(acc.id));
    const removed = before - state.accounts.length;
    if (removed > 0) persist();
    return { removed, remaining: state.accounts.length };
  }

  function toggleFavorite(id) {
    const account = getAccount(id);
    if (!account) {
      const error = new Error('Аккаунт не найден');
      error.code = 'NOT_FOUND';
      throw error;
    }
    account.favorite = !account.favorite;
    account.updatedAt = nowIso(now);
    persist();
    return account;
  }

  function markUsed(id) {
    const account = getAccount(id);
    if (!account) return null;
    account.lastUsedAt = nowIso(now);
    account.updatedAt = nowIso(now);
    persist();
    return account;
  }

  /**
   * Импорт с объединением дубликатов по логину или SteamID.
   */
  function mergeImported(incomingList, optionsImport = {}) {
    const list = Array.isArray(incomingList) ? incomingList : [incomingList];
    const source = optionsImport.source || '';
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const touchedIds = new Set();

    for (const raw of list) {
      if (!raw || typeof raw !== 'object') { skipped += 1; continue; }
      const incoming = normalizeAccount(raw);
      if (!incoming.login && !incoming.steamId64) { skipped += 1; continue; }
      const incomingSources = Array.isArray(raw.sources) ? raw.sources.filter((s) => typeof s === 'string') : [];
      if (source) incomingSources.push(source);
      const isSteamRecord = incomingSources.includes('steam');

      let existing = null;
      if (incoming.steamId64) existing = state.accounts.find((acc) => acc.steamId64 === incoming.steamId64) || null;
      if (!existing && incoming.login) {
        existing = findByLoginOrSteamId(state.accounts, incoming.login, null);
      }
      // Если логин совпал, но SteamID разные — не склеиваем два разных аккаунта.
      if (existing && incoming.steamId64 && existing.steamId64 && existing.steamId64 !== incoming.steamId64) {
        existing = null;
      }

      if (existing) {
        let changed = false;
        for (const key of FIELD_KEYS) {
          if (incoming[key]) {
            if (key === 'sharedSecret' && existing[key] && !isValidSharedSecret(incoming[key]) && isValidSharedSecret(existing[key])) continue;
            if (existing[key] !== incoming[key]) { existing[key] = incoming[key]; changed = true; }
          }
        }
        if (incoming.note && existing.note !== incoming.note) { existing.note = incoming.note; changed = true; }
        if (incoming.country && existing.country !== incoming.country) { existing.country = incoming.country; changed = true; }
        if (incoming.extra) {
          const mergedExtra = { ...(existing.extra || {}) };
          let extraChanged = false;
          for (const [key, value] of Object.entries(incoming.extra)) {
            if (value && mergedExtra[key] !== value) { mergedExtra[key] = value; extraChanged = true; }
          }
          if (extraChanged) { existing.extra = mergedExtra; changed = true; }
        }
        if (incoming.steamId64 && existing.steamId64 !== incoming.steamId64) {
          // Разные ID не склеиваем, сюда попадаем только если у existing не было ID.
          existing.steamId64 = incoming.steamId64;
          changed = true;
        }
        if (incoming.mfa) {
          const mergedMfa = { ...(existing.mfa || {}), ...Object.fromEntries(Object.entries(incoming.mfa).filter(([, v]) => v !== '' && v !== undefined)) };
          if (JSON.stringify(mergedMfa) !== JSON.stringify(existing.mfa)) { existing.mfa = mergedMfa; changed = true; }
        }
        if (incoming.sharedSecret && (!existing.sharedSecret || existing.sharedSecret !== incoming.sharedSecret)) {
          existing.sharedSecret = incoming.sharedSecret;
          existing.mfa = { ...(existing.mfa || {}), sharedSecret: incoming.sharedSecret };
          changed = true;
        }
        if (incomingSources.length) {
          const nextSources = [...new Set([...(existing.sources || []), ...incomingSources])];
          if (nextSources.length !== (existing.sources || []).length) { existing.sources = nextSources; changed = true; }
        }
        if (raw.savedSession === true && !existing.savedSession) { existing.savedSession = true; changed = true; }
        if (isSteamRecord && raw.savedSession === false && existing.savedSession) { existing.savedSession = false; changed = true; }
        if (raw.lastUsedAt && raw.lastUsedAt !== existing.lastUsedAt) {
          const incomingTime = Date.parse(raw.lastUsedAt);
          const existingTime = Date.parse(existing.lastUsedAt || '');
          if (!Number.isNaN(incomingTime) && (Number.isNaN(existingTime) || incomingTime > existingTime)) {
            existing.lastUsedAt = raw.lastUsedAt;
            changed = true;
          }
        }
        if (changed) {
          existing.updatedAt = nowIso(now);
          updated += 1;
        } else {
          skipped += 1;
        }
        touchedIds.add(existing.id);
      } else {
        const stamp = nowIso(now);
        const account = {
          id: crypto.randomUUID(),
          ...incoming,
          sources: [...new Set(incomingSources.length ? incomingSources : ['manual'])],
          savedSession: raw.savedSession === true,
          favorite: false,
          lastUsedAt: raw.lastUsedAt || '',
          createdAt: stamp,
          updatedAt: stamp,
        };
        state.accounts.push(account);
        added += 1;
        touchedIds.add(account.id);
      }
    }

    if (added > 0 || updated > 0) persist();
    return { added, updated, skipped, total: state.accounts.length, touchedIds: [...touchedIds] };
  }

  function updateSettings(patch) {
    state.settings = sanitizeSettings(patch, state.settings);
    persist();
    return { ...state.settings };
  }

  function clearAccounts() {
    const removed = state.accounts.length;
    state.accounts = [];
    if (removed) persist();
    return { removed };
  }

  function exportAccounts(ids = null) {
    const set = Array.isArray(ids) ? new Set(ids) : null;
    const list = set ? state.accounts.filter((acc) => set.has(acc.id)) : state.accounts;
    return formatAccounts(list);
  }

  return {
    file,
    backupRoot,
    load,
    persist,
    get accounts() { return state.accounts; },
    get settings() { return { ...state.settings }; },
    get encryptionMode() { return encryptionMode; },
    getAccount,
    addAccount,
    updateAccount,
    deleteAccounts,
    toggleFavorite,
    markUsed,
    mergeImported,
    updateSettings,
    clearAccounts,
    exportAccounts,
  };
}

module.exports = {
  DEFAULT_SETTINGS,
  DEFAULT_CUSTOMIZE,
  DEFAULT_NICK_PROFILE,
  COLUMN_KEYS,
  FILTER_TYPES,
  createStore,
  sanitizeSettings,
  sanitizeCustomize,
  sanitizeColumnOrder,
  sanitizeVacPartOrder,
  sanitizeProfile,
  sanitizeAvatar,
  normalizeAccount,
  selectCodec,
};
