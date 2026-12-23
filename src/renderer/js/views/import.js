import { icon } from '../icons.js';
import { t, tp, translateMainMessage } from '../i18n.js';
import {
  esc, avatarHtml, cleanError, toast,
} from '../utils.js';

const importState = {
  tab: 'steam',
  steam: null,
  file: null,
  steamLoading: false,
  scanning: false,
  importing: null,
};

let bound = null;
let ctxRef = null;
let lastPanelSignature = '';

function previewRowHtml(account) {
  const name = account.persona || account.login || account.steamId64 || '—';
  const subParts = [];
  if (account.login) subParts.push(account.login);
  if (account.steamId64) subParts.push(account.steamId64);
  if (account.email) subParts.push(account.email);
  const badges = [];
  if (account.hasPassword) badges.push(`<span class="badge badge-info">${icon('key', 11)} ${esc(t('Пароль'))}</span>`);
  if (account.hasGuard) badges.push(`<span class="badge badge-success">${icon('shield-check', 11)} Guard</span>`);
  if (account.hasIdentitySecret) badges.push('<span class="badge badge-purple">SDA</span>');
  if (account.inlineMaFile) badges.push(`<span class="badge badge-purple">${icon('file-text', 11)} maFile</span>`);
  if (account.country) badges.push(`<span class="badge badge-muted">${esc(account.country)}</span>`);
  if (account.savedSession) badges.push(`<span class="badge badge-orange">${esc(t('Сессия'))}</span>`);
  const fake = { login: account.login || account.steamId64, persona: account.persona || name };
  return `
    <div class="preview-row">
      ${avatarHtml(fake, 'sm')}
      <div class="preview-row-main">
        <div class="preview-row-name">${esc(name)}</div>
        <div class="preview-row-sub">${esc(subParts.join(' · '))}</div>
      </div>
      <div class="preview-row-badges">${badges.join('')}</div>
    </div>`;
}

function errorListHtml(errors) {
  if (!errors.length) return '';
  return `<div class="error-list">${errors.map((error) => `<div class="error-item">${icon('alert-circle', 13)}<div>${esc(translateMainMessage(error.message || ''))}</div></div>`).join('')}</div>`;
}

function previewListHtml(accounts, errors = [], limit = 12) {
  let html = '';
  if (accounts.length) {
    const slice = accounts.slice(0, limit);
    html += `<div class="preview-list">${slice.map(previewRowHtml).join('')}${accounts.length > limit ? `<div class="preview-more">+${accounts.length - limit}</div>` : ''}</div>`;
  }
  html += errorListHtml(errors);
  return html;
}

function chip(label, value, accent = false) {
  return `<span class="stat-chip ${accent ? 'accent' : ''}">${esc(t(label))}: <b>${esc(value)}</b></span>`;
}

/* -------------------------------------------------------------------------- */
/*  Вкладка «Из Steam»                                                        */
/* -------------------------------------------------------------------------- */

