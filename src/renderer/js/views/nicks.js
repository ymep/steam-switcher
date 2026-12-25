import { icon } from '../icons.js';
import { t, tp, getLang } from '../i18n.js';
import { api, esc, toast, cleanError, copyToClipboard } from '../utils.js';

const PAGE_LIMIT = 24;
const SEARCH_DEBOUNCE_MS = 220;
const INDEX_REFRESH_MS = 600;

const ui = {
  status: {
    folder: '',
    folderError: '',
    total: 0,
    processed: 0,
    failed: 0,
    indexed: 0,
    indexing: false,
    done: true,
    counts: {},
    vibesMeta: [],
  },
  items: [],
  filtered: 0,
  hasMore: false,
  pageLoaded: false,
  loading: false,
  loadingMore: false,
  vibes: [],
  query: '',
  sort: 'name',
  salt: 0,
  itemSalts: new Map(),
  favorites: [],
  profileDraft: null,
  profileDirty: false,
  profileSaving: false,
  reqSeq: 0,
  pageProcessedAtLoad: 0,
  pendingRefresh: false,
  latestProgress: null,
};

let ctxRef = null;
let bound = null;
let unsubProgress = null;
let searchTimer = null;
let indexRefreshTimer = null;

/* -------------------------------------------------------------------------- */
/*  Вспомогательные функции                                                   */
/* -------------------------------------------------------------------------- */

function profileStored() {
  const list = ctxRef?.state?.settings?.nickProfile;
  return Array.isArray(list) ? list.join(', ') : '';
}

function profileDraft() {
  return ui.profileDirty && ui.profileDraft !== null ? ui.profileDraft : profileStored();
}

function vibeMeta(id) {
  const list = ui.status.vibesMeta || [];
  return list.find((vibe) => vibe.id === id) || { id, label: id, labelEn: id };
}

function vibeLabel(vibe) {
  return getLang() === 'en' ? (vibe.labelEn || vibe.label || vibe.id) : (vibe.label || vibe.id);
}

function favoriteSet() {
  return new Set(ui.favorites);
}

/* -------------------------------------------------------------------------- */
/*  Отрисовка частей                                                          */
/* -------------------------------------------------------------------------- */

function renderHeadActions() {
  const host = document.getElementById('nicks-head-actions');
  if (!host) return;
  const hasFolder = Boolean(ui.status.folder);
  host.innerHTML = hasFolder
    ? `
      <button class="btn btn-sm btn-secondary" type="button" data-nicks-action="refresh">${icon('refresh', 14)} ${esc(t('Пересканировать'))}</button>
      <button class="btn btn-sm btn-primary" type="button" data-nicks-action="choose-folder">${icon('folder-open', 14)} ${esc(t('Сменить папку'))}</button>`
    : `<button class="btn btn-sm btn-primary" type="button" data-nicks-action="choose-folder">${icon('folder-open', 14)} ${esc(t('Выбрать папку'))}</button>`;
}

