'use strict';

/**
 * Сервис «Ник-генератор»: сканирует папку с аватарками, строит миниатюры и
 * индекс (вайбы + статистика) в фоне, отдаёт страницы карточек с готовыми никами.
 *
 * Всё тяжёлое (декодирование изображений) делает Electron nativeImage, который
 * передаётся снаружи — так модуль не зависит от Electron при юнит-тестах.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const engine = require('./nickEngine');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.jfif', '.avif']);
const CACHE_VERSION = 3;
const THUMB_SIZE = 160;
const ANALYZE_SIZE = 64;
const MAX_FILES = 8000;
const MAX_DEPTH = 4;
const PAGE_MAX = 60;
const THUMBS_DIRNAME = 'thumbs';

function isImageFile(name) {
  const ext = path.extname(name).toLowerCase();
  return IMAGE_EXTS.has(ext);
}

/** Рекурсивный обход папки: детерминированный порядок, без скрытых и системных папок. */
function scanImageFolder(root) {
  const out = [];
  const rootResolved = path.resolve(root);
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' }));
    for (const entry of entries) {
      if (out.length >= MAX_FILES) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') continue;
        walk(full, depth + 1);
      } else if (entry.isFile() && isImageFile(entry.name)) {
        let stat;
        try { stat = fs.statSync(full); } catch { continue; }
        if (!stat.isFile() || stat.size <= 0) continue;
        out.push({ rel: path.relative(rootResolved, full).replace(/\\/g, '/'), file: full, size: stat.size, mtimeMs: Math.round(stat.mtimeMs) });
      }
    }
  };
  walk(rootResolved, 0);
  out.sort((a, b) => a.rel.localeCompare(b.rel, 'ru', { numeric: true, sensitivity: 'base' }));
  return out;
}

/** BGRA (nativeImage.toBitmap) → RGBA. */
function bgraToRgba(buffer) {
  const out = new Uint8ClampedArray(buffer.length);
  for (let i = 0; i + 3 < buffer.length; i += 4) {
    out[i] = buffer[i + 2];
    out[i + 1] = buffer[i + 1];
    out[i + 2] = buffer[i];
    out[i + 3] = buffer[i + 3];
  }
  return out;
}

function centerSquare(image) {
  const size = image.getSize();
  const w = Math.max(1, size.width | 0);
  const h = Math.max(1, size.height | 0);
  const side = Math.min(w, h);
  if (w === h) return { image, width: w, height: h };
  const x = Math.floor((w - side) / 2);
  const y = Math.floor((h - side) / 2);
  return { image: image.crop({ x, y, width: side, height: side }), width: side, height: side };
}

/** Обрабатывает одно изображение: миниатюра + анализ пикселей + вайбы. */
function processImage(nativeImage, file, thumbFile) {
  let image;
  try {
    image = nativeImage.createFromPath(file);
  } catch {
    return { ok: false, error: 'Не удалось открыть изображение' };
  }
  if (!image || image.isEmpty()) return { ok: false, error: 'Формат не поддерживается' };
  const original = image.getSize();
  if (!original.width || !original.height) return { ok: false, error: 'Пустое изображение' };

  let square;
  try {
    square = centerSquare(image);
  } catch {
    return { ok: false, error: 'Не удалось обработать изображение' };
  }

  let thumb = null;
  try {
    const resized = square.image.resize({ width: THUMB_SIZE, height: THUMB_SIZE, quality: 'good' });
    const jpeg = resized.toJPEG(82);
    if (jpeg && jpeg.length) thumb = jpeg;
  } catch {
    thumb = null;
  }
  if (!thumb) {
    // Некоторые форматы (например, с альфа-каналом) могут не отдаться в JPEG — пробуем PNG.
    try {
      const resized = square.image.resize({ width: THUMB_SIZE, height: THUMB_SIZE, quality: 'good' });
      const png = resized.toPNG();
      if (png && png.length) thumb = png;
    } catch {
      thumb = null;
    }
  }
  if (!thumb) return { ok: false, error: 'Не удалось построить миниатюру' };

  let stats;
  try {
    const small = square.image.resize({ width: ANALYZE_SIZE, height: ANALYZE_SIZE, quality: 'good' });
    const bitmap = small.toBitmap();
    const rgba = bgraToRgba(bitmap);
    stats = engine.analyzePixels(rgba, ANALYZE_SIZE, ANALYZE_SIZE);
  } catch {
    return { ok: false, error: 'Не удалось проанализировать изображение' };
  }
  const vibes = engine.classifyVibes(stats);
  fs.mkdirSync(path.dirname(thumbFile), { recursive: true });
  fs.writeFileSync(thumbFile, thumb);
  return {
    ok: true,
    width: original.width,
    height: original.height,
    stats,
    vibes,
  };
}