function steamTabHtml(ctx) {
  const steam = ctx.state.steam || {};
  const preview = importState.steam;
  const accounts = preview?.accounts || [];
  const canImport = Boolean(preview && accounts.length && importState.importing !== 'file');
  const busy = importState.steamLoading || importState.importing === 'steam';

  if (!steam.found) {
    return `
      <div class="import-pane" id="import-steam-section" role="tabpanel">
        <div class="import-path-row">
          <div class="path-box"><span>${esc(t('Steam не найден'))}</span></div>
          <button class="btn btn-sm btn-secondary" type="button" data-import-action="choose-steam">${icon('folder', 14)} ${esc(t('Выбрать папку Steam'))}</button>
        </div>
      </div>`;
  }

  const accountsInfo = steam.accountsCount
    ? `<span class="import-count">${steam.accountsCount} ${esc(tp(steam.accountsCount, 'аккаунт', 'аккаунта', 'аккаунтов', 'account', 'accounts'))}</span>`
    : '';
  const notFound = !importState.steamLoading && preview && !accounts.length
    ? `<div class="import-empty">${esc(t('Аккаунты не найдены.'))}</div>`
    : '';

  return `
    <div class="import-pane" id="import-steam-section" role="tabpanel">
      <div class="import-path-row">
        <div class="path-box" title="${esc(steam.path || '')}">${icon('folder', 15)}<span>${esc(steam.path || '')}</span></div>
        ${accountsInfo}
        <button class="icon-btn icon-btn-bordered icon-btn-sm" type="button" data-import-action="refresh-steam" title="${esc(t('Обновить'))}" aria-label="${esc(t('Обновить'))}" ${busy ? 'disabled' : ''}>${icon('refresh', 15, importState.steamLoading ? 'spin' : '')}</button>
        <button class="btn btn-sm btn-primary" type="button" data-import-action="steam-import" ${canImport && !busy ? '' : 'disabled'}>
          ${importState.importing === 'steam' ? icon('refresh', 14, 'spin') : icon('download', 14)}
          ${importState.importing === 'steam' ? esc(t('Импортируем…')) : esc(t('Загрузить из Steam'))}
        </button>
      </div>
      ${importState.steamLoading ? `<div class="import-loading">${icon('refresh', 15, 'spin')} ${esc(t('Сканируем…'))}</div>` : ''}
      ${notFound}
      ${errorListHtml(preview?.errors || [])}
    </div>`;
}

/* -------------------------------------------------------------------------- */
/*  Вкладка «Файлы»                                                           */
/* -------------------------------------------------------------------------- */

function previewChips(preview) {
  const stats = preview.stats || {};
  const chips = [chip('Аккаунтов', preview.accounts.length, true)];
  if (stats.filesScanned !== undefined && preview.kind !== 'steam') chips.push(chip('Файлов обработано', stats.filesScanned));
  if (stats.steamAccounts) chips.push(chip('Из Steam', stats.steamAccounts));
  if (stats.sdaFiles) chips.push(chip('maFile', stats.sdaFiles));
  if (stats.ssfnFiles) chips.push(chip('ssfn', stats.ssfnFiles));
  return chips.join('');
}

function filePreviewHtml() {
  const preview = importState.file;
  if (!preview) return '';
  const accounts = preview.accounts || [];
  const errors = preview.errors || [];
  const busy = importState.importing === 'file';
  const canImport = accounts.length > 0 && !busy;
  return `
    <div class="file-preview">
      <div class="file-preview-head">
        <div class="file-preview-info">
          <div class="preview-title">${esc(t('Найдено: {n}', { n: accounts.length }))}${preview.folder ? ` <span class="preview-folder" title="${esc(preview.folder)}">${esc(preview.folder)}</span>` : ''}</div>
        </div>
        <div class="preview-actions">
          <button class="btn btn-sm btn-ghost" type="button" data-import-action="close-file-preview" ${busy ? 'disabled' : ''}>${esc(t('Отмена'))}</button>
          <button class="btn btn-sm btn-primary" type="button" data-import-action="commit-file-preview" ${canImport ? '' : 'disabled'}>
            ${busy ? icon('refresh', 15, 'spin') : icon('download', 15)}
            ${busy ? esc(t('Импортируем…')) : `${esc(t('Импортировать'))} ${accounts.length}`}
          </button>
        </div>
      </div>
      <div class="stat-chips">${previewChips(preview)}</div>
      <div class="file-preview-body">
        ${accounts.length ? previewListHtml(accounts, errors, 12) : `<div class="import-empty">${esc(t('Аккаунты не найдены. Проверьте выбранную папку или файлы.'))}</div>${errorListHtml(errors)}`}
      </div>
    </div>`;
}

function filesTabHtml() {
  const disabled = importState.scanning || Boolean(importState.importing);
  return `
    <div class="import-pane" id="import-files-section" role="tabpanel">
      <div class="import-path-row import-files-actions">
        <button class="btn btn-sm btn-secondary" type="button" data-import-action="pick-folder-steamdata" ${disabled ? 'disabled' : ''}>${icon('folder', 14)} ${esc(t('Папка SteamData'))}</button>
        <button class="btn btn-sm btn-secondary" type="button" data-import-action="pick-folder-sda" ${disabled ? 'disabled' : ''}>${icon('shield-check', 14)} ${esc(t('Папка maFiles'))}</button>
        <button class="btn btn-sm btn-secondary" type="button" data-import-action="pick-files" ${disabled ? 'disabled' : ''}>${icon('file-text', 14)} ${esc(t('Выбрать файлы'))}</button>
      </div>
      <div id="file-preview-host">${filePreviewHtml()}</div>
    </div>`;
}