function renderHero() {
  const host = document.getElementById('nicks-hero');
  if (!host) return;
  const st = ui.status;
  if (!st.folder) {
    host.innerHTML = `
      <section class="card nicks-empty">
        <div class="nicks-empty-icon">${icon('tag', 26)}</div>
        <div class="nicks-empty-title">${esc(t('Ники под вайб твоей аватарки'))}</div>
        <div class="nicks-empty-text">${esc(t('Выберите папку с аватарками — приложение разберёт цвета и настроение каждой картинки и предложит ники в вашем стиле.'))}</div>
        <div class="nicks-empty-actions">
          <button class="btn btn-primary" type="button" data-nicks-action="choose-folder">${icon('folder-open', 15)} ${esc(t('Выбрать папку'))}</button>
        </div>
        <div class="nicks-empty-hint">${esc(t('Картинки не покидают компьютер: анализ и миниатюры хранятся локально.'))}</div>
      </section>`;
    return;
  }
  const total = Number(st.total) || 0;
  const processed = Number(st.processed) || 0;
  const failed = Number(st.failed) || 0;
  const counts = st.counts || {};
  const vibesCount = Object.values(counts).filter((n) => n > 0).length;
  const parts = [];
  if (total === 0 && st.done) parts.push(esc(t('Картинок не найдено')));
  else {
    parts.push(`${processed} ${esc(tp(processed, 'аватарка', 'аватарки', 'аватарок', 'avatar', 'avatars'))}`);
    if (st.indexing || processed < total) parts.push(esc(t('из {n}', { n: total })));
    if (vibesCount > 0) parts.push(`${vibesCount} ${esc(tp(vibesCount, 'вайб', 'вайба', 'вайбов', 'vibe', 'vibes'))}`);
    if (failed > 0) parts.push(esc(t('{n} не прочитано', { n: failed })));
  }
  host.innerHTML = `
    <section class="card nicks-folderbar ${st.folderError ? 'has-error' : ''}">
      <div class="nicks-folder-icon">${icon(st.folderError ? 'alert-triangle' : 'folder', 18)}</div>
      <div class="nicks-folder-info">
        <div class="nicks-folder-path" title="${esc(st.folder)}">${esc(st.folder)}</div>
        <div class="nicks-folder-stats">${st.folderError ? esc(t(st.folderError)) : parts.join(' · ')}</div>
      </div>
      <div class="nicks-folder-actions">
        <button class="btn btn-sm btn-secondary" type="button" data-nicks-action="open-folder">${icon('folder-open', 14)} ${esc(t('Открыть папку'))}</button>
      </div>
    </section>`;
}

function renderProgress() {
  const host = document.getElementById('nicks-progress');
  if (!host) return;
  const st = ui.status;
  if (!st.folder || st.folderError || st.done) {
    host.innerHTML = '';
    return;
  }
  const total = Number(st.total) || 0;
  const indexed = Math.min(total, Number(st.indexed) || (Number(st.processed) || 0) + (Number(st.failed) || 0));
  const percent = total > 0 ? Math.min(100, Math.round((indexed / total) * 1000) / 10) : 0;
  host.innerHTML = `
    <div class="card nicks-progress" data-nicks-progress data-percent="${percent.toFixed(1)}">
      <div class="nicks-progress-head">
        <span class="update-spinner" aria-hidden="true"></span>
        <span class="nicks-progress-title">${esc(t('Анализируем аватарки…'))}</span>
        <span class="nicks-progress-count"><b>${indexed}</b> / ${total}</span>
        <span class="nicks-progress-pct">${Math.round(percent)}%</span>
      </div>
      <div class="update-progress-track"><div class="update-progress-bar" style="width:${percent.toFixed(1)}%"></div></div>
    </div>`;
}

function renderToolbar() {
  const host = document.getElementById('nicks-toolbar');
  if (!host) return;
  if (!ui.status.folder || ui.status.folderError) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = `
    <section class="card nicks-toolbar">
      <div class="nicks-toolbar-row">
        <div class="search-field nicks-search">
          ${icon('search', 15)}
          <input id="nicks-search" type="text" placeholder="${esc(t('Поиск по файлу или нику…'))}" value="${esc(ui.query)}" spellcheck="false" autocomplete="off" aria-label="${esc(t('Поиск по файлу или нику…'))}">
        </div>
        <div class="nicks-toolbar-right">
          <div class="segmented" role="group" aria-label="${esc(t('Сортировка'))}">
            <button class="seg-btn ${ui.sort === 'name' ? 'active' : ''}" type="button" data-nicks-sort="name">${esc(t('По имени'))}</button>
            <button class="seg-btn ${ui.sort === 'random' ? 'active' : ''}" type="button" data-nicks-sort="random">${esc(t('Случайно'))}</button>
          </div>
          <button class="btn btn-sm btn-secondary" type="button" data-nicks-action="reroll">${icon('shuffle', 14)} ${esc(t('Перемешать ники'))}</button>
        </div>
      </div>
      <div class="nicks-chips" id="nicks-chips"></div>
    </section>`;
  renderChips();
}