function createNickStudio(options = {}) {
  const userDataDir = options.userDataDir || '';
  const nativeImage = options.nativeImage;
  const getProfile = typeof options.getProfile === 'function' ? options.getProfile : () => engine.DEFAULT_PROFILE_NICKS;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const logger = typeof options.logger === 'function' ? options.logger : () => {};
  const rootDir = userDataDir ? path.join(userDataDir, 'nicks') : '';
  const thumbsDir = rootDir ? path.join(rootDir, THUMBS_DIRNAME) : '';
  const cacheFile = rootDir ? path.join(rootDir, 'index.json') : '';

  let folder = '';
  let folderError = '';
  let files = [];
  let items = new Map(); // rel → record
  let queue = [];
  let queuePos = 0;
  let indexing = false;
  let indexDone = false;
  let indexTimer = null;
  let generation = 0;
  let lastEmitAt = 0;
  let lastProgress = { total: 0, processed: 0, failed: 0, done: true };
  let saveTimer = null;
  const nickCache = new Map();
  let orderCache = { key: '', order: null };
  // Любое изменение индекса (кэш, обработка, ошибка) сбрасывает закэшированный порядок выдачи.
  let itemsRevision = 0;

  function thumbNameFor(item) {
    const hash = crypto.createHash('sha1').update(`${item.rel}|${item.size}|${item.mtimeMs}`).digest('hex').slice(0, 20);
    return `${hash}.jpg`;
  }

  function thumbPath(name) {
    return path.join(thumbsDir, name);
  }

  function profileList() {
    const raw = getProfile();
    return Array.isArray(raw) && raw.length ? raw : engine.DEFAULT_PROFILE_NICKS;
  }

  function profileKey() {
    return String(engine.hashString(profileList().join('\n')));
  }

  function computeCounts() {
    const counts = {};
    let processed = 0;
    let failed = 0;
    for (const item of files) {
      const record = items.get(item.rel);
      if (!record) continue;
      if (!record.ok) { failed += 1; continue; }
      processed += 1;
      for (const vibe of record.vibes || []) {
        counts[vibe.id] = (counts[vibe.id] || 0) + 1;
      }
    }
    return { total: files.length, processed, failed, counts };
  }

  function progressPayload(done) {
    const { total, processed, failed, counts } = computeCounts();
    const payload = {
      folder,
      folderError,
      total,
      processed,
      failed,
      indexed: processed + failed,
      done: Boolean(done),
      indexing: !done && indexing,
      counts,
    };
    lastProgress = { total, processed, failed, done: Boolean(done) };
    return payload;
  }

  function emitProgress(force = false) {
    const now = Date.now();
    if (!force && now - lastEmitAt < 120) return;
    lastEmitAt = now;
    try { onProgress(progressPayload(indexDone && queuePos >= queue.length)); } catch (err) { logger(err); }
  }

  function saveCacheNow() {
    if (!cacheFile || !folder) return;
    const out = {};
    for (const [rel, record] of items) {
      if (!record.ok) continue;
      // Сохраняем только записи, для которых реально существует миниатюра.
      if (!record.thumb || !fs.existsSync(thumbPath(record.thumb))) continue;
      out[rel] = {
        size: record.size,
        mtimeMs: record.mtimeMs,
        ok: true,
        width: record.width,
        height: record.height,
        stats: record.stats,
        vibes: record.vibes,
        thumb: record.thumb,
      };
    }
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      const tmp = `${cacheFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: CACHE_VERSION, folder, savedAt: new Date().toISOString(), items: out }), 'utf8');
      try { fs.rmSync(cacheFile, { force: true }); } catch { /* ignore */ }
      fs.renameSync(tmp, cacheFile);
    } catch (err) {
      logger(err);
    }
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveCacheNow();
    }, 1200);
    saveTimer.unref?.();
  }

  function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    saveCacheNow();
  }

  function loadCache() {
    if (!cacheFile || !folder) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (!parsed || parsed.version !== CACHE_VERSION || parsed.folder !== folder || !parsed.items) return;
      const fileByRel = new Map(files.map((item) => [item.rel, item]));
      for (const [rel, record] of Object.entries(parsed.items)) {
        const file = fileByRel.get(rel);
        if (!file || !record || !record.ok) continue;
        if (record.size !== file.size || record.mtimeMs !== file.mtimeMs) continue;
        if (!record.thumb || !fs.existsSync(thumbPath(record.thumb))) continue;
        if (!record.stats || !Array.isArray(record.vibes)) continue;
        items.set(rel, {
          size: file.size,
          mtimeMs: file.mtimeMs,
          ok: true,
          width: record.width || 0,
          height: record.height || 0,
          stats: record.stats,
          vibes: record.vibes,
          thumb: record.thumb,
        });
        itemsRevision += 1;
      }
    } catch {
      // Кэш повреждён или отсутствует — просто переиндексируем.
    }
  }

  function processItem(item) {
    const thumbName = thumbNameFor(item);
    const result = processImage(nativeImage, item.file, thumbPath(thumbName));
    const record = {
      size: item.size,
      mtimeMs: item.mtimeMs,
      ok: Boolean(result.ok),
      width: result.width || 0,
      height: result.height || 0,
      stats: result.stats || null,
      vibes: result.vibes || [],
      thumb: result.ok ? thumbName : '',
      error: result.error || '',
    };
    items.set(item.rel, record);
    itemsRevision += 1;
    return record;
  }

  /** Обрабатывает запись, если её ещё нет в индексе. */
  function ensureProcessed(item) {
    const existing = items.get(item.rel);
    if (existing) return existing;
    if (!nativeImage) return { ok: false, error: 'Обработка изображений недоступна' };
    return processItem(item);
  }

  function runIndexSlice(gen) {
    indexTimer = null;
    if (gen !== generation) return;
    if (queuePos >= queue.length) {
      indexing = false;
      indexDone = true;
      emitProgress(true);
      flushSave();
      return;
    }
    const startedAt = Date.now();
    while (queuePos < queue.length && Date.now() - startedAt < 12) {
      const item = queue[queuePos];
      if (!items.has(item.rel)) {
        try {
          processItem(item);
        } catch (err) {
          logger(err);
          items.set(item.rel, { size: item.size, mtimeMs: item.mtimeMs, ok: false, width: 0, height: 0, stats: null, vibes: [], thumb: '', error: String(err?.message || err) });
          itemsRevision += 1;
        }
      }
      queuePos += 1;
    }
    emitProgress(false);
    if (queuePos % 120 === 0) scheduleSave();
    if (queuePos >= queue.length) {
      indexing = false;
      indexDone = true;
      emitProgress(true);
      flushSave();
      return;
    }
    indexTimer = setTimeout(() => runIndexSlice(gen), 0);
    indexTimer.unref?.();
  }

  function startIndexing(gen) {
    queue = files.slice();
    queuePos = 0;
    // Уже обработанные записи пропускаем сразу.
    while (queuePos < queue.length && items.has(queue[queuePos].rel)) queuePos += 1;
    if (queuePos >= queue.length) {
      indexing = false;
      indexDone = true;
      emitProgress(true);
      flushSave();
      return;
    }
    indexing = true;
    indexDone = false;
    emitProgress(true);
    indexTimer = setTimeout(() => runIndexSlice(gen), 0);
    indexTimer.unref?.();
  }

  function stopIndexing() {
    if (indexTimer) { clearTimeout(indexTimer); indexTimer = null; }
    indexing = false;
  }

  /** Устанавливает папку с аватарками, загружает кэш и запускает фоновую индексацию. */
  function setFolder(nextFolder, { rescan = true } = {}) {
    const clean = String(nextFolder || '').trim();
    stopIndexing();
    generation += 1;
    const gen = generation;
    folder = clean ? path.resolve(clean) : '';
    folderError = '';
    files = [];
    items = new Map();
    queue = [];
    queuePos = 0;
    indexDone = false;
    nickCache.clear();
    itemsRevision = 0;
    orderCache = { key: '', order: null };
    if (rootDir) {
      try { fs.mkdirSync(thumbsDir, { recursive: true }); } catch { /* ignore */ }
    }
    if (!folder) {
      indexDone = true;
      emitProgress(true);
      return getState();
    }
    let stat = null;
    try { stat = fs.statSync(folder); } catch { stat = null; }
    if (!stat || !stat.isDirectory()) {
      folderError = 'Папка не найдена';
      indexDone = true;
      emitProgress(true);
      return getState();
    }
    files = scanImageFolder(folder);
    if (rescan) loadCache();
    startIndexing(gen);
    return getState();
  }

  function pumpSync(budgetMs) {
    const startedAt = Date.now();
    while (queuePos < queue.length && Date.now() - startedAt < budgetMs) {
      const item = queue[queuePos];
      if (!items.has(item.rel)) {
        try {
          processItem(item);
        } catch (err) {
          logger(err);
          items.set(item.rel, { size: item.size, mtimeMs: item.mtimeMs, ok: false, width: 0, height: 0, stats: null, vibes: [], thumb: '', error: String(err?.message || err) });
          itemsRevision += 1;
        }
      }
      queuePos += 1;
    }
    if (queuePos >= queue.length && !indexDone) {
      indexing = false;
      indexDone = true;
      emitProgress(true);
      flushSave();
      return true;
    }
    return false;
  }

  function refresh() {
    if (!folder) return getState();
    // Пересканируем список файлов; записи для неизменившихся файлов переиспользуем.
    const prevItems = items;
    stopIndexing();
    generation += 1;
    const gen = generation;
    files = scanImageFolder(folder);
    items = new Map();
    const fileByRel = new Map(files.map((item) => [item.rel, item]));
    for (const [rel, record] of prevItems) {
      const file = fileByRel.get(rel);
      if (file && record.ok && record.size === file.size && record.mtimeMs === file.mtimeMs) items.set(rel, record);
    }
    nickCache.clear();
    orderCache = { key: '', order: null };
    queue = [];
    queuePos = 0;
    indexDone = false;
    startIndexing(gen);
    return getState();
  }

  function nicksFor(rel, record, salt, profile) {
    const saltValue = (Number(salt) || 0) * 7919 + (engine.hashString(rel) % 100003);
    const key = `${rel}|${engine.hashString(profile.join('\n'))}|${saltValue}`;
    let cached = nickCache.get(key);
    if (!cached) {
      cached = engine.buildNickResult(record.stats, { salt: saltValue, profileNicks: profile });
      if (nickCache.size > 6000) nickCache.clear();
      nickCache.set(key, cached);
    }
    return cached;
  }

  function itemPayload(item, record, salt, profile) {
    const generated = nicksFor(item.rel, record, salt, profile);
    return {
      rel: item.rel,
      name: path.basename(item.rel),
      thumb: `app://nicks/${record.thumb}`,
      width: record.width,
      height: record.height,
      vibes: record.vibes.map((vibe) => ({ id: vibe.id, score: vibe.score })),
      topVibe: record.vibes[0]?.id || '',
      nicks: generated.nicks,
    };
  }

  function buildFiltered({ vibes, query, salt, profile }) {
    const selected = Array.isArray(vibes) ? vibes.filter((v) => engine.VIBE_IDS.includes(v)) : [];
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    for (const item of files) {
      const record = items.get(item.rel);
      if (!record || !record.ok) continue;
      if (selected.length) {
        const ids = (record.vibes || []).map((v) => v.id);
        if (!selected.some((id) => ids.includes(id))) continue;
      }
      if (q) {
        const inName = item.rel.toLowerCase().includes(q);
        if (!inName) {
          const nicks = nicksFor(item.rel, record, salt, profile).nicks;
          if (!nicks.some((nic) => nic.toLowerCase().includes(q))) continue;
        }
      }
      out.push(item);
    }
    return out;
  }

  function getOrder({ vibes, query, salt, sort, profile }) {
    const selected = Array.isArray(vibes) ? vibes.filter((v) => engine.VIBE_IDS.includes(v)) : [];
    const random = sort === 'random';
    const key = `${random ? 'r' : 'n'}|${random ? (Number(salt) || 0) : ''}|${selected.join(',')}|${String(query || '').trim().toLowerCase()}|${profile.join('\n')}|${itemsRevision}`;
    if (orderCache.key === key && orderCache.order) return orderCache.order;
    const filtered = buildFiltered({ vibes: selected, query, salt, profile });
    let order = filtered;
    if (random) {
      order = filtered.slice();
      const rng = engine.mulberry32(engine.hashString(`${key}|${folder}`));
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rng() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    }
    orderCache = { key, order };
    return order;
  }

  function getPage(payload = {}) {
    const offset = Math.max(0, Math.floor(Number(payload.offset) || 0));
    const limit = Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(payload.limit) || 24)));
    const salt = Math.max(0, Math.floor(Number(payload.salt) || 0));
    const sort = payload.sort === 'random' ? 'random' : 'name';
    // Первую страницу отдаём сразу после установки папки, не дожидаясь фонового таймера.
    if (!indexDone && queuePos < queue.length) pumpSync(22);
    const profile = profileList();
    const order = getOrder({ vibes: payload.vibes, query: payload.query, salt, sort, profile });
    const slice = order.slice(offset, offset + limit);
    const itemsOut = [];
    for (const item of slice) {
      const record = items.get(item.rel);
      if (!record || !record.ok || !record.stats) continue;
      itemsOut.push(itemPayload(item, record, salt, profile));
    }
    const progress = progressPayload(indexDone);
    return {
      folder,
      folderError,
      total: progress.total,
      processed: progress.processed,
      failed: progress.failed,
      indexed: progress.indexed,
      indexing: progress.indexing,
      done: progress.done,
      filtered: order.length,
      offset,
      limit,
      salt,
      sort,
      vibesMeta: engine.VIBES,
      counts: progress.counts,
      items: itemsOut,
      hasMore: offset + slice.length < order.length,
    };
  }

  function generate(rel, payload = {}) {
    const item = files.find((entry) => entry.rel === rel);
    if (!item) {
      const error = new Error('Изображение не найдено в папке');
      error.code = 'NOT_FOUND';
      throw error;
    }
    const record = ensureProcessed(item);
    if (!record.ok || !record.stats) {
      const error = new Error(record.error || 'Не удалось обработать изображение');
      error.code = 'BAD_IMAGE';
      throw error;
    }
    const profile = profileList();
    const salt = Math.max(0, Math.floor(Number(payload.salt) || 0));
    return itemPayload(item, record, salt, profile);
  }

  function getState() {
    const progress = progressPayload(indexDone && queuePos >= queue.length);
    return {
      folder,
      folderError,
      total: progress.total,
      processed: progress.processed,
      failed: progress.failed,
      indexed: progress.indexed,
      indexing: Boolean(progress.indexing),
      done: Boolean(progress.done),
      counts: progress.counts,
      vibesMeta: engine.VIBES,
    };
  }

  function destroy() {
    stopIndexing();
    flushSave();
  }

  return {
    setFolder,
    refresh,
    getPage,
    generate,
    getState,
    destroy,
    flushSave,
    get thumbsDir() { return thumbsDir; },
    get folder() { return folder; },
    get filesCount() { return files.length; },
  };
}

module.exports = {
  createNickStudio,
  scanImageFolder,
  bgraToRgba,
  IMAGE_EXTS,
  THUMBS_DIRNAME,
};
