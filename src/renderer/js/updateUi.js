import { icon } from './icons.js';
import { t } from './i18n.js';
import { api, esc, toast, cleanError, isValidUrl, openExternal } from './utils.js';

const EMPTY_STATE = {
  currentVersion: '',
  kind: 'dev',
  targetPath: '',
  status: 'idle',
  release: null,
  progress: null,
  error: '',
  errorCode: '',
  skipped: false,
  lastCheckedAt: '',
  autoCheck: true,
  feed: '',
  canAutoInstall: false,
  downloadedAt: '',
  downloadPath: '',
  manual: false,
};

let updateState = { ...EMPTY_STATE };
let modalOpen = false;
let busy = false;
let bound = false;
let onChange = null;
let rootClickHandler = null;

/* -------------------------------------------------------------------------- */
/*  Форматирование                                                            */
/* -------------------------------------------------------------------------- */

export function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 2 : 1)} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(date).replace(' г.', '');
  } catch {
    return '';
  }
}

function formatClock(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${dd}.${mm}.${date.getFullYear()} ${hh}:${min}`;
}

export function kindLabel(kind) {
  if (kind === 'portable') return t('Portable-сборка');
  if (kind === 'nsis') return t('Установленная версия');
  if (kind === 'unpacked') return t('Распакованная сборка');
  return t('Запуск из исходников');
}

/* -------------------------------------------------------------------------- */
/*  Безопасный markdown для заметок релиза                                    */
/* -------------------------------------------------------------------------- */

function inlineMarkdown(raw) {
  let out = esc(raw);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="#" data-update-link="$2">$1</a>');
  return out;
}

export function renderNotes(markdown) {
  const text = String(markdown || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return '';
  const lines = text.split('\n');
  const html = [];
  let listOpen = false;
  let paragraph = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (!listOpen) return;
    html.push('</ul>');
    listOpen = false;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/g, '');
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      closeList();
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      closeList();
      const level = Math.min(3, heading[1].length);
      html.push(`<h${level + 2} class="update-notes-h">${inlineMarkdown(heading[2])}</h${level + 2}>`);
      continue;
    }
    if (/^([-*•]|\d+[.)])\s+/.test(trimmed)) {
      flushParagraph();
      if (!listOpen) {
        html.push('<ul class="update-notes-list">');
        listOpen = true;
      }
      html.push(`<li>${inlineMarkdown(trimmed.replace(/^([-*•]|\d+[.)])\s+/, ''))}</li>`);
      continue;
    }
    if (listOpen) closeList();
    paragraph.push(trimmed);
  }
  flushParagraph();
  closeList();
  return html.join('');
}

/* -------------------------------------------------------------------------- */
/*  Pill в заголовке                                                          */
/* -------------------------------------------------------------------------- */

function pillVisible(st) {
  return Boolean(st.release && !st.skipped && ['available', 'downloaded', 'downloading', 'installing'].includes(st.status));
}

function updatePill() {
  const pill = document.getElementById('title-update-pill');
  const text = document.getElementById('title-update-text');
  if (!pill || !text) return;
  const st = updateState;
  const show = pillVisible(st);
  pill.classList.toggle('hidden', !show);
  if (!show) {
    pill.dataset.status = '';
    return;
  }
  const version = st.release?.version || '';
  pill.dataset.status = st.status;
  if (st.status === 'downloading') {
    const percent = Math.floor(Number(st.progress?.percent) || 0);
    text.textContent = t('Загрузка обновления {percent}%', { percent });
    pill.title = t('Загрузка обновления v{version}', { version });
  } else if (st.status === 'downloaded' || st.status === 'installing') {
    text.textContent = t('Обновление v{version} готово', { version });
    pill.title = t('Обновление v{version} скачано — нажмите, чтобы установить', { version });
  } else {
    text.textContent = t('Доступно обновление v{version}', { version });
    pill.title = t('Доступно обновление v{version}', { version });
  }
}

/* -------------------------------------------------------------------------- */
/*  Модальное окно обновления                                                 */
/* -------------------------------------------------------------------------- */

function statusSummary(st) {
  switch (st.status) {
    case 'checking': return t('Проверка обновлений…');
    case 'available': return t('Доступно обновление v{version}', { version: st.release?.version || '' });
    case 'downloading': return t('Загрузка обновления…');
    case 'downloaded': return t('Обновление v{version} скачано', { version: st.release?.version || '' });
    case 'installing': return t('Установка обновления…');
    case 'none': return t('У вас последняя версия');
    case 'error': return st.release ? t('Не удалось проверить обновления') : t('Не удалось проверить обновления');
    default: return t('Проверка обновлений');
  }
}

function releaseBlockHtml(st) {
  const rel = st.release;
  if (!rel) return '';
  const notes = renderNotes(rel.notes);
  const meta = [];
  meta.push(`<span class="update-chip">${icon('tag', 12)} v${esc(rel.version)}</span>`);
  if (rel.publishedAt && formatDate(rel.publishedAt)) meta.push(`<span class="update-meta-item">${esc(formatDate(rel.publishedAt))}</span>`);
  if (rel.size) meta.push(`<span class="update-meta-item">${esc(formatBytes(rel.size))}</span>`);
  if (rel.assetName) meta.push(`<span class="update-meta-item update-asset" title="${esc(rel.assetName)}">${esc(rel.assetName)}</span>`);
  return `
    <div class="update-release">
      <div class="update-release-head">
        <div class="update-release-title">${esc(rel.name || `Steam Switcher ${rel.version}`)}</div>
        <div class="update-release-meta">${meta.join('')}</div>
      </div>
      ${notes ? `<div class="update-notes">${notes}</div>` : ''}
    </div>`;
}

function progressBlockHtml(st) {
  const progress = st.progress || {};
  const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
  const received = Number(progress.received) || 0;
  const total = Number(progress.total) || 0;
  const speed = Number(progress.bytesPerSec) || 0;
  const parts = [];
  if (total > 0) parts.push(`${formatBytes(received)} / ${formatBytes(total)}`);
  else if (received > 0) parts.push(formatBytes(received));
  if (st.status === 'downloading' && speed > 0) parts.push(`${formatBytes(speed)}/с`);
  if (st.status === 'downloaded') parts.push(t('Файл проверен'));
  return `
    <div class="update-progress" data-update-progress data-percent="${percent.toFixed(1)}">
      <div class="update-progress-head">
        <span>${st.status === 'downloaded' ? t('Загрузка завершена') : st.status === 'installing' ? t('Установка…') : t('Загрузка обновления…')}</span>
        <b>${Math.round(percent)}%</b>
      </div>
      <div class="update-progress-track"><div class="update-progress-bar ${st.status === 'downloaded' ? 'done' : ''}" style="width:${percent.toFixed(1)}%"></div></div>
      ${parts.length ? `<div class="update-progress-meta">${parts.map((part) => `<span>${esc(part)}</span>`).join('')}</div>` : ''}
    </div>`;
}

function errorBlockHtml(message) {
  if (!message) return '';
  return `<div class="update-error" role="alert">${icon('alert-triangle', 15)}<span>${esc(message)}</span></div>`;
}

function modalBodyHtml(st) {
  if (st.status === 'checking') {
    return `
      <div class="update-status-row">
        <span class="update-spinner" aria-hidden="true"></span>
        <div>
          <div class="update-status-title">${esc(t('Проверяем GitHub Releases…'))}</div>
          <div class="update-status-sub">${esc(t('Текущая версия'))} v${esc(st.currentVersion || '')}</div>
        </div>
      </div>`;
  }
  if (st.status === 'idle' && !st.release) {
    const off = String(st.feed || '').toLowerCase() === 'off';
    return `
      <div class="update-status-row">
        <span class="update-status-icon">${icon('refresh', 18)}</span>
        <div>
          <div class="update-status-title">${esc(t('Проверка обновлений'))}</div>
          <div class="update-status-sub">${esc(off ? t('Лента обновлений отключена в настройках или переменной окружения.') : t('Нажмите «Проверить обновления», чтобы узнать о новой версии.'))}</div>
        </div>
      </div>`;
  }
  if (st.status === 'none') {
    return `
      <div class="update-status-row success">
        <span class="update-status-icon">${icon('check-circle', 18)}</span>
        <div>
          <div class="update-status-title">${esc(t('У вас последняя версия — v{version}', { version: st.currentVersion || '' }))}</div>
          <div class="update-status-sub">${esc(st.lastCheckedAt ? t('Проверено: {date}', { date: formatClock(st.lastCheckedAt) }) : '')}</div>
        </div>
      </div>`;
  }
  const chunks = [];
  if (st.error && st.status === 'error') chunks.push(errorBlockHtml(st.error));
  if (st.release) {
    chunks.push(releaseBlockHtml(st));
    if (st.skipped) {
      chunks.push(`<div class="update-skipped-note">${icon('info', 14)}<span>${esc(t('Эта версия пропущена. Она не будет предлагаться, пока вы не решите обновиться.'))}</span></div>`);
    }
    if (st.status === 'downloading' || st.status === 'downloaded' || st.status === 'installing') {
      chunks.push(progressBlockHtml(st));
    } else if (st.status === 'available') {
      if (st.error) chunks.push(errorBlockHtml(st.error));
      chunks.push(`<div class="update-size-note">${esc(t('Будет скачан файл {size}', { size: formatBytes(st.release.size || 0) }))}${st.canAutoInstall ? '' : ` · ${esc(t('Автоустановка недоступна для этой сборки'))}`}</div>`);
    }
    if (st.status === 'installing') {
      chunks.push(`<div class="update-installing-note">${esc(st.kind === 'nsis' ? t('Запускаем установщик и перезапускаем приложение…') : t('Заменяем файл приложения и перезапускаем…'))}</div>`);
    }
  } else if (st.status === 'error') {
    chunks.push(`<div class="update-status-row"><span class="update-status-icon">${icon('cloud', 18)}</span><div><div class="update-status-title">${esc(t('Не удалось проверить обновления'))}</div><div class="update-status-sub">${esc(t('Текущая версия'))} v${esc(st.currentVersion || '')}</div></div></div>`);
  }
  return chunks.join('');
}

function modalFooterHtml(st) {
  const buttons = [];
  const rel = st.release;
  if (st.status === 'checking') {
    buttons.push(`<button class="btn btn-sm btn-secondary" type="button" data-update-action="close">${esc(t('Закрыть'))}</button>`);
  } else if (st.status === 'downloading') {
    buttons.push(`<button class="btn btn-sm btn-secondary" type="button" data-update-action="cancel">${esc(t('Отменить загрузку'))}</button>`);
  } else if (st.status === 'installing') {
    buttons.push(`<button class="btn btn-sm btn-secondary" type="button" disabled>${esc(t('Установка…'))}</button>`);
  } else if (rel) {
    if (st.status === 'downloaded' && st.canAutoInstall) {
      buttons.push(`<button class="btn btn-sm btn-ghost" type="button" data-update-action="open-folder">${icon('folder-open', 14)} ${esc(t('Папка загрузок'))}</button>`);
      buttons.push(`<button class="btn btn-sm btn-secondary" type="button" data-update-action="open-release">${icon('external', 13)} ${esc(t('GitHub'))}</button>`);
      buttons.push(`<button class="btn btn-sm btn-primary" type="button" data-update-action="install">${icon('refresh', 14)} ${esc(t('Перезапустить и установить'))}</button>`);
    } else if (st.status === 'downloaded') {
      buttons.push(`<button class="btn btn-sm btn-secondary" type="button" data-update-action="open-folder">${icon('folder-open', 14)} ${esc(t('Папка загрузок'))}</button>`);
      buttons.push(`<button class="btn btn-sm btn-primary" type="button" data-update-action="open-release">${icon('external', 13)} ${esc(t('Скачать вручную на GitHub'))}</button>`);
    } else {
      if (st.skipped) {
        buttons.push(`<button class="btn btn-sm btn-ghost" type="button" data-update-action="unskip">${esc(t('Всё равно обновить'))}</button>`);
      } else {
        buttons.push(`<button class="btn btn-sm btn-ghost" type="button" data-update-action="skip">${esc(t('Пропустить версию'))}</button>`);
      }
      buttons.push(`<button class="btn btn-sm btn-secondary" type="button" data-update-action="open-release">${icon('external', 13)} ${esc(t('Открыть на GitHub'))}</button>`);
      const label = st.canAutoInstall ? t('Скачать и установить') : t('Скачать');
      buttons.push(`<button class="btn btn-sm btn-primary" type="button" data-update-action="download" ${busy ? 'disabled' : ''}>${icon('download', 14)} ${esc(label)}</button>`);
    }
  } else if (st.status === 'none') {
    buttons.push(`<button class="btn btn-sm btn-secondary" type="button" data-update-action="open-release">${icon('external', 13)} ${esc(t('Открыть на GitHub'))}</button>`);
    buttons.push(`<button class="btn btn-sm btn-primary" type="button" data-update-action="check" ${busy ? 'disabled' : ''}>${icon('refresh', 14)} ${esc(t('Проверить снова'))}</button>`);
  } else {
    buttons.push(`<button class="btn btn-sm btn-secondary" type="button" data-update-action="close">${esc(t('Закрыть'))}</button>`);
    buttons.push(`<button class="btn btn-sm btn-primary" type="button" data-update-action="check" ${busy ? 'disabled' : ''}>${icon('refresh', 14)} ${esc(t('Проверить обновления'))}</button>`);
  }
  return buttons.join('');
}

/**
 * Во время загрузки состояние приходит несколько раз в секунду. Чтобы не пересоздавать
 * модалку целиком (и не сбивать фокус/клики по кнопке отмены), обновляем только прогресс.
 */
function patchDownloadProgress(st) {
  const modal = document.querySelector('#update-root .update-modal');
  if (!modal || modal.dataset.updateStatus !== 'downloading' || st.status !== 'downloading') return false;
  const box = modal.querySelector('[data-update-progress]');
  if (!box) return false;
  const progress = st.progress || {};
  const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
  const received = Number(progress.received) || 0;
  const total = Number(progress.total) || 0;
  const speed = Number(progress.bytesPerSec) || 0;
  box.dataset.percent = percent.toFixed(1);
  const bar = box.querySelector('.update-progress-bar');
  if (bar) bar.style.width = `${percent.toFixed(1)}%`;
  const headB = box.querySelector('.update-progress-head b');
  if (headB) headB.textContent = `${Math.round(percent)}%`;
  const parts = [];
  if (total > 0) parts.push(`${formatBytes(received)} / ${formatBytes(total)}`);
  else if (received > 0) parts.push(formatBytes(received));
  if (speed > 0) parts.push(`${formatBytes(speed)}/с`);
  const meta = box.querySelector('.update-progress-meta');
  if (meta && parts.length) meta.innerHTML = parts.map((part) => `<span>${esc(part)}</span>`).join('');
  return true;
}

function renderModal() {
  const root = document.getElementById('update-root');
  if (!root) return;
  if (!modalOpen) {
    root.innerHTML = '';
    return;
  }
  const st = updateState;
  const releaseStatus = st.release && ['available', 'downloading', 'downloaded', 'installing'].includes(st.status);
  const title = releaseStatus
    ? t('Обновление Steam Switcher')
    : st.status === 'none' ? t('Обновления') : st.status === 'checking' ? t('Проверка обновлений') : t('Обновления Steam Switcher');
  const subtitle = releaseStatus
    ? t('Установлена версия v{current} → доступна v{next}', { current: st.currentVersion || '', next: st.release.version })
    : `${t('Текущая версия')} v${st.currentVersion || ''} · ${kindLabel(st.kind)}`;
  const body = modalBodyHtml(st);
  const foot = modalFooterHtml(st);
  root.innerHTML = `
    <div class="modal-backdrop" data-update-backdrop>
      <div class="modal update-modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" data-update-status="${esc(st.status)}">
        <div class="modal-head">
          <div class="update-modal-head">
            <div class="update-modal-icon ${releaseStatus ? 'has-update' : ''}">${icon(releaseStatus ? 'arrow-up-circle' : 'cloud', 22)}</div>
            <div class="modal-head-main">
              <div class="modal-title">${esc(title)}</div>
              <div class="update-modal-sub">${esc(subtitle)}</div>
            </div>
          </div>
          <button class="modal-close" type="button" data-update-action="close" title="${esc(t('Закрыть'))}" aria-label="${esc(t('Закрыть'))}">${icon('x', 16)}</button>
        </div>
        <div class="modal-body update-modal-body">${body}</div>
        ${foot ? `<div class="modal-foot update-modal-foot">${foot}</div>` : ''}
      </div>
    </div>`;
}

/* -------------------------------------------------------------------------- */
/*  Действия                                                                  */
/* -------------------------------------------------------------------------- */

async function runAction(action) {
  try {
    if (action === 'check') {
      if (busy) return;
      busy = true;
      renderModal();
      try {
        const state = await api.updates.check();
        applyUpdateState(state);
      } finally {
        busy = false;
        renderModal();
      }
      return;
    }
    if (action === 'download') {
      if (busy) return;
      busy = true;
      renderModal();
      try {
        const state = await api.updates.download();
        applyUpdateState(state);
        if (state?.status === 'downloaded') toast(t('Обновление скачано'), 'success');
        else if (state?.status === 'available' && state?.error) toast(t(state.error), 'error');
      } finally {
        busy = false;
        renderModal();
      }
      return;
    }
    if (action === 'cancel') {
      const state = await api.updates.cancel();
      applyUpdateState(state);
      return;
    }
    if (action === 'install') {
      const state = await api.updates.install();
      applyUpdateState(state);
      return;
    }
    if (action === 'skip') {
      const state = await api.updates.skip();
      applyUpdateState(state);
      toast(t('Версия v{version} пропущена', { version: state?.release?.version || '' }));
      closeUpdateModal(true);
      return;
    }
    if (action === 'unskip') {
      const state = await api.updates.unskip();
      applyUpdateState(state);
      return;
    }
    if (action === 'open-release') {
      await api.updates.openRelease();
      return;
    }
    if (action === 'open-folder') {
      await api.updates.openFolder();
      return;
    }
    if (action === 'open-settings') {
      closeUpdateModal(true);
      onChange?.({ openSettings: true });
      return;
    }
    if (action === 'close') {
      closeUpdateModal();
    }
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

/* -------------------------------------------------------------------------- */
/*  Публичный интерфейс                                                       */
/* -------------------------------------------------------------------------- */

export function getUpdateState() {
  return updateState;
}

export function applyUpdateState(next) {
  if (!next || typeof next !== 'object') return;
  updateState = { ...updateState, ...next };
  updatePill();
  if (modalOpen) {
    if (!(updateState.status === 'downloading' && patchDownloadProgress(updateState))) renderModal();
  }
  try { onChange?.(updateState); } catch { /* ignore */ }
}

export function isUpdateModalOpen() {
  return modalOpen;
}

export function openUpdateModal() {
  modalOpen = true;
  renderModal();
}

export function closeUpdateModal(force = false) {
  if (!force && busy) return;
  modalOpen = false;
  renderModal();
}

export function isUpdateBusy() {
  return busy;
}

export function initUpdateUi({ onChange: listener } = {}) {
  onChange = typeof listener === 'function' ? listener : null;
  if (bound) return;
  bound = true;

  document.getElementById('title-update-pill')?.addEventListener('click', () => openUpdateModal());

  const root = document.getElementById('update-root');
  if (root) {
    rootClickHandler = (event) => {
      if (event.target.closest('[data-update-backdrop]') === event.target) {
        closeUpdateModal();
        return;
      }
      const link = event.target.closest('[data-update-link]');
      if (link) {
        event.preventDefault();
        const url = link.getAttribute('data-update-link') || '';
        if (isValidUrl(url)) openExternal(url);
        return;
      }
      const btn = event.target.closest('[data-update-action]');
      if (!btn) return;
      event.preventDefault();
      runAction(btn.dataset.updateAction);
    };
    root.addEventListener('click', rootClickHandler);
  }

  api.updates?.onState?.((state) => applyUpdateState(state));
}

export function destroyUpdateUi() {
  const root = document.getElementById('update-root');
  if (root && rootClickHandler) root.removeEventListener('click', rootClickHandler);
  rootClickHandler = null;
  bound = false;
  modalOpen = false;
  onChange = null;
}