function renderChips() {
  const host = document.getElementById('nicks-chips');
  if (!host) return;
  const counts = ui.status.counts || {};
  const meta = ui.status.vibesMeta || [];
  const selected = new Set(ui.vibes);
  const vibes = meta
    .filter((vibe) => (counts[vibe.id] || 0) > 0 || selected.has(vibe.id))
    .sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0));
  const processed = Number(ui.status.processed) || 0;
  const chips = [
    `<button class="nicks-chip ${selected.size === 0 ? 'active' : ''}" type="button" data-nicks-vibe="">${esc(t('Все'))}<span class="nicks-chip-count">${processed}</span></button>`,
    ...vibes.map((vibe) => `
      <button class="nicks-chip ${selected.has(vibe.id) ? 'active' : ''}" type="button" data-nicks-vibe="${esc(vibe.id)}">
        ${esc(vibeLabel(vibe))}<span class="nicks-chip-count">${counts[vibe.id] || 0}</span>
      </button>`),
  ];
  host.innerHTML = chips.join('');
}

function renderStyle() {
  const host = document.getElementById('nicks-style');
  if (!host) return;
  if (!ui.status.folder || ui.status.folderError) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = `
    <section class="card nicks-style">
      <div class="nicks-style-head">
        <div class="nicks-style-title">${icon('wand', 15)} ${esc(t('Твой стиль'))}</div>
        <div class="nicks-style-desc">${esc(t('Примеры своих ников через запятую — генератор подстроится под лексику, цифры, длину и оформление'))}</div>
      </div>
      <textarea id="nicks-profile" class="field-input nicks-profile-input" rows="2" spellcheck="false" placeholder="${esc(t('Например: 2ch, jane air, gl0wrm, милый кот'))}">${esc(profileDraft())}</textarea>
      <div class="nicks-style-foot">
        <span class="nicks-style-hint">${esc(t('До 48 ников. Пусто — вернём стандартный стиль.'))}</span>
        <button class="btn btn-sm btn-primary" type="button" data-nicks-action="save-profile" ${ui.profileDirty ? '' : 'disabled'}>${icon('check', 14)} ${esc(t('Сохранить стиль'))}</button>
      </div>
    </section>`;
}

function renderFavorites() {
  const host = document.getElementById('nicks-favorites');
  if (!host) return;
  if (!ui.status.folder || ui.status.folderError || !ui.favorites.length) {
    host.innerHTML = '';
    return;
  }
  host.innerHTML = `
    <section class="card nicks-favorites">
      <div class="nicks-favorites-head">
        <div class="nicks-section-title">${icon('star-filled', 14)} ${esc(t('Избранные ники'))}<span class="nicks-section-count">${ui.favorites.length}</span></div>
        <button class="btn btn-sm btn-ghost" type="button" data-nicks-action="clear-favorites">${esc(t('Очистить'))}</button>
      </div>
      <div class="nicks-favorites-list">
        ${ui.favorites.map((nick) => `
          <span class="nicks-fav-item">
            <button class="nicks-fav-copy" type="button" data-nicks-copy="${esc(nick)}" title="${esc(t('Скопировать ник'))}">${esc(nick)}</button>
            <button class="nicks-fav-remove" type="button" data-nicks-fav="${esc(nick)}" title="${esc(t('Убрать из избранного'))}" aria-label="${esc(t('Убрать из избранного'))}">${icon('x', 12)}</button>
          </span>`).join('')}
      </div>
    </section>`;
}

function cardHtml(item) {
  const favs = favoriteSet();
  const vibes = (item.vibes || []).slice(0, 3).map((vibe) => vibeMeta(vibe.id));
  const nicks = item.nicks || [];
  const nicksHtml = nicks.map((nick) => {
    const fav = favs.has(nick);
    const favTitle = fav ? t('Убрать из избранного') : t('В избранное');
    return `
      <li class="nick-row">
        <button class="nick-copy" type="button" data-nicks-copy="${esc(nick)}" title="${esc(t('Скопировать ник'))}">
          <span class="nick-text">${esc(nick)}</span>
          <span class="nick-copy-icon">${icon('copy', 13)}</span>
        </button>
        <button class="nick-fav ${fav ? 'active' : ''}" type="button" data-nicks-fav="${esc(nick)}" title="${esc(favTitle)}" aria-label="${esc(favTitle)}" aria-pressed="${fav ? 'true' : 'false'}">${icon(fav ? 'star-filled' : 'star', 14)}</button>
      </li>`;
  }).join('');
  return `
    <article class="nick-card" data-nick-card="${esc(item.rel)}">
      <div class="nick-card-head">
        <img class="nick-thumb" src="${esc(item.thumb)}" alt="" loading="lazy" decoding="async" draggable="false">
        <div class="nick-card-meta">
          <div class="nick-card-name" title="${esc(item.name)}">${esc(item.name)}</div>
          <div class="nick-card-vibes">
            ${vibes.map((vibe) => `<span class="vibe-chip vibe-${esc(vibe.id)}">${esc(vibeLabel(vibe))}</span>`).join('')}
          </div>
        </div>
      </div>
      <ul class="nick-list">${nicksHtml}</ul>
      <div class="nick-card-foot">
        <button class="btn btn-sm btn-ghost nick-more-btn" type="button" data-nicks-action="reroll-item" data-rel="${esc(item.rel)}">${icon('refresh', 13)} ${esc(t('Ещё варианты'))}</button>
      </div>
    </article>`;
}

