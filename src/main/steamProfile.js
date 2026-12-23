'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PROFILE_URL = (steamId64) => `https://steamcommunity.com/profiles/${steamId64}?xml=1&l=english`;
const PROFILE_TTL_MS = 6 * 60 * 60 * 1000;
const PROFILE_ERROR_TTL_MS = 20 * 60 * 1000;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_AVATAR_HOSTS = /(^|\.)(steamstatic\.com|steamcommunity\.com|steamusercontent\.com|akamaihd\.net)$/i;

function cleanText(value) {
  return String(value ?? '').replace(/\r/g, '').trim();
}

function extractTag(xml, tagName) {
  const pattern = new RegExp(`<${tagName}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))\\s*</${tagName}>`, 'i');
  const match = String(xml || '').match(pattern);
  if (!match) return '';
  return cleanText(match[1] !== undefined ? match[1] : match[2]);
}

function parseBooleanTag(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'no'].includes(normalized)) return false;
  return null;
}

/**
 * Разбирает публичный XML профиля Steam (профиль?xml=1).
 */
function parseSteamProfileXml(xml, nowMs = Date.now()) {
  const source = String(xml || '');
  if (!/<profile[\s>]/i.test(source)) {
    const error = new Error('Steam вернул не XML профиля');
    error.code = 'BAD_PROFILE_XML';
    throw error;
  }
  const steamId64 = extractTag(source, 'steamID64');
  const avatarUrl = extractTag(source, 'avatarFull') || extractTag(source, 'avatarMedium') || extractTag(source, 'avatarIcon');
  const vacBanned = parseBooleanTag(extractTag(source, 'vacBanned'));
  const explicitVacLive = parseBooleanTag(extractTag(source, 'vacLive') || extractTag(source, 'vac_live') || extractTag(source, 'VACLive'));
  const vacUntil = extractTag(source, 'vacBanEnd') || extractTag(source, 'vacUntil') || extractTag(source, 'vacLiveUntil');

  // Публичный XML не всегда содержит VAC Live. Если явного тега нет,
  // для профилей без VAC Ban считаем, что VAC Live не обнаружен; для забаненных — статус неизвестен.
  let vacLive = explicitVacLive;
  if (vacLive === null && vacBanned === false) vacLive = false;

  return {
    steamId64,
    personaName: extractTag(source, 'steamID'),
    avatarUrl,
    vacBanned,
    vacLive,
    vacUntil,
    vacLiveExplicit: explicitVacLive,
    tradeBanState: extractTag(source, 'tradeBanState') || '',
    isLimitedAccount: parseBooleanTag(extractTag(source, 'isLimitedAccount')),
    privacyState: extractTag(source, 'privacyState') || '',
    checkedAt: new Date(nowMs).toISOString(),
  };
}

async function responseWithTimeout(fetchImpl, url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      redirect: 'follow',
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSteamProfile(steamId64, options = {}) {
  const id = String(steamId64 || '').trim();
  if (!/^\d{17}$/.test(id)) {
    const error = new Error('Некорректный SteamID64');
    error.code = 'BAD_STEAM_ID';
    throw error;
  }
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || 8000;
  const response = await responseWithTimeout(fetchImpl, PROFILE_URL(id), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SteamSwitcher/1.0',
      'Accept-Language': 'en-US,en;q=0.8',
      Accept: 'application/xml,text/xml,*/*',
    },
  }, timeoutMs);
  if (!response.ok) {
    const error = new Error(`Профиль Steam недоступен (HTTP ${response.status})`);
    error.code = 'PROFILE_HTTP';
    throw error;
  }
  const xml = await response.text();
  const profile = parseSteamProfileXml(xml, options.nowMs ?? Date.now());
  if (profile.steamId64 && profile.steamId64 !== id) {
    const error = new Error('Steam вернул профиль другого аккаунта');
    error.code = 'PROFILE_MISMATCH';
    throw error;
  }
  return profile;
}