/* -------------------------------------------------------------------------- */
/*  Панель с вкладками                                                        */
/* -------------------------------------------------------------------------- */

function panelInnerHtml(ctx) {
  const tab = importState.tab;
  const tabBtn = (id, iconName, label) => `
    <button class="import-tab ${tab === id ? 'active' : ''}" type="button" role="tab" aria-selected="${tab === id}" data-import-tab="${id}">
      ${icon(iconName, 15)} ${esc(t(label))}
    </button>`;
  return `
    <div class="import-tabs" role="tablist" aria-label="${esc(t('Импорт'))}">
      ${tabBtn('steam', 'gamepad', 'Из Steam')}
      ${tabBtn('files', 'folder-open', 'Файлы')}
    </div>
    <div class="import-tab-body">
      ${tab === 'files' ? filesTabHtml() : steamTabHtml(ctx)}
    </div>`;
}

function panelSignature(ctx) {
  const c = ctx || ctxRef;
  try {
    return JSON.stringify([
      importState.tab, importState.steamLoading, importState.scanning, Boolean(importState.importing),
      importState.steam?.token || '', importState.steam?.accounts?.length || 0,
      Boolean(importState.file), importState.file?.token || '',
      c?.state?.steam?.found, c?.state?.steam?.path || '', c?.state?.steam?.current?.login || '',
      c?.state?.settings?.language || '',
    ]);
  } catch {
    return '';
  }
}

function refreshPanel(ctx, force = false) {
  const panel = document.getElementById('import-panel');
  if (!panel) return;
  const signature = panelSignature(ctx);
  if (!force && signature && signature === lastPanelSignature) return;
  lastPanelSignature = signature;
  panel.innerHTML = panelInnerHtml(ctx || ctxRef);
}

/* -------------------------------------------------------------------------- */
/*  Загрузка и импорт                                                         */
/* -------------------------------------------------------------------------- */

async function loadSteamPreview(ctx, { notifyError = false } = {}) {
  if (!ctx.state.steam?.found) {
    importState.steam = null;
    importState.steamLoading = false;
    refreshPanel(ctx);
    return;
  }
  importState.steamLoading = true;
  refreshPanel(ctx);
  try {
    const res = await ctx.api.accounts.previewSteam();
    const meta = res.meta || {};
    importState.steam = {
      token: res.token,
      accounts: res.accounts || [],
      errors: res.errors || [],
      warnings: res.warnings || [],
      stats: { loginUsersCount: meta.loginUsersCount, connectCacheCount: meta.connectCacheCount },
    };
  } catch (err) {
    importState.steam = null;
    if (notifyError) toast(cleanError(err), 'error');
  } finally {
    importState.steamLoading = false;
    refreshPanel(ctx);
  }
}

async function pickFolder(ctx, kind) {
  if (importState.scanning || importState.importing) return;
  importState.scanning = true;
  refreshPanel(ctx);
  try {
    const res = await ctx.api.accounts.previewFolder(kind);
    if (!res?.cancelled) {
      importState.file = {
        token: res.token,
        kind: res.kind || kind,
        folder: res.folder || '',
        accounts: res.accounts || [],
        errors: res.errors || [],
        warnings: res.warnings || [],
        stats: res.stats || {},
      };
    }
  } catch (err) {
    toast(cleanError(err), 'error');
  } finally {
    importState.scanning = false;
    refreshPanel(ctx);
  }
}