function renderGrid() {
  const host = document.getElementById('nicks-grid');
  if (!host) return;
  const st = ui.status;
  if (!st.folder || st.folderError) {
    host.innerHTML = '';
    return;
  }
  if (ui.loading && !ui.items.length) {
    host.innerHTML = `<div class="nicks-state"><span class="update-spinner" aria-hidden="true"></span><span>${esc(t('Загружаем аватарки…'))}</span></div>`;
    return;
  }
  if (ui.items.length) {
    host.innerHTML = ui.items.map(cardHtml).join('');
    return;
  }
  if (!ui.pageLoaded) {
    host.innerHTML = '';
    return;
  }
  const total = Number(st.total) || 0;
  if (st.indexing && total > 0 && !st.done) {
    host.innerHTML = `<div class="nicks-state"><span class="update-spinner" aria-hidden="true"></span><span>${esc(t('Анализируем первые аватарки…'))}</span></div>`;
    return;
  }
  if (total === 0) {
    host.innerHTML = `
      <div class="card nicks-state-card">
        <div class="nicks-state-icon">${icon('folder', 22)}</div>
        <div class="nicks-state-title">${esc(t('В папке не нашлось картинок'))}</div>
        <div class="nicks-state-text">${esc(t('Поддерживаются JPG, PNG, WEBP, BMP, GIF, AVIF и JFIF. Выберите другую папку или добавьте файлы.'))}</div>
        <button class="btn btn-sm btn-secondary" type="button" data-nicks-action="choose-folder">${icon('folder-open', 14)} ${esc(t('Выбрать другую папку'))}</button>
      </div>`;
    return;
  }
  if (ui.filtered === 0) {
    const hasFilter = ui.vibes.length > 0 || ui.query.trim().length > 0;
    host.innerHTML = `
      <div class="card nicks-state-card">
        <div class="nicks-state-icon">${icon('search', 22)}</div>
        <div class="nicks-state-title">${esc(hasFilter ? t('Ничего не найдено') : t('Пока нет обработанных аватарок'))}</div>
        <div class="nicks-state-text">${esc(hasFilter ? t('Попробуйте другой вайб или запрос.') : t('Аватарки ещё анализируются — подождите немного.'))}</div>
        ${hasFilter ? `<button class="btn btn-sm btn-secondary" type="button" data-nicks-action="reset-filters">${icon('rotate-ccw', 14)} ${esc(t('Сбросить фильтры'))}</button>` : ''}
      </div>`;
    return;
  }
  host.innerHTML = '';
}

function renderMore() {
  const host = document.getElementById('nicks-more');
  if (!host) return;
  if (!ui.status.folder || ui.status.folderError) {
    host.innerHTML = '';
    return;
  }
  if (ui.loadingMore) {
    host.innerHTML = `<div class="nicks-more-row"><span class="update-spinner" aria-hidden="true"></span><span>${esc(t('Загружаем…'))}</span></div>`;
    return;
  }
  if (ui.hasMore) {
    const left = Math.max(0, ui.filtered - ui.items.length);
    host.innerHTML = `<div class="nicks-more-row"><button class="btn btn-secondary" type="button" data-nicks-action="load-more">${esc(t('Показать ещё'))}${left > 0 ? `<span class="nicks-more-count">${left}</span>` : ''}</button></div>`;
    return;
  }
  if (ui.items.length > 0) {
    host.innerHTML = `<div class="nicks-end">${esc(t('Показано {shown} из {total}', { shown: ui.items.length, total: ui.filtered }))}</div>`;
    return;
  }
  host.innerHTML = '';
}