function avatarExtension(url, contentType = '') {
  const type = String(contentType).toLowerCase();
  if (type.includes('png')) return 'png';
  if (type.includes('gif')) return 'gif';
  if (type.includes('webp')) return 'webp';
  if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';
  const match = String(url).match(/\.(jpe?g|png|gif|webp)(?:[?#]|$)/i);
  if (match) return match[1].toLowerCase().replace('jpeg', 'jpg');
  return 'jpg';
}

async function downloadAvatar(avatarUrl, options = {}) {
  let parsed;
  try {
    parsed = new URL(avatarUrl);
  } catch {
    const error = new Error('Некорректная ссылка на аватар');
    error.code = 'BAD_AVATAR_URL';
    throw error;
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_AVATAR_HOSTS.test(parsed.hostname)) {
    const error = new Error('Ссылка на аватар с недопустимого домена');
    error.code = 'BAD_AVATAR_HOST';
    throw error;
  }
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || 8000;
  const response = await responseWithTimeout(fetchImpl, parsed.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SteamSwitcher/1.0',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    },
  }, timeoutMs);
  if (!response.ok) {
    const error = new Error(`Не удалось скачать аватар (HTTP ${response.status})`);
    error.code = 'AVATAR_HTTP';
    throw error;
  }
  const contentType = response.headers?.get ? (response.headers.get('content-type') || '') : '';
  if (contentType && !/^image\//i.test(contentType)) {
    const error = new Error('Сервер вернул не изображение');
    error.code = 'AVATAR_NOT_IMAGE';
    throw error;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > MAX_AVATAR_BYTES) {
    const error = new Error('Аватар имеет недопустимый размер');
    error.code = 'AVATAR_SIZE';
    throw error;
  }
  return { buffer, extension: avatarExtension(parsed.toString(), contentType), contentType };
}

/**
 * Загружает профиль и аватар, сохраняя картинку в avatarsDir.
 * Возвращает данные для сохранения в аккаунте.
 */
async function refreshSteamProfile(steamId64, options = {}) {
  const profile = await fetchSteamProfile(steamId64, options);
  const result = { profile, avatar: null, avatarError: '' };
  const existingAvatar = options.existingAvatar;
  const existingAvatarFile = existingAvatar?.file ? path.join(options.avatarsDir || '', existingAvatar.file) : '';
  const canReuseAvatar = Boolean(
    profile.avatarUrl
    && existingAvatar?.file
    && existingAvatar.sourceUrl === profile.avatarUrl
    && (!options.avatarsDir || fs.existsSync(existingAvatarFile)),
  );
  if (profile.avatarUrl && !canReuseAvatar) {
    try {
      const image = await downloadAvatar(profile.avatarUrl, options);
      const safeId = String(steamId64).replace(/\D/g, '');
      const fileName = `steam-${safeId}.${image.extension}`;
      if (options.avatarsDir) {
        fs.mkdirSync(options.avatarsDir, { recursive: true });
        // Удаляем прежние файлы аватара с другим расширением.
        for (const ext of ['jpg', 'png', 'gif', 'webp']) {
          const old = path.join(options.avatarsDir, `steam-${safeId}.${ext}`);
          if (old === path.join(options.avatarsDir, fileName)) continue;
          if (fs.existsSync(old)) {
            try { fs.unlinkSync(old); } catch { /* ignore */ }
          }
        }
        const target = path.join(options.avatarsDir, fileName);
        const tmp = `${target}.tmp`;
        fs.writeFileSync(tmp, image.buffer);
        try { fs.renameSync(tmp, target); } catch { fs.writeFileSync(target, image.buffer); try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
      }
      result.avatar = {
        file: fileName,
        sourceUrl: profile.avatarUrl,
        contentType: image.contentType,
        fetchedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
        // Хэш содержимого: версия в app://avatar/... меняется только когда картинка реально изменилась.
        hash: crypto.createHash('sha1').update(image.buffer).digest('hex').slice(0, 16),
      };
    } catch (err) {
      result.avatarError = err.message || 'Не удалось скачать аватар';
    }
  }
  return result;
}

/**
 * Очередь фонового обновления профилей (аватар, VAC Ban, VAC Live, ник).
 */
function createProfileService({ getAccount, getAccounts, updateAccount, avatarsDir, isEnabled, onChanged, fetchImpl, now, logger }) {
  const queue = [];
  const queued = new Set();
  const forced = new Set();
  const inFlight = new Set();
  let running = false;
  let changedTimer = null;
  const fetchOptions = fetchImpl ? { fetchImpl } : {};
  const nowFn = now || (() => Date.now());

  function notifyChanged() {
    if (!onChanged) return;
    if (changedTimer) return;
    changedTimer = setTimeout(() => {
      changedTimer = null;
      try { onChanged(); } catch (err) { logger?.(err); }
    }, 120);
  }

  function isEligible(account, force = false) {
    if (!account || !account.steamId64) return false;
    if (typeof isEnabled === 'function' && !isEnabled()) return false;
    if (force) return true;
    const profile = account.profile;
    const checkedAt = Date.parse(profile?.checkedAt || 0) || 0;
    if (!profile) return true;
    if (profile.ok === false) return nowFn() - checkedAt > PROFILE_ERROR_TTL_MS;
    if (nowFn() - checkedAt > PROFILE_TTL_MS) return true;
    // Аватар могли не скачать в прошлый раз — пробуем снова, если профиль это позволяет.
    if (!account.avatar?.file && profile.avatarUrl) return nowFn() - checkedAt > 10 * 60 * 1000;
    return false;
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

  async function processOne(id) {
    const account = getAccount(id);
    if (!isEligible(account, forced.has(id)) || inFlight.has(id)) {
      forced.delete(id);
      return;
    }
    forced.delete(id);
    inFlight.add(id);
    try {
      const refreshed = await refreshSteamProfile(account.steamId64, {
        ...fetchOptions,
        avatarsDir,
        nowMs: nowFn(),
        timeoutMs: 8000,
        existingAvatar: account?.avatar || null,
      });
      const latest = getAccount(id);
      if (!latest) return;
      const patch = {};
      const prev = latest.profile || {};
      // Результаты реальной проверки VAC Live (CS2 GC + GCPD) не затираем данными из публичного XML.
      const keepVac = prev.vacCheckedAt ? {
        vacLive: prev.vacLive === true,
        vacUntil: prev.vacUntil || '',
        vacCheckedAt: prev.vacCheckedAt,
        vacCooldownUntil: prev.vacCooldownUntil || '',
        vacCheckError: prev.vacCheckError || '',
      } : {};
      const profile = {
        ok: true,
        checkedAt: refreshed.profile.checkedAt,
        personaName: refreshed.profile.personaName || '',
        avatarUrl: refreshed.profile.avatarUrl || '',
        vacBanned: refreshed.profile.vacBanned !== null ? refreshed.profile.vacBanned : (prev.vacBanned ?? null),
        vacLive: refreshed.profile.vacLive,
        vacUntil: refreshed.profile.vacUntil || '',
        ...keepVac,
        tradeBanState: refreshed.profile.tradeBanState || '',
        isLimitedAccount: refreshed.profile.isLimitedAccount,
        privacyState: refreshed.profile.privacyState || '',
        error: '',
      };
      patch.profile = profile;
      if (refreshed.avatar) patch.avatar = refreshed.avatar;
      const personaName = String(refreshed.profile.personaName || '').trim();
      if (personaName && personaName !== latest.accountUsername) patch.accountUsername = personaName;
      updateAccount(id, patch);
      notifyChanged();
    } catch (err) {
      const latest = getAccount(id);
      if (latest) {
        updateAccount(id, {
          profile: {
            ...(latest.profile || {}),
            ok: false,
            checkedAt: new Date(nowFn()).toISOString(),
            error: err.message || 'Ошибка загрузки профиля',
          },
        });
        notifyChanged();
      }
    } finally {
      inFlight.delete(id);
    }
  }

  const CONCURRENCY = 3;

  async function processQueue() {
    if (running) return;
    running = true;
    try {
      const workers = [];
      const count = Math.min(CONCURRENCY, Math.max(1, queue.length));
      for (let i = 0; i < count; i += 1) {
        workers.push((async () => {
          while (queue.length) {
            const id = queue.shift();
            queued.delete(id);
            await processOne(id);
          }
        })());
      }
      await Promise.all(workers);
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
  PROFILE_TTL_MS,
  PROFILE_ERROR_TTL_MS,
  parseSteamProfileXml,
  fetchSteamProfile,
  downloadAvatar,
  refreshSteamProfile,
  createProfileService,
  extractTag,
  avatarExtension,
};