async function pickFiles(ctx) {
  if (importState.scanning || importState.importing) return;
  importState.scanning = true;
  refreshPanel(ctx);
  try {
    const res = await ctx.api.accounts.previewFiles();
    if (!res?.cancelled) {
      importState.file = {
        token: res.token,
        kind: res.kind || 'files',
        folder: res.folder || '',
        accounts: res.accounts || [],
        errors: res.errors || [],
        warnings: res.warnings || [],
        stats: res.stats || {},
      };
    }
  } catch (err) {
    toast(cleanError(err), 'error');
  } finally {
    importState.scanning = false;
    refreshPanel(ctx);
  }
}

function importSummary(result) {
  let text = `${t('Добавлено')}: ${result.added} · ${t('обновлено')}: ${result.updated}`;
  if (result.skipped) text += ` · ${t('без изменений')}: ${result.skipped}`;
  return text;
}

async function commitImport(ctx, which) {
  if (importState.importing) return;
  const preview = which === 'steam' ? importState.steam : importState.file;
  if (!preview || !preview.accounts?.length) return;
  importState.importing = which;
  refreshPanel(ctx);
  try {
    const res = await ctx.api.accounts.commitPreview(preview.token);
    toast(importSummary(res), res.added > 0 || res.updated > 0 ? 'success' : 'info', 3800);
    if (which === 'steam') importState.steam = null;
    else importState.file = null;
    importState.importing = null;
    ctx.navigate('accounts');
  } catch (err) {
    importState.importing = null;
    toast(cleanError(err), 'error', 4200);
    refreshPanel(ctx);
  }
}

/* -------------------------------------------------------------------------- */
/*  Разметка и события                                                        */
/* -------------------------------------------------------------------------- */

function render(ctx) {
  ctxRef = ctx;
  lastPanelSignature = '';
  return `
    <div class="page-head">
      <div class="page-head-main">
        <h1 class="page-title">${esc(t('Импорт'))}</h1>
      </div>
    </div>
    <section class="card import-panel" id="import-panel"></section>
  `;
}

async function onAction(ctx, action) {
  if (action === 'choose-steam') {
    await ctx.chooseSteamPath();
    if (ctx.state.steam?.found) await loadSteamPreview(ctx, { notifyError: true });
    else refreshPanel(ctx);
  } else if (action === 'refresh-steam') {
    await ctx.refreshSteam();
    await loadSteamPreview(ctx, { notifyError: true });
  } else if (action === 'steam-import') {
    await commitImport(ctx, 'steam');
  } else if (action === 'pick-folder-steamdata') {
    await pickFolder(ctx, 'steamdata');
  } else if (action === 'pick-folder-sda') {
    await pickFolder(ctx, 'sda');
  } else if (action === 'pick-files') {
    await pickFiles(ctx);
  } else if (action === 'commit-file-preview') {
    await commitImport(ctx, 'file');
  } else if (action === 'close-file-preview') {
    if (importState.importing) return;
    importState.file = null;
    refreshPanel(ctx);
  }
}

function mount(ctx) {
  ctxRef = ctx;
  const view = document.getElementById('view');
  if (!view) return;
  const onClick = (event) => {
    const tabBtn = event.target.closest('[data-import-tab]');
    if (tabBtn) {
      const tab = tabBtn.dataset.importTab;
      if (tab === importState.tab) return;
      importState.tab = tab === 'files' ? 'files' : 'steam';
      if (importState.tab === 'steam' && ctx.state.steam?.found && !importState.steam && !importState.steamLoading) {
        loadSteamPreview(ctx);
      } else {
        refreshPanel(ctx);
      }
      return;
    }
    const btn = event.target.closest('[data-import-action]');
    if (btn) onAction(ctx, btn.dataset.importAction);
  };
  view.addEventListener('click', onClick);
  bound = { view, onClick };
  if (importState.tab === 'steam' && ctx.state.steam?.found && !importState.steam && !importState.steamLoading) {
    loadSteamPreview(ctx);
  } else {
    refreshPanel(ctx, true);
  }
}

function update(ctx) {
  refreshPanel(ctx);
}

function destroy() {
  lastPanelSignature = '';
  if (!bound) return;
  bound.view.removeEventListener('click', bound.onClick);
  bound = null;
}

export const importView = { render, mount, update, destroy };