/* -------------------------------------------------------------------------- */
/*  Загрузка данных                                                           */
/* -------------------------------------------------------------------------- */

function applyStatus(state) {
  if (!state || typeof state !== 'object') return;
  ui.status = {
    ...ui.status,
    ...state,
    counts: state.counts && typeof state.counts === 'object' ? state.counts : ui.status.counts,
    vibesMeta: Array.isArray(state.vibesMeta) && state.vibesMeta.length ? state.vibesMeta : ui.status.vibesMeta,
  };
}

function applyPage(page, reset) {
  applyStatus({
    folder: page.folder,
    folderError: page.folderError,
    total: page.total,
    processed: page.processed,
    failed: page.failed,
    indexed: page.indexed,
    indexing: page.indexing,
    done: page.done,
    counts: page.counts,
    vibesMeta: page.vibesMeta,
  });
  ui.filtered = Number(page.filtered) || 0;
  ui.hasMore = Boolean(page.hasMore);
  ui.pageLoaded = true;
  ui.pageProcessedAtLoad = Number(page.processed) || 0;
  const incoming = Array.isArray(page.items) ? page.items : [];
  if (reset) {
    ui.items = incoming;
    ui.itemSalts.clear();
  } else {
    const known = new Set(ui.items.map((item) => item.rel));
    ui.items = ui.items.concat(incoming.filter((item) => !known.has(item.rel)));
  }
}

async function loadPage({ reset = false } = {}) {
  if (!ctxRef || !api.nicks) return;
  if (!reset && (ui.loadingMore || ui.loading || !ui.hasMore)) return;
  const seq = ++ui.reqSeq;
  if (reset) { ui.loading = true; ui.loadingMore = false; } else { ui.loadingMore = true; }
  renderMore();
  if (reset) renderGrid();
  try {
    const payload = {
      offset: reset ? 0 : ui.items.length,
      limit: PAGE_LIMIT,
      vibes: ui.vibes,
      query: ui.query,
      sort: ui.sort,
      salt: ui.salt,
    };
    const page = await api.nicks.page(payload);
    if (seq !== ui.reqSeq) return;
    applyPage(page, reset);
    ui.loading = false;
    ui.loadingMore = false;
    renderHero();
    renderProgress();
    renderChips();
    renderGrid();
    renderMore();
    if (reset && ui.pendingRefresh) {
      // Пока грузилась первая страница, пришли новые события индексации: доводим выдачу до актуальной.
      ui.pendingRefresh = false;
      const latest = ui.latestProgress;
      if (latest && Boolean(latest.done) && (Number(latest.processed) || 0) !== ui.pageProcessedAtLoad) {
        const nextSeq = ++ui.reqSeq;
        setTimeout(() => {
          if (ctxRef && nextSeq === ui.reqSeq && !ui.loading && ui.status.folder && !ui.status.folderError) loadPage({ reset: true });
        }, 0);
      } else if (latest && !latest.done) {
        scheduleIndexRefresh(latest);
      }
    }
  } catch (err) {
    if (seq !== ui.reqSeq) return;
    ui.loading = false;
    ui.loadingMore = false;
    renderGrid();
    renderMore();
    toast(cleanError(err), 'error');
  }
}

async function loadStateAndPage() {
  try {
    const state = await api.nicks.state();
    applyStatus(state);
  } catch (err) {
    toast(cleanError(err), 'error');
  }
  renderHeadActions();
  renderHero();
  renderProgress();
  renderToolbar();
  renderStyle();
  renderFavorites();
  if (ui.status.folder && !ui.status.folderError) await loadPage({ reset: true });
  else {
    ui.pageLoaded = true;
    renderGrid();
    renderMore();
  }
}

function scheduleIndexRefresh(progress) {
  if (!ui.pageLoaded) return;
  if (ui.loading) { ui.pendingRefresh = true; return; }
  const done = Boolean(progress.done);
  if (done) {
    if (indexRefreshTimer) { clearTimeout(indexRefreshTimer); indexRefreshTimer = null; }
    // После завершения индексации перечитываем страницу, если обработано больше, чем при прошлой загрузке.
    if ((Number(progress.processed) || 0) !== ui.pageProcessedAtLoad) {
      if (ui.items.length <= PAGE_LIMIT) loadPage({ reset: true });
    }
    return;
  }
  if (ui.items.length > PAGE_LIMIT) return;
  if (indexRefreshTimer) return;
  // Во время индексации периодически подтягиваем новые карточки на первую страницу.
  indexRefreshTimer = setTimeout(() => {
    indexRefreshTimer = null;
    if (ctxRef && ui.items.length <= PAGE_LIMIT && !ui.loading && ui.status.folder) loadPage({ reset: true });
  }, INDEX_REFRESH_MS);
}

function onIndexProgress(progress) {
  if (!progress || typeof progress !== 'object' || !ctxRef) return;
  if (!ui.status.folder) return;
  if (progress.folder !== ui.status.folder) return;
  ui.latestProgress = progress;
  applyStatus(progress);
  renderHero();
  renderProgress();
  renderChips();
  scheduleIndexRefresh(progress);
}

/* -------------------------------------------------------------------------- */
/*  Действия                                                                  */
/* -------------------------------------------------------------------------- */

async function chooseFolder() {
  if (!api.nicks) return;
  try {
    const res = await api.nicks.chooseFolder();
    if (!res || res.cancelled) return;
    if (res.settings && ctxRef) ctxRef.state.settings = { ...ctxRef.state.settings, ...res.settings };
    if (indexRefreshTimer) { clearTimeout(indexRefreshTimer); indexRefreshTimer = null; }
    ui.vibes = [];
    ui.query = '';
    ui.sort = 'name';
    ui.salt = 0;
    ui.items = [];
    ui.filtered = 0;
    ui.hasMore = false;
    ui.pageLoaded = false;
    ui.loading = false;
    ui.loadingMore = false;
    ui.itemSalts.clear();
    ui.pendingRefresh = false;
    ui.latestProgress = null;
    ui.reqSeq += 1;
    applyStatus(res.state || {});
    renderHeadActions();
    renderHero();
    renderProgress();
    renderToolbar();
    renderStyle();
    renderFavorites();
    renderGrid();
    renderMore();
    toast(t('Папка с аватарками выбрана'), 'success');
    if (ui.status.folder && !ui.status.folderError) await loadPage({ reset: true });
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

async function refreshFolder() {
  if (!api.nicks) return;
  try {
    const state = await api.nicks.refresh();
    applyStatus(state);
    renderHero();
    renderProgress();
    renderChips();
    await loadPage({ reset: true });
    toast(t('Папка пересканирована'), 'success', 1800);
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

async function openFolder() {
  try {
    await api.nicks.openFolder();
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

function rerollAll() {
  ui.salt = (ui.salt + 1) % 1000000;
  loadPage({ reset: true });
}

function setSort(sort) {
  const next = sort === 'random' ? 'random' : 'name';
  if (ui.sort === next) return;
  ui.sort = next;
  document.querySelectorAll('[data-nicks-sort]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nicksSort === next);
  });
  loadPage({ reset: true });
}

function toggleVibe(id) {
  const vibe = String(id || '');
  if (!vibe) {
    if (!ui.vibes.length) return;
    ui.vibes = [];
  } else if (ui.vibes.includes(vibe)) {
    ui.vibes = ui.vibes.filter((item) => item !== vibe);
  } else {
    ui.vibes = [...ui.vibes, vibe];
  }
  renderChips();
  loadPage({ reset: true });
}

function resetFilters() {
  ui.vibes = [];
  ui.query = '';
  const input = document.getElementById('nicks-search');
  if (input) input.value = '';
  renderChips();
  loadPage({ reset: true });
}

async function rerollItem(rel) {
  if (!rel || !api.nicks) return;
  const item = ui.items.find((entry) => entry.rel === rel);
  if (!item) return;
  const current = ui.itemSalts.has(rel) ? ui.itemSalts.get(rel) : ui.salt;
  const nextSalt = current + 1;
  try {
    const fresh = await api.nicks.generate(rel, nextSalt);
    if (!fresh || !Array.isArray(fresh.nicks) || !fresh.nicks.length) return;
    ui.itemSalts.set(rel, nextSalt);
    item.nicks = fresh.nicks;
    renderGrid();
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

function updateSaveButton() {
  const btn = document.querySelector('#nicks-style [data-nicks-action="save-profile"]');
  if (btn) btn.disabled = !ui.profileDirty || ui.profileSaving;
}

async function saveProfile() {
  if (!ctxRef) return;
  const raw = ui.profileDraft !== null ? String(ui.profileDraft) : profileStored();
  const list = raw
    .split(/[\n,;]+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 48);
  ui.profileSaving = true;
  updateSaveButton();
  try {
    const res = await api.app.updateSettings({ nickProfile: list });
    const saved = Array.isArray(res?.settings?.nickProfile) ? res.settings.nickProfile : list;
    ctxRef.state.settings = { ...ctxRef.state.settings, nickProfile: saved };
    ui.profileDirty = false;
    ui.profileDraft = null;
    ui.profileSaving = false;
    renderStyle();
    toast(t('Стиль ников сохранён'), 'success');
    await loadPage({ reset: true });
  } catch (err) {
    ui.profileSaving = false;
    updateSaveButton();
    toast(cleanError(err), 'error');
  }
}

async function toggleFavorite(nick) {
  if (!nick || !api.nicks) return;
  try {
    const res = await api.nicks.toggleFavorite(nick);
    const list = Array.isArray(res?.favorites) ? res.favorites : [];
    ui.favorites = [...list];
    if (ctxRef) ctxRef.state.settings = { ...ctxRef.state.settings, nickFavorites: [...list] };
    renderFavorites();
    renderGrid();
    toast(res?.added ? t('Ник добавлен в избранное') : t('Ник убран из избранного'), 'success', 1800);
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

async function clearFavorites() {
  if (!api.nicks) return;
  try {
    const res = await api.nicks.clearFavorites();
    ui.favorites = [...(res?.favorites || [])];
    if (ctxRef) ctxRef.state.settings = { ...ctxRef.state.settings, nickFavorites: [] };
    renderFavorites();
    renderGrid();
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

function copyNick(nick) {
  if (!nick) return;
  copyToClipboard(nick, t('Ник скопирован: {nick}', { nick }));
}

/* -------------------------------------------------------------------------- */
/*  События                                                                   */
/* -------------------------------------------------------------------------- */

function onClick(event) {
  const actionBtn = event.target.closest('[data-nicks-action]');
  if (actionBtn) {
    const action = actionBtn.dataset.nicksAction;
    if (action === 'choose-folder') { chooseFolder(); return; }
    if (action === 'refresh') { refreshFolder(); return; }
    if (action === 'open-folder') { openFolder(); return; }
    if (action === 'reroll') { rerollAll(); return; }
    if (action === 'reroll-item') { rerollItem(actionBtn.dataset.rel); return; }
    if (action === 'load-more') { loadPage({ reset: false }); return; }
    if (action === 'save-profile') { saveProfile(); return; }
    if (action === 'clear-favorites') { clearFavorites(); return; }
    if (action === 'reset-filters') { resetFilters(); return; }
    return;
  }
  const vibeBtn = event.target.closest('[data-nicks-vibe]');
  if (vibeBtn) { toggleVibe(vibeBtn.dataset.nicksVibe); return; }
  const sortBtn = event.target.closest('[data-nicks-sort]');
  if (sortBtn) { setSort(sortBtn.dataset.nicksSort); return; }
  const favBtn = event.target.closest('[data-nicks-fav]');
  if (favBtn) { toggleFavorite(favBtn.dataset.nicksFav); return; }
  const copyBtn = event.target.closest('[data-nicks-copy]');
  if (copyBtn) { copyNick(copyBtn.dataset.nicksCopy); }
}

function onInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.id === 'nicks-search') {
    ui.query = target.value;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      loadPage({ reset: true });
    }, SEARCH_DEBOUNCE_MS);
    return;
  }
  if (target.id === 'nicks-profile') {
    ui.profileDraft = target.value;
    ui.profileDirty = target.value.trim() !== profileStored().trim();
    updateSaveButton();
  }
}

function onKeyDown(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.id === 'nicks-search' && event.key === 'Enter') {
    event.preventDefault();
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
    loadPage({ reset: true });
  }
}

/* -------------------------------------------------------------------------- */
/*  Интерфейс представления                                                   */
/* -------------------------------------------------------------------------- */

function render() {
  return `
    <div class="page-head nicks-head">
      <div class="page-head-main">
        <h1 class="page-title">${esc(t('Ник-генератор'))}</h1>
        <div class="page-sub">${esc(t('Ники под вайб аватарки — в твоём стиле'))}</div>
      </div>
      <div class="page-actions" id="nicks-head-actions"></div>
    </div>
    <div class="nicks-layout" id="nicks-layout">
      <div id="nicks-hero"></div>
      <div id="nicks-progress"></div>
      <div id="nicks-toolbar"></div>
      <div id="nicks-style"></div>
      <div id="nicks-favorites"></div>
      <div id="nicks-grid" class="nicks-grid"></div>
      <div id="nicks-more"></div>
    </div>`;
}

function mount(ctx) {
  ctxRef = ctx;
  const view = document.getElementById('view');
  if (!view) return;
  const favorites = Array.isArray(ctx.state.settings?.nickFavorites) ? ctx.state.settings.nickFavorites : [];
  ui.favorites = [...favorites];
  ui.profileDirty = false;
  ui.profileDraft = null;
  ui.profileSaving = false;
  ui.loading = false;
  ui.loadingMore = false;
  ui.pageLoaded = false;
  ui.pendingRefresh = false;
  ui.latestProgress = null;
  ui.reqSeq += 1;
  ui.items = [];
  ui.filtered = 0;
  ui.hasMore = false;
  if (!ui.status.vibesMeta?.length) ui.status.vibesMeta = [];

  const clickHandler = (event) => onClick(event);
  const inputHandler = (event) => onInput(event);
  const keydownHandler = (event) => onKeyDown(event);
  view.addEventListener('click', clickHandler);
  view.addEventListener('input', inputHandler);
  view.addEventListener('keydown', keydownHandler);
  bound = { view, clickHandler, inputHandler, keydownHandler };

  if (unsubProgress) { try { unsubProgress(); } catch { /* ignore */ } unsubProgress = null; }
  unsubProgress = api.nicks?.onIndexProgress ? api.nicks.onIndexProgress(onIndexProgress) : null;

  renderHeadActions();
  renderHero();
  renderProgress();
  renderToolbar();
  renderStyle();
  renderFavorites();
  renderGrid();
  renderMore();
  loadStateAndPage();
}

function update(ctx) {
  if (!ctx) return;
  ctxRef = ctx;
  const favorites = Array.isArray(ctx.state.settings?.nickFavorites) ? ctx.state.settings.nickFavorites : [];
  const changed = JSON.stringify(favorites) !== JSON.stringify(ui.favorites);
  if (changed) {
    ui.favorites = [...favorites];
    renderFavorites();
    renderGrid();
  }
  // Язык или настройки папки могли поменяться — обновляем подписи и профиль.
  if (!ui.profileDirty) renderStyle();
  const storedFolder = String(ctx.state.settings?.nickFolder || '');
  if (storedFolder && ui.status.folder && storedFolder !== ui.status.folder) {
    // Папку сменили в другом месте (например, через настройки) — перечитываем состояние.
    api.nicks.state().then((state) => {
      applyStatus(state);
      renderHero();
      renderProgress();
      renderChips();
      return loadPage({ reset: true });
    }).catch((err) => toast(cleanError(err), 'error'));
  }
}

function destroy() {
  if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
  if (indexRefreshTimer) { clearTimeout(indexRefreshTimer); indexRefreshTimer = null; }
  if (unsubProgress) { try { unsubProgress(); } catch { /* ignore */ } unsubProgress = null; }
  ui.reqSeq += 1;
  ui.loading = false;
  ui.loadingMore = false;
  if (bound) {
    bound.view.removeEventListener('click', bound.clickHandler);
    bound.view.removeEventListener('input', bound.inputHandler);
    bound.view.removeEventListener('keydown', bound.keydownHandler);
    bound = null;
  }
}

export const nicksView = { render, mount, update, destroy };
