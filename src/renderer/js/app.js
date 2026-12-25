import { icon } from './icons.js';
import { t, tp, setLang, getLang, translateMainMessage } from './i18n.js';
import {
  api, esc, avatarHtml, initials, avatarGradient, cleanError, toast, copyToClipboard, openExternal,
  formatDate, isValidUrl, isJsonObjectString, applyAccentColor, applyThemeColor, normalizeHexColor, ACCENT_PRESETS,
  isDarkThemeColor, DEFAULT_CUSTOM_THEME_COLOR,
} from './utils.js';
import { countryInfo, flagImg } from './countries.js';
import {
  accountsView, COLUMN_DEFS, FILTER_TYPES, FILTER_TYPE_LABELS, filterLabel, setFilterId, vacBadges,
  DEFAULT_CUSTOMIZE, customizeOf, columnOrderOf, customizePreviewHtml,
} from './views/accounts.js';
import { importView } from './views/import.js';
import { settingsView } from './views/settings.js';
import { nicksView } from './views/nicks.js';
import {
  initUpdateUi, applyUpdateState, getUpdateState, openUpdateModal, closeUpdateModal, isUpdateModalOpen, isUpdateBusy,
} from './updateUi.js';
import { colorTriggerHtml, openColorPicker, closeColorPicker } from './colorpicker.js';
import { selectTriggerHtml, openSelectMenu, closeSelectMenu, updateSelectTrigger } from './dropdown.js';
import { enableSortable } from './sortable.js';

const views = {
  accounts: accountsView,
  import: importView,
  nicks: nicksView,
  settings: settingsView,
};

const RING_CIRCUMFERENCE = 0; // не используется: минимальный Guard показывает только код и полосу
const HIDDEN_FORM_FIELDS = new Set(['marketLink', 'accountLinks']);
const FORM_FIELD_ORDER = {
  steam: ['login', 'password'],
  email: ['email', 'emailPassword', 'oldEmailPassword', 'securityAnswer', 'recoveryEmail', 'recoveryEmailPassword', 'tempEmail', 'tempEmailPassword'],
  profile: ['accountUsername', 'accountLink', 'accountId', 'itemId'],
  guard: ['sharedSecret', 'mfaFile', 'twoFa'],
};
const DETAIL_FIELD_ORDER = {
  steam: ['login', 'password'],
  email: ['email', 'emailPassword', 'oldEmailPassword', 'securityAnswer', 'recoveryEmail', 'recoveryEmailPassword', 'tempEmail', 'tempEmailPassword'],
  profile: ['accountUsername', 'accountLink', 'accountId', 'itemId'],
  guard: ['sharedSecret', 'mfaFile', 'twoFa'],
};
const LOCALIZED_FIELD_LABELS = {
  login: 'Логин Steam',
  password: 'Пароль Steam',
  email: 'Email',
  emailPassword: 'Пароль почты',
  oldEmailPassword: 'Старый пароль почты',
  securityAnswer: 'Секретный ответ',
  recoveryEmail: 'Резервная почта',
  recoveryEmailPassword: 'Пароль резервной почты',
  tempEmail: 'Временная почта',
  tempEmailPassword: 'Пароль временной почты',
  itemId: 'Item ID',
  accountLink: 'Ссылка на аккаунт',
  accountId: 'SteamID / Account ID',
  accountUsername: 'Ник в Steam',
  country: 'Страна',
  sharedSecret: 'Shared Secret',
  mfaFile: 'MFA File',
  twoFa: '2FA',
};

export const state = {
  ready: false,
  route: 'accounts',
  accounts: [],
  settings: { theme: 'light', language: 'ru', accentColor: '#f48120', visibleColumns: [], columnOrder: [], accountFilters: [] },
  steam: {},
  meta: {},
  fieldDefs: [],
  fieldGroups: [],
  resolvedTheme: 'light',
  detailId: null,
  detail: null,
  detailLoading: false,
  detailSummary: null,
  revealed: new Set(),
  accountForm: null,
  columnsModal: false,
  customizeTab: 'general',
  filterForm: null,
  confirm: null,
  switchModal: null,
  palette: { open: false, query: '', index: 0, items: [], groups: [] },
  selection: new Set(),
};

/* ========================================================================== */
/*  Тема, акцент, язык                                                        */
/* ========================================================================== */

function resolveTheme() {
  const pref = state.settings.theme || 'light';
  if (pref === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  if (pref === 'custom') {
    return isDarkThemeColor(state.settings.themeColor || DEFAULT_CUSTOM_THEME_COLOR) ? 'dark' : 'light';
  }
  return pref === 'dark' ? 'dark' : 'light';
}

function activeThemeColor() {
  // Цвет темы применяется только в теме Custom; в светлой/тёмной/системной остаётся стандартная палитра.
  if (state.settings.theme !== 'custom') return '';
  return state.settings.themeColor || DEFAULT_CUSTOM_THEME_COLOR;
}

let lastVisualSignature = '';

function applyVisuals(force = false) {
  state.resolvedTheme = resolveTheme();
  const settings = state.settings || {};
  const signature = `${state.resolvedTheme}|${settings.theme || ''}|${settings.themeColor || ''}|${settings.accentColor || ''}|${settings.language || ''}`;
  if (!force && signature === lastVisualSignature) return;
  lastVisualSignature = signature;
  setLang(settings.language === 'en' ? 'en' : 'ru');
  document.documentElement.dataset.theme = state.resolvedTheme;
  document.documentElement.lang = getLang();
  applyThemeColor(document.documentElement, activeThemeColor(), state.resolvedTheme);
  applyAccentColor(document.documentElement, settings.accentColor || '#f48120', state.resolvedTheme);
  applyStaticI18n();
}

function applyStaticI18n() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
}

async function changeTheme(theme) {
  await setSetting({ theme });
}

function previewAccent(value) {
  const hex = normalizeHexColor(value);
  if (hex) applyAccentColor(document.documentElement, hex, state.resolvedTheme);
}

/* ========================================================================== */
/*  Steam Guard: минимальный вид (код + полоса + кнопка копирования)          */
/* ========================================================================== */

const guardStore = {
  entries: new Map(),
  loading: new Map(),

  get(id) {
    return this.entries.get(id) || null;
  },

  remaining(entry) {
    if (!entry || entry.error) return 0;
    return Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000));
  },

  async ensure(id, force = false) {
    const existing = this.entries.get(id);
    if (!force && existing && !existing.error && existing.expiresAt - 400 > Date.now()) return existing;
    if (this.loading.has(id)) return this.loading.get(id);
    const promise = (async () => {
      try {
        const res = await api.guard.code(id);
        const entry = {
          code: res.code,
          secondsRemaining: res.secondsRemaining,
          period: res.period || 30,
          expiresAt: Date.now() + res.secondsRemaining * 1000 + 150,
          error: null,
        };
        this.entries.set(id, entry);
        this.updateDom(id);
        return entry;
      } catch (err) {
        const entry = { code: '', secondsRemaining: 0, period: 30, expiresAt: 0, error: cleanError(err) };
        this.entries.set(id, entry);
        this.updateDom(id);
        return entry;
      } finally {
        this.loading.delete(id);
      }
    })();
    this.loading.set(id, promise);
    return promise;
  },

  tick() {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (!entry.error && entry.expiresAt <= now && !this.loading.has(id)) {
        entry.expiresAt = now + 900;
        this.ensure(id, true);
      }
    }
    this.updateDom();
  },

  updateDom(onlyId = null) {
    const nodes = onlyId
      ? document.querySelectorAll(`[data-guard-for="${CSS.escape(onlyId)}"]`)
      : document.querySelectorAll('[data-guard-for]');
    for (const el of nodes) {
      const id = el.dataset.guardFor;
      const entry = this.entries.get(id);
      const codeEl = el.querySelector('[data-guard-code]');
      const barEl = el.querySelector('[data-guard-bar]');
      if (!codeEl) continue;
      if (!entry) {
        if (codeEl.textContent !== '•••••') codeEl.textContent = '•••••';
        codeEl.classList.remove('error');
        if (barEl && barEl.style.width !== '0%') barEl.style.width = '0%';
        continue;
      }
      if (entry.error) {
        if (codeEl.textContent !== entry.error) codeEl.textContent = entry.error;
        codeEl.classList.add('error');
        if (barEl && barEl.style.width !== '0%') barEl.style.width = '0%';
        continue;
      }
      const sec = this.remaining(entry);
      const period = entry.period || 30;
      const ratio = Math.max(0, Math.min(1, sec / period));
      const codeText = entry.code || '•••••';
      codeEl.classList.remove('error');
      if (codeEl.textContent !== codeText) codeEl.textContent = codeText;
      if (barEl) {
        const width = `${(ratio * 100).toFixed(1)}%`;
        if (barEl.style.width !== width) barEl.style.width = width;
      }
    }
  },

  prune(validIds) {
    for (const id of [...this.entries.keys()]) {
      if (!validIds.has(id)) this.entries.delete(id);
    }
  },

  liveHtml(id) {
    const entry = this.get(id);
    const sec = entry && !entry.error ? this.remaining(entry) : entry?.error ? 0 : 30;
    const ratio = Math.max(0, Math.min(1, sec / 30));
    const codeText = entry ? (entry.error ? entry.error : entry.code) : '•••••';
    return `
      <div class="guard-mini" data-guard-for="${esc(id)}">
        <div class="guard-mini-main">
          <span class="guard-code ${entry?.error ? 'error' : ''}" data-guard-code>${esc(codeText)}</span>
          <button class="icon-btn guard-copy-icon" type="button" data-drawer-action="copy-guard" title="${esc(t('Копировать код'))}" aria-label="${esc(t('Копировать код'))}">${icon('copy', 17)}</button>
        </div>
        <div class="guard-progress"><span data-guard-bar style="width:${(ratio * 100).toFixed(1)}%"></span></div>
      </div>`;
  },

  async copy(id) {
    const entry = await this.ensure(id);
    if (!entry || entry.error) {
      toast(entry?.error || t('Не удалось получить код Steam Guard'), 'error');
      return;
    }
    await copyToClipboard(entry.code, t('Код Steam Guard скопирован'));
  },
};

/* ========================================================================== */
/*  Контекст для представлений                                                */
/* ========================================================================== */

const ctx = {
  state,
  api,
  icon,
  t,
  tp,
  esc,
  avatarHtml,
  initials,
  avatarGradient,
  cleanError,
  toast,
  copyToClipboard,
  openExternal,
  formatDate,
  isValidUrl,
  isJsonObjectString,
  guard: guardStore,
  navigate,
  openDetail,
  closeDetail,
  openAccountModal,
  openColumnsModal,
  openFilterModal,
  loadMaFile,
  toggleFavorite,
  confirmDelete,
  confirmClearAll,
  switchAccount,
  showRowMenu,
  chooseSteamPath,
  exportAccounts,
  openDataFolder,
  openBackupsFolder,
  setSetting,
  refreshSteam: refreshSteamStatus,
  refreshProfiles,
  changeTheme,
  previewAccent,
  getUpdateState,
  openUpdateModal,
  refreshView: () => { if (views[state.route]?.update) views[state.route].update(ctx); },
};

/* ========================================================================== */
/*  Данные и оболочка                                                         */
/* ========================================================================== */

function applyPayload(payload, initial = false) {
  if (Array.isArray(payload.accounts)) state.accounts = payload.accounts;
  if (payload.settings) state.settings = { ...state.settings, ...payload.settings };
  if (payload.steam) state.steam = payload.steam;
  if (payload.meta) state.meta = payload.meta;
  if (payload.updates) applyUpdateState(payload.updates);
  if (initial) {
    state.fieldDefs = payload.fieldDefs || [];
    state.fieldGroups = payload.fieldGroups || [];
  }
  applyVisuals();
  guardStore.prune(new Set(state.accounts.map((account) => account.id)));
  for (const id of [...state.selection]) {
    if (!state.accounts.some((account) => account.id === id)) state.selection.delete(id);
  }
}

let shellSignature = '';

function updateShell() {
  const accounts = state.accounts;
  const steam = state.steam || {};
  const signature = JSON.stringify([
    state.route, accounts.length, state.meta.version, state.meta.encryptionMode,
    Boolean(state.settings.hideSecurityCard), state.resolvedTheme, state.settings.language || 'ru',
    steam.found, steam.running, steam.current?.login || '',
  ]);
  if (signature === shellSignature) return;
  shellSignature = signature;

  const navCount = document.getElementById('nav-count');
  if (navCount) navCount.textContent = String(accounts.length);
  const versionEl = document.getElementById('app-version');
  if (versionEl && state.meta.version) versionEl.textContent = `v${state.meta.version}`;
  const encEl = document.getElementById('enc-label');
  if (encEl) encEl.textContent = state.meta.encryptionMode === 'dpapi' ? 'DPAPI' : state.meta.encryptionMode ? 'AES-256-GCM' : '—';
  const securityCard = document.getElementById('security-card');
  if (securityCard) securityCard.classList.toggle('hidden', Boolean(state.settings.hideSecurityCard));

  document.querySelectorAll('.nav-item[data-route]').forEach((item) => {
    item.classList.toggle('active', item.dataset.route === state.route);
  });

  const dot = document.getElementById('title-steam-dot');
  const text = document.getElementById('title-steam-text');
  const pill = document.getElementById('title-steam-pill');
  if (dot && text) {
    if (!steam.found) {
      dot.className = 'status-dot offline';
      text.textContent = t('Steam не найден');
    } else if (steam.current) {
      dot.className = `status-dot ${steam.running ? 'online' : 'offline'}`;
      text.innerHTML = `Steam: <span class="pill-strong">${esc(steam.current.login)}</span>`;
    } else if (steam.running) {
      dot.className = 'status-dot online';
      text.textContent = t('Steam запущен');
    } else {
      dot.className = 'status-dot offline';
      text.textContent = t('Steam не запущен');
    }
    if (pill) pill.title = steam.found && steam.current ? `Steam · ${steam.current.login}` : t('Статус Steam');
  }

  const themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) {
    themeBtn.innerHTML = icon(state.resolvedTheme === 'dark' ? 'sun' : 'moon', 17);
    themeBtn.title = t(state.resolvedTheme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему');
  }
}

let pendingDataPayload = null;
let dataChangeTimer = 0;

// Несколько broadcast-событий подряд (обновление профилей, VAC Live) склеиваются в одно обновление интерфейса.
function onDataChanged(payload) {
  pendingDataPayload = payload;
  if (dataChangeTimer) return;
  dataChangeTimer = setTimeout(() => {
    dataChangeTimer = 0;
    const next = pendingDataPayload;
    pendingDataPayload = null;
    if (next) applyDataChanged(next).catch(() => {});
  }, 30);
}

async function applyDataChanged(payload) {
  applyPayload(payload);
  updateShell();
  if (state.accountForm?.id && state.accountForm.mode === 'edit' && !state.accounts.some((a) => a.id === state.accountForm.id)) {
    closeAccountModal(true);
  }
  const view = views[state.route];
  if (view?.update) view.update(ctx);
  if (state.detailId) {
    const detailAccount = state.accounts.find((account) => account.id === state.detailId);
    if (!detailAccount) closeDetail(true);
    else if (!state.detailLoading) {
      const key = accountSummaryKey(detailAccount);
      if (key !== state.detailSummaryKey) {
        state.detailSummaryKey = key;
        refreshDetail();
      }
    }
  }
  if (state.palette.open) refreshPaletteItems();
}

function accountSummaryKey(account) {
  try { return JSON.stringify(account || null); } catch { return ''; }
}

async function refreshSteamStatus(silent = true) {
  try {
    const steam = await api.steam.status();
    const changed = JSON.stringify(steam) !== JSON.stringify(state.steam);
    state.steam = steam;
    if (changed) {
      updateShell();
      if (views[state.route]?.update) views[state.route].update(ctx);
      if (state.columnsModal) { /* no-op */ }
    }
  } catch (err) {
    if (!silent) toast(cleanError(err), 'error');
  }
}

async function setSetting(patch) {
  try {
    const res = await api.app.updateSettings(patch);
    state.settings = { ...state.settings, ...(res.settings || patch) };
    if (Object.prototype.hasOwnProperty.call(patch, 'language')) {
      // После смены языка перерисовываем и оболочку, и текущее представление целиком (включая заголовок страницы).
      applyVisuals();
      applyUpdateState(getUpdateState());
      updateShell();
      navigate(state.route, true);
      if (state.detailId) refreshDetail();
      if (state.columnsModal) renderModalRoot();
    } else {
      applyVisuals();
      updateShell();
      if (views[state.route]?.update) views[state.route].update(ctx);
    }
    return true;
  } catch (err) {
    toast(cleanError(err), 'error');
    return false;
  }
}

/* ========================================================================== */
/*  Навигация и общие действия                                                */
/* ========================================================================== */

function navigate(route, force = false) {
  if (!views[route]) route = 'accounts';
  if (state.route === route && !force) return;
  if (views[state.route]?.destroy) views[state.route].destroy(ctx);
  hideRowMenu();
  if (route !== 'accounts' && state.detailId) closeDetail(true);
  state.route = route;
  const viewEl = document.getElementById('view');
  const mainEl = document.getElementById('main');
  viewEl.innerHTML = views[route].render(ctx);
  if (mainEl) mainEl.scrollTop = 0;
  updateShell();
  views[route].mount?.(ctx);
  if (mainEl) {
    mainEl.scrollTop = 0;
    requestAnimationFrame(() => { if (mainEl) mainEl.scrollTop = 0; });
  }
  guardStore.updateDom();
}

async function chooseSteamPath() {
  try {
    const res = await api.steam.choosePath();
    if (res?.cancelled) return;
    toast(t('Папка Steam сохранена'), 'success');
    await refreshSteamStatus(true);
    if (views[state.route]?.update) views[state.route].update(ctx);
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

async function openDataFolder() {
  try { await api.app.openPath('data'); } catch (err) { toast(cleanError(err), 'error'); }
}

async function openBackupsFolder() {
  try { await api.app.openPath('backups'); } catch (err) { toast(cleanError(err), 'error'); }
}

async function refreshProfiles() {
  try {
    await api.accounts.refresh();
    toast(t('Обновление данных из Steam запущено'), 'info', 2200);
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

async function exportAccounts(ids = null, format = 'txt') {
  try {
    const res = await api.accounts.exportAccounts(ids, format);
    if (res?.saved) {
      toast(`${t('Экспортировано')}: ${res.count} ${tp(res.count, 'аккаунт', 'аккаунта', 'аккаунтов', 'account', 'accounts')} → ${format.toUpperCase()}`, 'success');
    }
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

async function toggleFavorite(id) {
  try {
    await api.accounts.toggleFavorite(id);
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

/* ========================================================================== */
/*  Переключение аккаунта                                                     */
/* ========================================================================== */

const STAGE_BY_STEP = { checking: 0, closing: 1, backup: 2, editing: 2, launching: 3, done: 4 };

async function switchAccount(id) {
  const account = state.accounts.find((item) => item.id === id);
  if (!account) return;
  if (state.switchModal && state.switchModal.status === 'progress') return;
  hideRowMenu();
  state.switchModal = { account, status: 'progress', stage: 0, message: t('Проверяем Steam и файлы входа…'), error: '', result: null };
  renderSwitchModal();
  let off = () => {};
  try {
    off = api.steam.onProgress((event) => {
      if (!state.switchModal || state.switchModal.status !== 'progress') return;
      if (event.accountId && event.accountId !== id) return;
      if (event.step === 'error') return;
      state.switchModal.stage = STAGE_BY_STEP[event.step] ?? state.switchModal.stage;
      state.switchModal.message = translateMainMessage(event.message || '');
      renderSwitchModal();
    });
    const result = await api.steam.switchAccount(id);
    state.switchModal = {
      account,
      status: 'done',
      stage: 4,
      message: translateMainMessage(result.message || ''),
      error: '',
      result: { ...result, message: translateMainMessage(result.message || '') },
    };
    renderSwitchModal();
    if (result.action !== 'already-active') refreshSteamStatus(true);
  } catch (err) {
    state.switchModal = {
      account,
      status: 'error',
      stage: state.switchModal?.stage ?? 0,
      message: '',
      error: cleanError(err),
      result: null,
    };
    renderSwitchModal();
  } finally {
    off();
  }
}

function renderSwitchModal() {
  const root = document.getElementById('switch-root');
  if (!root) return;
  const sw = state.switchModal;
  if (!sw) { root.innerHTML = ''; return; }
  const account = sw.account;
  const done = sw.status === 'done';
  const error = sw.status === 'error';
  const visualClass = done ? 'success' : error ? 'error' : '';
  const avatarInner = done ? icon('check', 26) : error ? icon('alert-triangle', 24) : icon('login', 24);
  const title = error ? t('Не удалось переключить аккаунт') : done ? (sw.result?.action === 'already-active' ? t('Аккаунт уже активен') : t('Аккаунт переключён')) : t('Переключаем аккаунт');
  const message = error ? sw.error : done ? sw.message : sw.message || '…';
  const messageClass = error ? 'error' : done ? 'success' : '';
  const dots = [0, 1, 2, 3, 4].map((i) => {
    const cls = done ? 'done' : error ? (i < sw.stage ? 'done' : '') : i < sw.stage ? 'done' : i === sw.stage ? 'active' : '';
    return `<span class="switch-step-dot ${cls}"></span>`;
  }).join('');
  let guardHtml = '';
  if (done && sw.result?.guardCode) {
    guardHtml = `
      <div class="switch-guard">
        <div class="switch-guard-label">${esc(t('Код Steam Guard'))}</div>
        <div class="switch-guard-code">${esc(sw.result.guardCode)}</div>
        <div class="switch-guard-hint">${sw.result.guardCopied ? esc(t('Код уже скопирован в буфер обмена. Введите его в окне Steam.')) : esc(t('Введите этот код в окне подтверждения Steam.'))}</div>
      </div>`;
  }
  const buttonHtml = sw.status === 'progress' ? '' : `<div class="switch-actions"><button class="btn ${error ? 'btn-secondary' : 'btn-primary'}" type="button" data-switch-action="close">${error ? esc(t('Понятно')) : esc(t('Готово'))}</button></div>`;
  root.innerHTML = `
    <div class="modal-backdrop" data-switch-backdrop>
      <div class="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby="switch-title">
        <div class="switch-modal-body">
          <div class="switch-visual ${visualClass}">
            <span class="ring"></span>
            <span class="switch-avatar">${avatarInner}</span>
          </div>
          <div class="switch-title" id="switch-title">${esc(title)}</div>
          <div class="switch-account-line"><b>${esc(account.persona || account.login)}</b> · ${esc(account.login)}</div>
          <div class="switch-message ${messageClass}">${esc(message)}</div>
          <div class="switch-steps" aria-hidden="true">${dots}</div>
          ${guardHtml}
          ${buttonHtml}
        </div>
      </div>
    </div>`;
  root.querySelector('[data-switch-backdrop]')?.addEventListener('mousedown', (event) => {
    if (event.target === event.currentTarget && state.switchModal && state.switchModal.status !== 'progress') closeSwitchModal();
  });
  root.querySelector('[data-switch-action="close"]')?.addEventListener('click', closeSwitchModal);
}

function closeSwitchModal() {
  if (state.switchModal && state.switchModal.status === 'progress') return;
  state.switchModal = null;
  renderSwitchModal();
}

/* ========================================================================== */
/*  Карточка аккаунта (drawer)                                                */
/* ========================================================================== */

async function openDetail(id) {
  hideRowMenu();
  state.detailId = id;
  state.detail = null;
  state.detailLoading = true;
  state.revealed = new Set();
  state.detailSummary = state.accounts.find((account) => account.id === id) || null;
  state.detailSummaryKey = accountSummaryKey(state.detailSummary);
  // Небольшой локальный IPC отвечает за миллисекунды — рисуем карточку сразу целиком,
  // без промежуточного skeleton-кадра и лишней пересборки DOM.
  try {
    const detail = await api.accounts.get(id);
    if (state.detailId !== id) return;
    state.detail = detail;
    state.detailLoading = false;
    renderDrawer();
    if (detail.guardReady) guardStore.ensure(detail.id).then(() => guardStore.updateDom(detail.id));
  } catch (err) {
    toast(cleanError(err), 'error');
    closeDetail();
  }
}

async function refreshDetail() {
  const id = state.detailId;
  if (!id) return;
  try {
    const detail = await api.accounts.get(id);
    if (state.detailId !== id) return;
    state.detail = detail;
    state.detailLoading = false;
    renderDrawer();
    if (detail.guardReady) guardStore.ensure(detail.id).then(() => guardStore.updateDom(detail.id));
  } catch { /* ignore */ }
}

function closeDetail(silent = false) {
  if (!state.detailId) return;
  state.detailId = null;
  state.detail = null;
  state.detailLoading = false;
  state.detailSummary = null;
  state.detailSummaryKey = '';
  state.revealed = new Set();
  if (!silent) renderDrawer();
  else {
    const root = document.getElementById('drawer-root');
    if (root) root.innerHTML = '';
  }
}

function fieldLabel(def) {
  return t(LOCALIZED_FIELD_LABELS[def.key] || def.label || def.key);
}

function infoRow(def, detail) {
  const key = def.key;
  const raw = detail[key] || '';
  if (!raw) return '';
  const revealed = state.revealed.has(key);
  let valueHtml;
  if (key === 'accountLink' && isValidUrl(raw)) {
    const label = raw.replace(/^https?:\/\//, '');
    valueHtml = `<span class="info-value"><button class="link-chip" type="button" data-link-url="${esc(raw)}" title="${esc(raw)}">${icon('link', 13)}<span>${esc(label)}</span>${icon('arrow-up-right', 12)}</button></span>`;
  } else if (key === 'mfaFile' && isJsonObjectString(raw)) {
    valueHtml = `<span class="info-value"><span class="badge badge-purple">${icon('file-text', 12)} ${esc(t('Встроенный maFile (JSON)'))}</span></span>`;
  } else if (def.secret && !revealed) {
    valueHtml = `<span class="info-value">••••••••••••</span>`;
  } else {
    valueHtml = `<span class="info-value">${esc(raw)}</span>`;
  }
  let actions = '';
  if (def.secret) {
    actions += `<button class="icon-btn" type="button" data-reveal-field="${esc(key)}" title="${esc(revealed ? t('Скрыть') : t('Показать'))}">${icon(revealed ? 'eye-off' : 'eye', 15)}</button>`;
  }
  if (!(key === 'mfaFile' && isJsonObjectString(raw)) && key !== 'accountLink') {
    actions += `<button class="icon-btn" type="button" data-copy-field="${esc(key)}" title="${esc(t('Копировать'))}">${icon('copy', 15)}</button>`;
  }
  return `<div class="info-row"><div class="info-label">${esc(fieldLabel(def))}</div>${valueHtml}<div class="info-actions">${actions}</div></div>`;
}

function renderDrawer() {
  const root = document.getElementById('drawer-root');
  if (!root) return;
  if (!state.detailId) { root.innerHTML = ''; return; }
  const summary = state.detail || state.detailSummary;
  if (!summary) { root.innerHTML = ''; return; }

  if (state.detailLoading || !state.detail) {
    root.innerHTML = `
      <div class="drawer-backdrop" data-drawer-close></div>
      <aside class="drawer" role="dialog" aria-label="${esc(t('Аккаунт'))}">
        <div class="drawer-head">
          <div class="drawer-head-label">${icon('user', 14)} ${esc(t('Аккаунт'))}</div>
          <div class="drawer-head-actions"><button class="icon-btn icon-btn-sm" type="button" data-drawer-close title="${esc(t('Закрыть'))}">${icon('x', 17)}</button></div>
        </div>
        <div class="drawer-body drawer-skeleton">
          <div class="sk" style="height:62px;width:62px;border-radius:17px"></div>
          <div class="sk" style="height:20px;width:55%"></div>
          <div class="sk" style="height:14px;width:35%"></div>
          <div class="sk" style="height:64px;width:100%;margin-top:18px"></div>
          <div class="sk" style="height:150px;width:100%"></div>
        </div>
      </aside>`;
    bindDrawerEvents(root);
    return;
  }

  const detail = state.detail;
  const account = state.accounts.find((item) => item.id === detail.id) || detail;
  const steamRunning = Boolean(state.steam?.running);
  const activeHere = Boolean(account.isCurrent && steamRunning);
  const badges = [];
  if (account.isCurrent) badges.push(steamRunning ? `<span class="badge badge-success"><span class="status-dot online" style="width:5px;height:5px"></span>${esc(t('В Steam'))}</span>` : `<span class="badge badge-orange">${icon('clock', 11)} ${esc(t('Последний вход'))}</span>`);
  if (account.guardReady) badges.push(`<span class="badge badge-success">${icon('shield-check', 12)} Steam Guard</span>`);
  if (account.hasIdentitySecret) badges.push('<span class="badge badge-purple">SDA</span>');
  if (account.has2FaField) badges.push('<span class="badge badge-info">2FA</span>');
  if (account.country) {
    const info = countryInfo(account.country, getLang());
    const flag = flagImg(account.country) || icon('globe', 11);
    const title = info ? `${info.name}${info.code ? ` · ${info.code}` : ''}` : account.country;
    badges.push(`<span class="badge badge-muted" title="${esc(title)}">${flag} ${esc(info?.name || account.country)}</span>`);
  }
  const vacBadge = account.profileCheckedAt ? vacBadges(account, 11, 'all', state.settings.customize) : '';
  if (vacBadge) badges.push(vacBadge);

  const guardBlock = account.guardReady
    ? guardStore.liveHtml(detail.id)
    : `<div class="guard-none"><span class="guard-none-label">Steam Guard</span><span class="guard-none-value">${esc(t('Нет'))}</span><button class="btn btn-xs btn-secondary" type="button" data-drawer-action="load-mafile">${icon('upload', 13)} .maFile</button></div>`;

  const defsByKey = Object.fromEntries(state.fieldDefs.map((def) => [def.key, def]));
  const profileExtra = { key: 'country', label: 'Страна', secret: false };
  const sections = state.fieldGroups.map((group) => {
    const order = DETAIL_FIELD_ORDER[group.id] || [];
    const defs = order.map((key) => (key === 'country' ? profileExtra : defsByKey[key])).filter(Boolean);
    const rows = defs.map((def) => infoRow(def, detail)).filter(Boolean).join('');
    if (!rows) return '';
    return `
      <section class="drawer-section">
        <div class="drawer-section-head"><div class="drawer-section-title">${esc(t(group.label))}</div></div>
        <div class="info-list">${rows}</div>
      </section>`;
  }).join('');

  const noteHtml = detail.note
    ? `<section class="drawer-section"><div class="drawer-section-head"><div class="drawer-section-title">${esc(t('Заметка'))}</div></div><div class="note-box">${esc(detail.note)}</div></section>`
    : '';

  const metaRows = [];
  const sources = (account.sources || []).map((source) => ({ manual: 'Вручную', text: 'Текст', sda: 'SDA', steamdata: 'SteamData', steam: 'Steam' }[source] || source));
  if (sources.length) metaRows.push(`<div class="info-row"><div class="info-label">${esc(t('Источники'))}</div><span class="info-value"><span class="badges">${[...new Set(sources)].map((label) => `<span class="badge badge-muted">${esc(t(label))}</span>`).join('')}</span></span></div>`);
  if (account.createdAt) metaRows.push(`<div class="info-row"><div class="info-label">${esc(t('Добавлен'))}</div><span class="info-value">${esc(formatDate(account.createdAt, true))}</span></div>`);
  if (account.lastUsedAt) metaRows.push(`<div class="info-row"><div class="info-label">${esc(t('Последний вход'))}</div><span class="info-value">${esc(formatDate(account.lastUsedAt, true))}</span></div>`);
  if (detail.mfa?.revokeCode) metaRows.push(`<div class="info-row"><div class="info-label">${esc(t('Revocation code'))}</div><span class="info-value">${esc(detail.mfa.revokeCode)}</span><div class="info-actions"><button class="icon-btn" type="button" data-copy-mfa="revokeCode" title="${esc(t('Копировать'))}">${icon('copy', 15)}</button></div></div>`);
  if (detail.mfa?.deviceId) metaRows.push(`<div class="info-row"><div class="info-label">${esc(t('Device ID'))}</div><span class="info-value">${esc(detail.mfa.deviceId)}</span><div class="info-actions"><button class="icon-btn" type="button" data-copy-mfa="deviceId" title="${esc(t('Копировать'))}">${icon('copy', 15)}</button></div></div>`);
  const metaHtml = metaRows.length ? `<section class="drawer-section"><div class="drawer-section-head"><div class="drawer-section-title">${esc(t('В приложении'))}</div></div><div class="info-list">${metaRows.join('')}</div></section>` : '';

  root.innerHTML = `
    <div class="drawer-backdrop" data-drawer-close></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(t('Аккаунт'))}">
      <div class="drawer-head">
        <div class="drawer-head-label">${icon('user', 14)} ${esc(t('Аккаунт'))}</div>
        <div class="drawer-head-actions">
          <button class="icon-btn icon-btn-sm drawer-fav ${account.favorite ? 'is-fav' : ''}" type="button" data-drawer-action="fav" title="${esc(account.favorite ? t('Убрать из избранного') : t('В избранное'))}">${icon(account.favorite ? 'star-filled' : 'star', 16)}</button>
          <button class="icon-btn icon-btn-sm" type="button" data-drawer-close title="${esc(t('Закрыть'))}">${icon('x', 17)}</button>
        </div>
      </div>
      <div class="drawer-body">
        <div class="drawer-hero">
          ${avatarHtml(account, 'xl')}
          <div class="drawer-hero-info">
            <div class="drawer-name">${esc(account.persona || account.login)}</div>
            <div class="drawer-login"><span class="drawer-login-text" title="${esc(account.login)}">${esc(account.login)}</span>${account.steamId64 ? `<span class="badge badge-muted">${esc(account.steamId64)}</span>` : ''}</div>
            <div class="drawer-badges">${badges.join('')}</div>
          </div>
        </div>

        <div class="quick-actions">
          <button class="btn btn-primary" type="button" data-drawer-action="switch" ${activeHere ? 'disabled' : ''}>
            ${icon(activeHere ? 'check-circle' : 'login', 16)} ${activeHere ? esc(t('Уже в Steam')) : esc(t('Войти в Steam'))}
          </button>
          <button class="btn btn-secondary" type="button" data-drawer-action="edit">${icon('edit', 15)} ${esc(t('Изменить'))}</button>
        </div>

        ${guardBlock}

        ${sections}
        ${noteHtml}
        ${metaHtml}
      </div>
      <div class="drawer-foot">
        <button class="btn btn-sm btn-danger" type="button" data-drawer-action="delete">${icon('trash', 15)} ${esc(t('Удалить'))}</button>
        <button class="btn btn-sm btn-secondary" type="button" data-drawer-action="export">${icon('download', 14)} ${esc(t('Экспорт'))}</button>
      </div>
    </aside>
  `;
  bindDrawerEvents(root);
  guardStore.updateDom();
}

function bindDrawerEvents(root) {
  if (root.dataset.bound === '1') return;
  root.dataset.bound = '1';
  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-drawer-close]')) { closeDetail(); return; }
    const link = event.target.closest('[data-link-url]');
    if (link) { openExternal(link.dataset.linkUrl); return; }
    const revealBtn = event.target.closest('[data-reveal-field]');
    if (revealBtn) {
      const key = revealBtn.dataset.revealField;
      if (state.revealed.has(key)) state.revealed.delete(key); else state.revealed.add(key);
      renderDrawer();
      return;
    }
    const copyBtn = event.target.closest('[data-copy-field]');
    if (copyBtn) {
      const value = state.detail?.[copyBtn.dataset.copyField] || '';
      if (value) copyToClipboard(value, t('Скопировано в буфер обмена'));
      return;
    }
    const copyMfaBtn = event.target.closest('[data-copy-mfa]');
    if (copyMfaBtn) {
      const value = state.detail?.mfa?.[copyMfaBtn.dataset.copyMfa] || '';
      if (value) copyToClipboard(value, t('Скопировано в буфер обмена'));
      return;
    }
    const actionBtn = event.target.closest('[data-drawer-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.drawerAction;
    const id = state.detailId;
    if (!id) return;
    if (action === 'switch') switchAccount(id);
    else if (action === 'edit') openAccountModal('edit', id);
    else if (action === 'delete') confirmDelete([id]);
    else if (action === 'export') exportAccounts([id], 'txt');
    else if (action === 'copy-guard') guardStore.copy(id);
    else if (action === 'load-mafile') await loadMaFile(id);
    else if (action === 'fav') await toggleFavorite(id);
  });
}

/* ========================================================================== */
/*  Загрузка maFile                                                           */
/* ========================================================================== */

async function loadMaFile(id) {
  try {
    const res = await api.guard.loadMaFile(id);
    if (!res || res.cancelled) return null;
    toast(t('maFile загружен: {name}', { name: res.fileName }), 'success');
    if (state.accountForm && state.accountForm.mode === 'edit' && state.accountForm.id === id) {
      const detail = res.detail || await api.accounts.get(id);
      fillAccountFormFromDetail(detail);
      renderAccountModal();
    }
    return res.detail || null;
  } catch (err) {
    toast(cleanError(err), 'error');
    return null;
  }
}

/* ========================================================================== */
/*  Модальные окна: аккаунт, столбцы, фильтр, подтверждение                   */
/* ========================================================================== */

function blankFormValues() {
  const values = {};
  for (const def of state.fieldDefs) values[def.key] = '';
  values.country = '';
  values.note = '';
  return values;
}

function fillAccountFormFromDetail(detail) {
  if (!state.accountForm) return;
  const values = blankFormValues();
  for (const def of state.fieldDefs) values[def.key] = detail[def.key] || '';
  values.country = detail.country || '';
  values.note = detail.note || '';
  state.accountForm.values = values;
  state.accountForm.originalMfa = detail.mfa || null;
  state.accountForm.originalExtra = detail.extra || null;
  state.accountForm.error = '';
}

async function openAccountModal(mode, id = null) {
  hideRowMenu();
  if (mode === 'edit') {
    try {
      const detail = await api.accounts.get(id);
      state.accountForm = {
        mode: 'edit', id, values: blankFormValues(), revealed: new Set(),
        originalMfa: detail.mfa || null, originalExtra: detail.extra || null, error: '', saving: false, accountLabel: detail.login,
      };
      fillAccountFormFromDetail(detail);
    } catch (err) { toast(cleanError(err), 'error'); return; }
  } else {
    state.accountForm = {
      mode: 'create', id: null, values: blankFormValues(), revealed: new Set(),
      originalMfa: null, originalExtra: null, error: '', saving: false, accountLabel: '',
    };
  }
  renderModalRoot();
  const firstInput = document.querySelector('#modal-root [data-field="login"]');
  if (firstInput) { firstInput.focus(); firstInput.select?.(); }
}

function closeAccountModal(force = false) {
  if (state.accountForm?.saving && !force) return;
  state.accountForm = null;
  renderModalRoot();
}

function openColumnsModal() {
  hideRowMenu();
  closeColorPicker();
  closeSelectMenu();
  state.columnsModal = true;
  renderModalRoot();
}

function closeColumnsModal() {
  closeColorPicker();
  closeSelectMenu();
  state.columnsModal = false;
  renderModalRoot();
}

function openFilterModal(presetType = null, presetAccountId = null) {
  hideRowMenu();
  state.filterForm = {
    name: '',
    type: presetType && FILTER_TYPES.includes(presetType) ? presetType : 'favorite',
    error: '',
    saving: false,
    accountId: presetAccountId || '',
  };
  renderModalRoot();
  setTimeout(() => { document.querySelector('#modal-root [data-filter-name]')?.focus(); }, 0);
}

function closeFilterModal() {
  state.filterForm = null;
  renderModalRoot();
}

function collectFormValues() {
  const form = state.accountForm;
  if (!form) return;
  const modal = document.querySelector('#modal-root .modal');
  if (!modal) return;
  modal.querySelectorAll('[data-field]').forEach((el) => { form.values[el.dataset.field] = el.value; });
}

function buildFieldHtml(def, value, form) {
  const key = def.key;
  if (key === 'mfaFile' && isJsonObjectString(value)) {
    return `
      <div class="field field-full">
        <label class="field-label" for="field-mfaFile">${esc(fieldLabel(def))}</label>
        <textarea class="field-input" id="field-mfaFile" data-field="mfaFile" rows="3" spellcheck="false">${esc(value)}</textarea>
      </div>`;
  }
  const isSecret = Boolean(def.secret);
  const revealed = form.revealed.has(key);
  const type = isSecret && !revealed ? 'password' : 'text';
  const name = key === 'country' ? 'country' : key;
  return `
    <div class="field ${key === 'accountLink' || key === 'note' ? 'field-full' : ''}">
      <label class="field-label" for="field-${esc(name)}"><span>${esc(fieldLabel(def))}${def.required ? '<span class="req">*</span>' : ''}</span></label>
      <div class="input-wrap ${isSecret ? 'has-toggle' : ''}">
        <input class="field-input" id="field-${esc(name)}" data-field="${esc(name)}" type="${type}" value="${esc(value)}" placeholder="${esc(t(def.placeholder || ''))}" spellcheck="false" autocomplete="off">
        ${isSecret ? `<button class="pw-toggle" type="button" data-toggle-secret="${esc(name)}" title="${esc(revealed ? t('Скрыть') : t('Показать'))}">${icon(revealed ? 'eye-off' : 'eye', 15)}</button>` : ''}
      </div>
    </div>`;
}

function renderAccountModalHtml() {
  const form = state.accountForm;
  const isEdit = form.mode === 'edit';
  const defsByKey = Object.fromEntries(state.fieldDefs.map((def) => [def.key, def]));
  const extraCountry = { key: 'country', label: 'Страна', secret: false, placeholder: 'Например, Canada' };
  const sections = state.fieldGroups.map((group) => {
    const order = FORM_FIELD_ORDER[group.id] || [];
    const defs = order.map((key) => (key === 'country' ? extraCountry : defsByKey[key])).filter(Boolean).filter((def) => !HIDDEN_FORM_FIELDS.has(def.key));
    if (!defs.length) return '';
    const fieldsHtml = defs.map((def) => buildFieldHtml(def, form.values[def.key] || '', form)).join('');
    return `
      <section class="form-section">
        <div class="form-section-head">
          <div class="form-section-title">${esc(t(group.label))}</div>
          ${group.id === 'guard' && isEdit ? `<button class="btn btn-xs btn-secondary form-section-action" type="button" data-modal-action="load-mafile">${icon('upload', 13)} ${esc(t('Загрузить .maFile'))}</button>` : ''}
        </div>
        <div class="form-grid">${fieldsHtml}</div>
      </section>`;
  }).join('');

  return `
    <div class="modal-backdrop" data-modal-backdrop>
      <div class="modal modal-lg" role="dialog" aria-modal="true" aria-labelledby="account-modal-title">
        <div class="modal-head">
          <div class="modal-head-main">
            <div class="modal-title" id="account-modal-title">${isEdit ? esc(t('Редактирование аккаунта')) : esc(t('Новый аккаунт'))}</div>
          </div>
          <button class="modal-close" type="button" data-modal-action="close" title="${esc(t('Закрыть'))}" ${form.saving ? 'disabled' : ''}>${icon('x', 18)}</button>
        </div>
        <div class="modal-body">
          <div class="form-error ${form.error ? '' : 'hidden'}" data-form-error>${icon('alert-triangle', 16)}<span>${esc(form.error || '')}</span></div>
          <form id="account-form" autocomplete="off" novalidate>
            ${sections}
            <section class="form-section">
              <div class="form-section-head"><div class="form-section-title">${esc(t('Заметка'))}</div></div>
              <div class="form-grid">
                <div class="field field-full">
                  <label class="field-label" for="field-note"><span>${esc(t('Заметка'))}</span></label>
                  <textarea class="field-input" id="field-note" data-field="note" rows="2" spellcheck="false">${esc(form.values.note || '')}</textarea>
                </div>
              </div>
            </section>
            <button type="submit" class="hidden" tabindex="-1" aria-hidden="true"></button>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn btn-secondary" type="button" data-modal-action="close" ${form.saving ? 'disabled' : ''}>${esc(t('Отмена'))}</button>
          <button class="btn btn-primary" type="button" data-modal-action="save" ${form.saving ? 'disabled' : ''}>
            ${form.saving ? icon('refresh', 16, 'spin') : icon(isEdit ? 'check' : 'plus', 16)}
            ${form.saving ? esc(t('Сохраняем…')) : isEdit ? esc(t('Сохранить изменения')) : esc(t('Добавить аккаунт'))}
          </button>
        </div>
      </div>
    </div>`;
}

const CUSTOMIZE_TABS = [
  { id: "general", label: "Общие", icon: "settings" },
  { id: "vac", label: "VAC", icon: "alert-triangle" },
  { id: "security", label: "Безопасность", icon: "shield" },
  { id: "country", label: "Страна", icon: "globe" },
  { id: "actions", label: "Действия", icon: "login" },
  { id: "columns", label: "Колонки", icon: "columns" },
];

const CUSTOMIZE_COLOR_FALLBACKS = {
  accountNameColor: "#121725",
  accountLoginColor: "#8590a2",
  securityGuardColor: "#16753a",
  securitySdaColor: "#5b3fd0",
  securityTwofaColor: "#2456b8",
  securityNoneColor: "#8590a2",
  vacColor: "#e5484d",
  vacCleanColor: "#16a34a",
  countryCodeColor: "#4b5565",
  actionsColor: "#f48120",
  sourceColor: "#4b5565",
  tableHeaderColor: "#8590a2",
};

function customizeRow(label, desc, controlHtml) {
  return `<div class="customize-row">
    <div class="customize-info">
      <div class="setting-title">${esc(t(label))}</div>
      ${desc ? `<div class="setting-desc">${esc(t(desc))}</div>` : ""}
    </div>
    <div class="customize-control">${controlHtml}</div>
  </div>`;
}

function customizeToggleRow(key, label, desc = "") {
  const cfg = customizeOf(state.settings);
  const on = Boolean(cfg[key]);
  return customizeRow(label, desc, `<button class="toggle ${on ? "on" : ""}" type="button" role="switch" aria-checked="${on}" aria-label="${esc(t(label))}" data-customize-toggle="${esc(key)}"></button>`);
}

function displayToggleRow(key, label, desc = "", defaultOn = true) {
  const settings = state.settings || {};
  const on = settings[key] === undefined ? defaultOn : Boolean(settings[key]);
  return customizeRow(label, desc, `<button class="toggle ${on ? "on" : ""}" type="button" role="switch" aria-checked="${on}" aria-label="${esc(t(label))}" data-display-toggle="${esc(key)}"></button>`);
}

function customizeColorRow(key, label, desc = "") {
  const cfg = customizeOf(state.settings);
  const value = cfg[key] || "";
  const fallback = CUSTOMIZE_COLOR_FALLBACKS[key] || "#3b82f6";
  const trigger = colorTriggerHtml({ field: key, value: value || fallback, fallback, triggerLabel: value ? t("Свой цвет") : t("По умолчанию"), label: t(label) });
  const reset = value
    ? `<button class="icon-btn icon-btn-sm customize-color-reset" type="button" data-color-reset="${esc(key)}" title="${esc(t("Сбросить цвет"))}" aria-label="${esc(t("Сбросить цвет"))}">${icon("rotate-ccw", 14)}</button>`
    : "";
  return customizeRow(label, desc, `<div class="customize-color-control">${trigger}${reset}</div>`);
}

function customizeSegmentRow(label, desc, attr, value, options) {
  const buttons = options.map(([val, text]) => `<button class="seg-btn ${String(value) === String(val) ? "active" : ""}" type="button" ${attr}="${esc(val)}">${esc(t(text))}</button>`).join("");
  return customizeRow(label, desc, `<div class="segmented" role="group" aria-label="${esc(t(label))}">${buttons}</div>`);
}

function customizeSectionLabel(text) {
  return `<div class="customize-section-label">${esc(t(text))}</div>`;
}

const VAC_PART_LABELS = {
  icon: 'Иконка',
  label: 'Текст статуса',
  date: 'Дата',
  days: 'Дни',
  break: 'Перенос строки',
};

function customizeTextRow(key, label, desc = '', placeholder = '') {
  const cfg = customizeOf(state.settings);
  return customizeRow(label, desc, `<input class="field-input customize-text-input" type="text" maxlength="24" data-customize-text="${esc(key)}" value="${esc(cfg[key] || '')}" placeholder="${esc(placeholder || '')}" spellcheck="false" autocomplete="off" aria-label="${esc(t(label))}">`);
}

function vacPartsListHtml(cfg) {
  const order = Array.isArray(cfg.vacPartOrder) ? cfg.vacPartOrder : [];
  const rows = order.map((token, index) => `
    <div class="customize-sort-item ${token === 'break' ? 'is-break' : ''}" data-sort-id="${esc(token)}">
      <span class="drag-handle" data-drag-handle title="${esc(t('Перетащите, чтобы изменить порядок'))}" aria-hidden="true">${icon('more', 15)}</span>
      <span class="customize-sort-label">${esc(t(VAC_PART_LABELS[token] || token))}</span>
      ${token === 'break' ? `<button class="icon-btn icon-btn-sm customize-sort-remove" type="button" data-vac-break-remove="${index}" title="${esc(t('Убрать перенос'))}" aria-label="${esc(t('Убрать перенос'))}">${icon('x', 13)}</button>` : ''}
    </div>`).join('');
  return `<div class="customize-sortable" data-sortable="vac-parts">${rows}</div>
    <div class="customize-sort-actions"><button class="btn btn-xs btn-secondary" type="button" data-vac-break-add>${icon('plus', 13)} ${esc(t('Добавить перенос строки'))}</button></div>`;
}

function dateSeparatorRow(cfg) {
  const current = cfg.vacDateSeparator || ".";
  const presets = [["."], ["/"], ["-"], [" "], ["·"]].map(([sep]) => `
    <button class="seg-btn date-sep-btn ${current === sep ? "active" : ""}" type="button" data-date-separator="${esc(sep)}" title="${esc(sep === " " ? t("Пробел") : sep)}">${esc(sep === " " ? "␣" : sep)}</button>`).join("");
  return customizeRow("Разделитель даты", "Точка, слэш, дефис, пробел или свой разделитель", `<div class="date-sep-control">
    <div class="segmented" role="group" aria-label="${esc(t("Разделитель даты"))}">${presets}</div>
    <input class="field-input customize-sep-input" type="text" maxlength="3" data-customize-text="vacDateSeparator" value="${esc(current)}" aria-label="${esc(t("Свой разделитель"))}" title="${esc(t("Свой разделитель"))}">
  </div>`);
}

function renderCustomizePane(ctx, tab) {
  const settings = ctx.state.settings || {};
  const cfg = customizeOf(settings);
  if (tab === "vac") {
    return [
      customizeSegmentRow("VAC в списке", "Показывать только баны, все статусы или скрыть колонку", "data-vac-display", settings.vacDisplay || "live", [["live", "Только баны"], ["all", "Все статусы"], ["off", "Скрыть"]]),
      customizeToggleRow("vacIcon", "Иконка на плашке", "Значок предупреждения у банов и щит у чистых статусов"),
      customizeToggleRow("vacShowLabel", "Текст статуса", "Подпись VAC Live / VAC Ban (можно скрыть, оставив только иконку и дату)"),
      customizeToggleRow("vacShowDate", "Показывать дату", "Дата окончания бана или дата проверки"),
      customizeToggleRow("vacShowDays", "Показывать сколько дней осталось", "Например: осталось 30 дн."),
      customizeTextRow("vacLiveText", "Текст VAC Live", "Своя подпись для VAC Live; пусто — стандартная", "VAC Live"),
      customizeTextRow("vacBanText", "Текст VAC Ban", "Своя подпись для VAC Ban; пусто — стандартная", "VAC Ban"),
      customizeSectionLabel("Дата и дни"),
      customizeSegmentRow("Порядок даты", "День-месяц-год, месяц-день-год или год-месяц-день", "data-date-order", cfg.vacDateOrder || "dmy", [["dmy", "ДД.ММ.ГГГГ"], ["mdy", "ММ/ДД/ГГГГ"], ["ymd", "ГГГГ-ММ-ДД"]]),
      dateSeparatorRow(cfg),
      customizeSegmentRow("Формат дней", "Компактный вид (1d 1h 50m) или полностью (1 day 1 hour 50 minutes)", "data-days-style", cfg.vacDaysStyle || "left", [["left", "осталось 3 дн."], ["compact", "1d 1h 50m"], ["full", "1 day 1 hour 50 minutes"]]),
      customizeSectionLabel("Порядок частей плашки"),
      `<div class="customize-hint">${esc(t('Перетаскивайте части за ручку или за текст, чтобы менять их порядок и переносить дату с текстом на другую строку.'))}</div>`,
      vacPartsListHtml(cfg),
      customizeColorRow("vacColor", "Цвет банов", "VAC Live и VAC Ban"),
      customizeColorRow("vacCleanColor", "Цвет чистых статусов", "Зелёные плашки в режиме «Все статусы»"),
    ].join("");
  }
  if (tab === "security") {
    return [
      customizeToggleRow("securityIcons", "Иконки", "Щит у Guard и «Нет Guard»"),
      customizeToggleRow("securityLabels", "Подписи", "Текст Guard / SDA / 2FA"),
      customizeColorRow("securityGuardColor", "Цвет Guard"),
      customizeColorRow("securitySdaColor", "Цвет SDA"),
      customizeColorRow("securityTwofaColor", "Цвет 2FA"),
      customizeColorRow("securityNoneColor", "Цвет «Нет Guard»"),
    ].join("");
  }
  if (tab === "country") {
    return [
      customizeSegmentRow("Флаг страны", "Где показывать флаг и код страны: отдельным столбцом или внутри строки аккаунта", "data-flag-placement", cfg.flagPlacement || "column", [["column", "Отдельный столбец"], ["under-avatar", "Под аватаром"], ["before-name", "Перед ником"], ["after-name", "После ника"], ["hidden", "Скрыть"]]),
      customizeSegmentRow("Страна в списке", "Флаг, буквенный код или полное название", "data-country-display", settings.countryDisplay || "flag-code", [["flag-code", "Флаг + код"], ["code", "Код"], ["flag", "Флаг"], ["name", "Название"]]),
      customizeColorRow("countryCodeColor", "Цвет кода и названия", "Текст ISO-кода или названия страны"),
      customizeToggleRow("flagGloss", "Глянец и рамка флага", "Блик и обводка как на кнопке"),
    ].join("");
  }
  if (tab === "actions") {
    return [
      customizeSegmentRow("Кнопка входа", "Что показывать на кнопке «Войти»", "data-actions-style", cfg.actionsStyle || "both", [["both", "Иконка + текст"], ["icon", "Только иконка"], ["text", "Только текст"]]),
      customizeColorRow("actionsColor", "Цвет кнопки входа", "Индивидуальный цвет кнопки «Войти»"),
    ].join("");
  }
  if (tab === "columns") {
    const active = new Set(settings.visibleColumns || []);
    const rows = columnOrderOf(settings).map((key) => {
      const column = COLUMN_DEFS.find((item) => item.key === key);
      if (!column) return '';
      return `
        <div class="column-row" data-col-row="${esc(key)}">
          <div class="column-row-info"><div class="setting-title">${esc(t(column.label))}</div></div>
          <button class="toggle ${active.has(key) ? 'on' : ''}" type="button" role="switch" aria-checked="${active.has(key)}" aria-label="${esc(t(column.label))}" data-column-toggle="${key}"></button>
        </div>`;
    }).join("");
    return `
      <div class="column-list">${rows}</div>
      <div class="customize-hint">${esc(t('Порядок столбцов меняется перетаскиванием заголовков в таблице: схватите заголовок за текст и перетащите на нужное место.'))}</div>
      <div class="column-hint">${esc(t('Ширину столбцов можно менять перетаскиванием разделителей в шапке таблицы. Двойной клик возвращает автоширину.'))}</div>`;
  }
  return [
    customizeSectionLabel("Строки"),
    displayToggleRow("showAvatars", "Показывать аватары", "Скрыть аватарки, оставить только ники и логины"),
    displayToggleRow("showLogin", "Показывать логин под ником", "Компактнее: только отображаемое имя"),
    displayToggleRow("compactRows", "Компактные строки", "Меньше высоты строки и размера аватара"),
    customizeColorRow("accountNameColor", "Цвет имени"),
    customizeColorRow("accountLoginColor", "Цвет логина"),
    customizeSectionLabel("Таблица"),
    customizeToggleRow("tableStickyToolbar", "Закреплять панель аккаунтов", "Панель с фильтрами и поиском остаётся сверху при прокрутке"),
    customizeToggleRow("tableStickyHeader", "Закреплять шапку таблицы", "Заголовки столбцов остаются сверху при прокрутке"),
    customizeToggleRow("tableStriped", "Полосатые строки", "Чередование фона строк"),
    customizeToggleRow("tableRowLines", "Разделители строк", "Горизонтальные линии между строками"),
    customizeColorRow("tableHeaderColor", "Цвет заголовков столбцов"),
    customizeColorRow("sourceColor", "Цвет источника", "Подпись источника в столбце «Источник»"),
  ].join("");
}

function renderColumnsModalHtml() {
  const settings = state.settings || {};
  const tabs = CUSTOMIZE_TABS.map((tab) => {
    const active = state.customizeTab === tab.id;
    return `<button class="customize-tab ${active ? "active" : ""}" type="button" role="tab" aria-selected="${active}" data-customize-tab="${tab.id}">${icon(tab.icon, 15)}<span>${esc(t(tab.label))}</span></button>`;
  }).join("");
  const hasWidths = Object.keys(settings.columnWidths || {}).length > 0;
  return `
    <div class="modal-backdrop" data-modal-backdrop>
      <div class="modal modal-lg customize-modal" role="dialog" aria-modal="true" aria-labelledby="columns-modal-title">
        <div class="modal-head">
          <div class="modal-head-main">
            <div class="modal-title" id="columns-modal-title">${esc(t("Кастомизация интерфейса"))}</div>
          </div>
          <button class="modal-close" type="button" data-modal-action="close-columns" title="${esc(t("Закрыть"))}" aria-label="${esc(t("Закрыть"))}">${icon("x", 18)}</button>
        </div>
        <div class="modal-body customize-body">
          <div class="customize-tabs" role="tablist" aria-label="${esc(t("Кастомизация интерфейса"))}">${tabs}</div>
          <div class="customize-pane" role="tabpanel">${renderCustomizePane(ctx, state.customizeTab)}</div>
        </div>
        <div class="customize-preview-bar" data-customize-preview>
          <span class="customize-preview-label">${esc(t("Предпросмотр"))}</span>
          <div class="customize-preview-content">${customizePreviewHtml(settings, state.customizeTab)}</div>
        </div>
        <div class="modal-foot customize-foot">
          <button class="btn btn-sm btn-ghost" type="button" data-modal-action="reset-customize">${esc(t("Сбросить оформление"))}</button>
          <span class="modal-foot-spacer"></span>
          <button class="btn btn-sm btn-secondary" type="button" data-modal-action="reset-column-widths" ${hasWidths ? "" : "disabled"}>${esc(t("Сбросить ширины"))}</button>
          <button class="btn btn-sm btn-primary" type="button" data-modal-action="close-columns">${esc(t("Готово"))}</button>
        </div>
      </div>
    </div>`;
}

function renderFilterModalHtml() {
  const form = state.filterForm;
  const typeOptions = FILTER_TYPES.map((type) => ({ value: type, label: t(FILTER_TYPE_LABELS[type]) }));
  const namePlaceholder = form.type === 'custom' ? t('Название списка') : t(filterLabel({ type: form.type, name: '' }));
  return `
    <div class="modal-backdrop" data-modal-backdrop>
      <div class="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby="filter-modal-title">
        <div class="modal-head">
          <div class="modal-head-main"><div class="modal-title" id="filter-modal-title">${esc(t('Новый фильтр'))}</div></div>
          <button class="modal-close" type="button" data-modal-action="close-filter" title="${esc(t('Закрыть'))}">${icon('x', 18)}</button>
        </div>
        <div class="modal-body">
          <div class="form-error ${form.error ? '' : 'hidden'}" data-form-error>${icon('alert-triangle', 16)}<span>${esc(form.error || '')}</span></div>
          <div class="form-grid">
            <div class="field field-full">
              <label class="field-label" for="filter-type"><span>${esc(t('Тип фильтра'))}</span></label>
              ${selectTriggerHtml({ id: 'filter-type', key: 'filter-type', value: form.type, options: typeOptions, label: t('Тип фильтра'), className: 'select-block-trigger' })}
            </div>
            <div class="field field-full">
              <label class="field-label" for="filter-name"><span>${esc(t('Название (необязательно)'))}</span></label>
              <input class="field-input" id="filter-name" data-filter-name type="text" maxlength="48" value="${esc(form.name)}" placeholder="${esc(namePlaceholder)}" autocomplete="off" spellcheck="false">
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-secondary" type="button" data-modal-action="close-filter">${esc(t('Отмена'))}</button>
          <button class="btn btn-primary" type="button" data-modal-action="save-filter">${icon('plus', 16)} ${esc(t('Добавить фильтр'))}</button>
        </div>
      </div>
    </div>`;
}

function renderModalRoot() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  bindModalEvents(root);
  if (state.confirm) { renderConfirmInto(root); return; }
  if (state.accountForm) { root.innerHTML = renderAccountModalHtml(); bindModalEvents(root); return; }
  if (state.columnsModal) { root.innerHTML = renderColumnsModalHtml(); bindModalEvents(root); bindCustomizeSortables(root); return; }
  if (state.filterForm) { root.innerHTML = renderFilterModalHtml(); bindModalEvents(root); return; }
  root.innerHTML = '';
}

function bindCustomizeSortables(root) {
  const partsHost = root.querySelector('[data-sortable="vac-parts"]');
  if (partsHost) {
    enableSortable(partsHost, {
      handleSelector: '[data-drag-handle], .customize-sort-label',
      onReorder: (order) => patchCustomize({ vacPartOrder: order }),
    });
  }
}

function renderAccountModal() {
  renderModalRoot();
}

function bindModalEvents(root) {
  if (root.dataset.bound === '1') return;
  root.dataset.bound = '1';
  root.addEventListener('click', onModalRootClick);
  root.addEventListener('submit', (event) => {
    if (event.target.id === 'account-form') { event.preventDefault(); submitAccountForm(); }
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches?.('input[data-field]') && state.accountForm && !state.confirm) {
      event.preventDefault();
      submitAccountForm();
    } else if (event.key === 'Enter' && event.target.matches?.('input[data-filter-name]') && state.filterForm) {
      event.preventDefault();
      submitFilterForm();
    } else if (event.key === 'Enter' && event.target.matches?.('input[data-customize-text]') && state.columnsModal) {
      event.preventDefault();
      event.target.blur();
    }
  });
  root.addEventListener('input', (event) => {
    if (state.filterForm && event.target.matches('[data-filter-name]')) state.filterForm.name = event.target.value;
  });
  root.addEventListener('change', (event) => {
    // Нативные <select> заменены собственным выпадающим меню; выбор обрабатывается в openSelectMenu.
    if (state.columnsModal && event.target.matches?.('[data-customize-text]')) {
      const key = event.target.dataset.customizeText;
      if (key === 'vacLiveText' || key === 'vacBanText') {
        patchCustomize({ [key]: String(event.target.value || '').trim().slice(0, 24) });
      } else if (key === 'vacDateSeparator') {
        const raw = String(event.target.value || '').replace(/[\u0000-\u001f]/g, '').slice(0, 3);
        patchCustomize({ vacDateSeparator: raw || '.' });
      }
    }
  });
}

function onModalRootClick(event) {
  if (state.confirm) {
    const actionBtn = event.target.closest('[data-confirm-action]');
    if (actionBtn) {
      if (actionBtn.dataset.confirmAction === 'cancel' && !state.confirm.busy) closeConfirm();
      if (actionBtn.dataset.confirmAction === 'ok') runConfirm();
      return;
    }
    if (event.target.matches('[data-confirm-backdrop]') && !state.confirm?.busy) closeConfirm();
    return;
  }
  const root = document.getElementById('modal-root');
  if (!root) return;

  if (state.columnsModal) {
    const tabBtn = event.target.closest('[data-customize-tab]');
    if (tabBtn) {
      closeColorPicker();
      closeSelectMenu();
      const nextTab = tabBtn.dataset.customizeTab;
      state.customizeTab = CUSTOMIZE_TABS.some((tab) => tab.id === nextTab) ? nextTab : 'general';
      renderModalRoot();
      return;
    }
    const displayBtn = event.target.closest('[data-display-toggle]');
    if (displayBtn) { toggleDisplaySetting(displayBtn.dataset.displayToggle); return; }
    const colBtn = event.target.closest('[data-column-toggle]');
    if (colBtn) { toggleColumn(colBtn.dataset.columnToggle); return; }
    const customToggle = event.target.closest('[data-customize-toggle]');
    if (customToggle) { toggleCustomize(customToggle.dataset.customizeToggle); return; }
    const flagPlacementBtn = event.target.closest('[data-flag-placement]');
    if (flagPlacementBtn) { patchCustomize({ flagPlacement: flagPlacementBtn.dataset.flagPlacement }); return; }
    const dateOrderBtn = event.target.closest('[data-date-order]');
    if (dateOrderBtn) { patchCustomize({ vacDateOrder: dateOrderBtn.dataset.dateOrder }); return; }
    const dateSepBtn = event.target.closest('[data-date-separator]');
    if (dateSepBtn) { patchCustomize({ vacDateSeparator: dateSepBtn.dataset.dateSeparator || '.' }); return; }
    const daysStyleBtn = event.target.closest('[data-days-style]');
    if (daysStyleBtn) { patchCustomize({ vacDaysStyle: daysStyleBtn.dataset.daysStyle }); return; }
    const breakAdd = event.target.closest('[data-vac-break-add]');
    if (breakAdd) {
      const cfg = customizeOf(state.settings);
      patchCustomize({ vacPartOrder: [...cfg.vacPartOrder, 'break'] });
      return;
    }
    const breakRemove = event.target.closest('[data-vac-break-remove]');
    if (breakRemove) {
      const cfg = customizeOf(state.settings);
      const index = Number(breakRemove.dataset.vacBreakRemove);
      patchCustomize({ vacPartOrder: cfg.vacPartOrder.filter((_, i) => i !== index) });
      return;
    }
    const vacBtn = event.target.closest('[data-vac-display]');
    if (vacBtn) { setModalSetting({ vacDisplay: vacBtn.dataset.vacDisplay }); return; }
    const countryBtn = event.target.closest('[data-country-display]');
    if (countryBtn) { setModalSetting({ countryDisplay: countryBtn.dataset.countryDisplay }); return; }
    const actionsBtn = event.target.closest('[data-actions-style]');
    if (actionsBtn) { patchCustomize({ actionsStyle: actionsBtn.dataset.actionsStyle, __rerender: true }); return; }
    const colorBtn = event.target.closest('[data-color-trigger]');
    if (colorBtn) { openCustomizeColor(colorBtn); return; }
    const colorReset = event.target.closest('[data-color-reset]');
    if (colorReset) { patchCustomize({ [colorReset.dataset.colorReset]: '' }); return; }
    if (event.target.closest('[data-modal-action="reset-customize"]')) { resetCustomize(); return; }
    if (event.target.closest('[data-modal-action="reset-column-widths"]')) { resetColumnWidths(); return; }
    if (event.target.closest('[data-modal-action="close-columns"]') || event.target.matches('[data-modal-backdrop]')) closeColumnsModal();
    return;
  }
  if (state.filterForm) {
    const typeTrigger = event.target.closest('[data-select-trigger="filter-type"]');
    if (typeTrigger) {
      const typeOptions = FILTER_TYPES.map((type) => ({ value: type, label: t(FILTER_TYPE_LABELS[type]) }));
      openSelectMenu(typeTrigger, {
        options: typeOptions,
        value: state.filterForm.type,
        onSelect: (value) => {
          state.filterForm.type = value;
          updateSelectTrigger(typeTrigger, value, typeOptions);
          const nameInput = root.querySelector('[data-filter-name]');
          if (nameInput) nameInput.placeholder = value === 'custom' ? t('Название списка') : t(FILTER_TYPE_LABELS[value] || '');
        },
      });
      return;
    }
    if (event.target.closest('[data-modal-action="close-filter"]') || event.target.matches('[data-modal-backdrop]')) closeFilterModal();
    else if (event.target.closest('[data-modal-action="save-filter"]')) submitFilterForm();
    return;
  }

  const actionBtn = event.target.closest('[data-modal-action]');
  if (actionBtn) {
    const action = actionBtn.dataset.modalAction;
    if (action === 'close') closeAccountModal();
    else if (action === 'save') submitAccountForm();
    else if (action === 'load-mafile') {
      if (state.accountForm?.mode === 'edit' && state.accountForm.id) {
        collectFormValues();
        loadMaFile(state.accountForm.id);
      }
    }
    return;
  }
  const toggle = event.target.closest('[data-toggle-secret]');
  if (toggle) {
    const key = toggle.dataset.toggleSecret;
    const form = state.accountForm;
    if (!form) return;
    const input = root.querySelector(`[data-field="${CSS.escape(key)}"]`);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    if (show) form.revealed.add(key); else form.revealed.delete(key);
    toggle.innerHTML = icon(show ? 'eye-off' : 'eye', 15);
    toggle.title = show ? t('Скрыть') : t('Показать');
    return;
  }
  if (event.target.matches('[data-modal-backdrop]') && state.accountForm && !state.accountForm.saving) closeAccountModal();
}

async function toggleColumn(key) {
  const current = Array.isArray(state.settings.visibleColumns) ? state.settings.visibleColumns : [];
  const set = new Set(current);
  if (set.has(key)) set.delete(key); else set.add(key);
  const next = COLUMN_DEFS.map((column) => column.key).filter((columnKey) => set.has(columnKey));
  state.settings = { ...state.settings, visibleColumns: next };
  renderModalRoot();
  await setSetting({ visibleColumns: next });
}

async function toggleDisplaySetting(key) {
  const defaults = { showAvatars: true, showLogin: true, compactRows: false };
  const current = state.settings[key] === undefined ? defaults[key] : Boolean(state.settings[key]);
  const next = !current;
  state.settings = { ...state.settings, [key]: next };
  renderModalRoot();
  await setSetting({ [key]: next });
}

async function patchCustomize(patch) {
  const cleaned = { ...patch };
  delete cleaned.__rerender;
  const customize = { ...customizeOf(state.settings), ...cleaned };
  state.settings = { ...state.settings, customize };
  if (state.columnsModal) renderModalRoot();
  await setSetting({ customize });
}

async function toggleCustomize(key) {
  const cfg = customizeOf(state.settings);
  await patchCustomize({ [key]: !cfg[key] });
}

async function setModalSetting(patch) {
  state.settings = { ...state.settings, ...patch };
  renderModalRoot();
  await setSetting(patch);
}

function openCustomizeColor(trigger) {
  const key = trigger.dataset.colorTrigger;
  const fallback = CUSTOMIZE_COLOR_FALLBACKS[key] || '#3b82f6';
  const cfg = customizeOf(state.settings);
  openColorPicker(trigger, {
    value: cfg[key] || fallback,
    label: t('Выбор цвета'),
    closeLabel: t('Готово'),
    onChange: (hex) => patchCustomize({ [key]: hex }),
  });
}

async function resetCustomize() {
  const patch = {
    customize: { ...DEFAULT_CUSTOMIZE },
    showAvatars: true,
    showLogin: true,
    compactRows: false,
    vacDisplay: 'live',
    countryDisplay: 'flag-code',
    columnOrder: COLUMN_DEFS.map((column) => column.key),
  };
  state.settings = { ...state.settings, ...patch, customize: { ...DEFAULT_CUSTOMIZE } };
  closeColorPicker();
  renderModalRoot();
  await setSetting(patch);
}

async function resetColumnWidths() {
  state.settings = { ...state.settings, columnWidths: {} };
  renderModalRoot();
  await setSetting({ columnWidths: {} });
}

async function submitFilterForm() {
  const form = state.filterForm;
  if (!form || form.saving) return;
  const nameInput = document.querySelector('#modal-root [data-filter-name]');
  if (nameInput) form.name = nameInput.value;
  if (!FILTER_TYPES.includes(form.type)) { form.error = t('Неизвестный тип фильтра'); renderModalRoot(); return; }
  const filters = Array.isArray(state.settings.accountFilters) ? state.settings.accountFilters : [];
  const id = (crypto.randomUUID ? crypto.randomUUID() : `f-${Date.now()}`);
  const entry = { id, type: form.type, name: String(form.name || '').trim().slice(0, 48) };
  if (form.type === 'custom') entry.accountIds = form.accountId ? [form.accountId] : [];
  const next = [...filters, entry];
  state.filterForm.saving = true;
  const ok = await setSetting({ accountFilters: next });
  state.filterForm = null;
  if (ok) {
    setFilterId(id);
    if (state.route === 'accounts') views.accounts.update(ctx);
  }
  renderModalRoot();
}

async function submitAccountForm() {
  const form = state.accountForm;
  if (!form || form.saving) return;
  collectFormValues();
  form.values.login = (form.values.login || '').trim();
  if (!form.values.login) {
    form.error = t('Укажите логин Steam — это обязательное поле.');
    renderAccountModal();
    return;
  }
  form.saving = true;
  form.error = '';
  renderAccountModal();
  try {
    let result;
    if (form.mode === 'edit') {
      const patch = { ...form.values, mfa: form.originalMfa, extra: form.originalExtra };
      result = await api.accounts.update(form.id, patch);
      toast(t('Аккаунт сохранён'), 'success');
      state.accountForm = null;
      if (state.detailId === form.id) refreshDetail();
    } else {
      result = await api.accounts.create(form.values);
      toast(t('Аккаунт добавлен'), 'success');
      state.accountForm = null;
    }
    renderModalRoot();
    if (form.mode === 'create' && result) setTimeout(() => openDetail(result.id), 60);
  } catch (err) {
    form.saving = false;
    form.error = cleanError(err);
    renderAccountModal();
  }
}

/* -------------------------------------------------------------------------- */
/*  Подтверждение удаления                                                    */
/* -------------------------------------------------------------------------- */

function confirmDelete(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  if (!list.length) return;
  hideRowMenu();
  const account = list.length === 1 ? state.accounts.find((item) => item.id === list[0]) : null;
  state.confirm = {
    mode: 'delete',
    ids: list,
    account,
    title: list.length === 1 ? t('Удалить аккаунт?') : t('Удалить {n} аккаунтов?', { n: list.length }),
    text: list.length === 1
      ? t('Аккаунт, его пароль, Steam Guard и данные maFile будут удалены из хранилища приложения. Файлы на диске и резервные копии Steam останутся нетронутыми. Это действие нельзя отменить.')
      : t('Выбранные аккаунты и их данные Steam Guard будут удалены из хранилища приложения. Файлы на диске и резервные копии Steam останутся нетронутыми. Это действие нельзя отменить.'),
    confirmLabel: list.length === 1 ? t('Удалить аккаунт') : t('Удалить аккаунты'),
    busy: false,
    error: '',
  };
  renderModalRoot();
}

function confirmClearAll() {
  const ids = state.accounts.map((account) => account.id);
  if (!ids.length) return;
  const n = ids.length;
  state.confirm = {
    mode: 'clear',
    ids,
    account: null,
    title: t('Удалить все аккаунты?'),
    text: getLang() === 'en'
      ? `All ${n} ${n === 1 ? 'account' : 'accounts'} will be deleted, including passwords, Steam Guard and maFile data. App settings, Steam backups and files on disk will stay. This action cannot be undone.`
      : `Будут удалены все ${n} ${tp(n, 'аккаунт', 'аккаунта', 'аккаунтов', 'account', 'accounts')}, включая пароли, Steam Guard и maFile-данные. Настройки приложения, резервные копии Steam и файлы на диске останутся. Это действие нельзя отменить.`,
    confirmLabel: t('Удалить все аккаунты'),
    busy: false,
    error: '',
  };
  renderModalRoot();
}

function closeConfirm() {
  if (state.confirm?.busy) return;
  state.confirm = null;
  renderModalRoot();
}

async function runConfirm() {
  const confirm = state.confirm;
  if (!confirm || confirm.busy) return;
  confirm.busy = true;
  confirm.error = '';
  renderConfirmInto(document.getElementById('modal-root'));
  try {
    const res = await api.accounts.remove(confirm.ids);
    const removed = res?.removed ?? confirm.ids.length;
    state.confirm = null;
    state.selection.clear();
    renderModalRoot();
    toast(confirm.mode === 'clear' ? t('Все аккаунты удалены') : `${t('Удалено')}: ${removed}`, 'success');
    if (state.detailId && confirm.ids.includes(state.detailId)) closeDetail();
    refreshSteamStatus(true);
  } catch (err) {
    confirm.busy = false;
    confirm.error = cleanError(err);
    renderConfirmInto(document.getElementById('modal-root'));
  }
}

function renderConfirmInto(root) {
  const c = state.confirm;
  const accountHtml = c.account ? `
    <div class="confirm-account">
      ${avatarHtml(c.account, 'sm')}
      <div style="min-width:0">
        <div class="confirm-account-name">${esc(c.account.persona)}</div>
        <div class="confirm-account-login">${esc(c.account.login)}</div>
      </div>
    </div>` : '';
  root.innerHTML = `
    <div class="modal-backdrop" data-confirm-backdrop>
      <div class="modal modal-sm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div class="confirm-body">
          <div class="confirm-icon">${icon('trash', 24)}</div>
          <div class="confirm-title" id="confirm-title">${esc(c.title)}</div>
          <div class="confirm-text">${esc(c.text)}</div>
          ${accountHtml}
          <div class="form-error ${c.error ? '' : 'hidden'}" style="margin-top:14px;text-align:left">${icon('alert-triangle', 16)}<span>${esc(c.error || '')}</span></div>
        </div>
        <div class="confirm-actions">
          <button class="btn btn-secondary" type="button" data-confirm-action="cancel" ${c.busy ? 'disabled' : ''}>${esc(t('Отмена'))}</button>
          <button class="btn btn-danger" type="button" data-confirm-action="ok" ${c.busy ? 'disabled' : ''}>
            ${c.busy ? icon('refresh', 16, 'spin') : icon('trash', 16)}
            ${c.busy ? esc(t('Удаляем…')) : esc(c.confirmLabel)}
          </button>
        </div>
      </div>
    </div>`;
}

/* ========================================================================== */
/*  Контекстное меню аккаунта (правый клик)                                   */
/* ========================================================================== */

function hideRowMenu() {
  const menu = document.getElementById('row-menu');
  if (menu) menu.remove();
  document.getElementById('row-submenu')?.remove();
  if (state.menuOutside) {
    document.removeEventListener('pointerdown', state.menuOutside, true);
    state.menuOutside = null;
  }
}

async function toggleAccountInCustomFilter(accountId, filterId) {
  const filters = Array.isArray(state.settings.accountFilters) ? state.settings.accountFilters : [];
  const next = filters.map((filter) => {
    if (filter.id !== filterId || filter.type !== 'custom') return filter;
    const ids = Array.isArray(filter.accountIds) ? filter.accountIds : [];
    const has = ids.includes(accountId);
    return { ...filter, accountIds: has ? ids.filter((id) => id !== accountId) : [...ids, accountId] };
  });
  await setSetting({ accountFilters: next });
}

function openRowFilterMenu(account, anchorBtn) {
  document.getElementById('row-submenu')?.remove();
  const filters = (state.settings.accountFilters || []).filter((filter) => filter.type === 'custom');
  const rows = filters.length
    ? filters.map((filter) => {
      const active = Array.isArray(filter.accountIds) && filter.accountIds.includes(account.id);
      return `<button class="menu-item ${active ? 'is-checked' : ''}" type="button" role="menuitemcheckbox" aria-checked="${active}" data-filter-toggle="${esc(filter.id)}">${icon(active ? 'check' : 'filter', 15)}<span>${esc(filterLabel(filter))}</span></button>`;
    }).join('')
    : `<div class="menu-empty">${esc(t('Нет своих фильтров'))}</div>`;
  const sub = document.createElement('div');
  sub.className = 'row-menu row-submenu';
  sub.id = 'row-submenu';
  sub.setAttribute('role', 'menu');
  sub.innerHTML = `${rows}<div class="menu-sep"></div>
    <button class="menu-item" type="button" role="menuitem" data-filter-new>${icon('plus', 15)}<span>${esc(t('Новый фильтр…'))}</span></button>`;
  (document.getElementById('menu-root') || document.body).appendChild(sub);

  const mw = 220;
  const mh = sub.offsetHeight;
  const rect = anchorBtn.getBoundingClientRect();
  let x = rect.right + 4;
  let y = rect.top;
  if (x + mw > window.innerWidth - 10) x = Math.max(10, rect.left - mw - 4);
  if (y + mh > window.innerHeight - 10) y = Math.max(10, window.innerHeight - mh - 10);
  sub.style.left = `${x}px`;
  sub.style.top = `${y}px`;
  sub.style.width = `${mw}px`;

  sub.addEventListener('click', async (event) => {
    const toggle = event.target.closest('[data-filter-toggle]');
    if (toggle) {
      const id = toggle.dataset.filterToggle;
      hideRowMenu();
      await toggleAccountInCustomFilter(account.id, id);
      return;
    }
    if (event.target.closest('[data-filter-new]')) {
      hideRowMenu();
      openFilterModal('custom', account.id);
    }
  });
}

function placeSubmenu(sub, anchorBtn, width = 220) {
  const mh = sub.offsetHeight;
  const rect = anchorBtn.getBoundingClientRect();
  let x = rect.right + 4;
  let y = rect.top;
  if (x + width > window.innerWidth - 10) x = Math.max(10, rect.left - width - 4);
  if (y + mh > window.innerHeight - 10) y = Math.max(10, window.innerHeight - mh - 10);
  sub.style.left = `${x}px`;
  sub.style.top = `${y}px`;
  sub.style.width = `${width}px`;
}

async function openAccountInBrowser(accountId) {
  try {
    const detail = await api.accounts.get(accountId);
    const steamId64 = String(detail.steamId64 || '').trim();
    const firstHttp = (value) => String(value || '').trim().split(/[\s,]+/).find((part) => /^https?:\/\//i.test(part)) || '';
    const accountLink = /^https?:\/\//i.test(String(detail.accountLink || '').trim()) ? String(detail.accountLink).trim() : '';
    const links = [accountLink, detail.marketLink, ...String(detail.accountLinks || '').split(/[\s,]+/)]
      .map((value) => String(value || '').trim())
      .filter((value) => /^https?:\/\//i.test(value));
    const steamProfileLink = links.find((url) => /steamcommunity\.com\/(?:profiles|id)\//i.test(url)) || '';
    const browserUrl = accountLink || (steamId64 ? `https://steamcommunity.com/profiles/${steamId64}/` : '') || steamProfileLink || firstHttp(detail.accountLinks) || links[0] || '';
    if (!browserUrl) {
      toast(t('У аккаунта нет ссылки на профиль'), 'error');
      return;
    }
    openExternal(browserUrl);
  } catch (err) {
    toast(cleanError(err), 'error');
  }
}

function openAccountOpenMenu(account, anchorBtn) {
  document.getElementById('row-submenu')?.remove();
  const sub = document.createElement('div');
  sub.className = 'row-menu row-submenu';
  sub.id = 'row-submenu';
  sub.setAttribute('role', 'menu');
  sub.innerHTML = `
    <button class="menu-item" type="button" role="menuitem" data-open-account="browser">${icon('external', 15)}<span>${esc(t('В браузере'))}</span></button>
    <button class="menu-item" type="button" role="menuitem" data-open-account="steam">${icon('login', 15)}<span>${esc(t('Войти в Steam'))}</span></button>`;
  (document.getElementById('menu-root') || document.body).appendChild(sub);
  placeSubmenu(sub, anchorBtn, 200);
  sub.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-open-account]');
    if (!btn) return;
    const mode = btn.dataset.openAccount;
    hideRowMenu();
    // «Войти в Steam» — полноценный вход в аккаунт (переключение Steam с паролем и Guard).
    if (mode === 'steam') switchAccount(account.id);
    else openAccountInBrowser(account.id);
  });
}

function showRowMenu(account, anchor) {
  hideRowMenu();
  const items = [
    { action: 'open', icon: 'user', label: t('Открыть карточку') },
    { action: 'open-account', icon: 'external', label: t('Открыть аккаунт'), submenu: true },
    account.isCurrent && state.steam?.running
      ? { action: 'open', icon: 'check-circle', label: t('Активен') }
      : { action: 'switch', icon: 'login', label: t('Войти в Steam') },
    { action: 'guard', icon: 'shield-check', label: account.guardReady ? t('Показать Steam Guard') : t('Загрузить .maFile') },
    { action: 'edit', icon: 'edit', label: t('Редактировать') },
    { action: 'favorite', icon: account.favorite ? 'star-filled' : 'star', label: account.favorite ? t('Убрать из избранного') : t('В избранное') },
    { action: 'filters', icon: 'filter', label: t('Добавить в фильтр'), submenu: true },
    'sep',
    { action: 'copy-login', icon: 'copy', label: t('Копировать логин') },
    ...(account.hasPassword ? [{ action: 'copy-password', icon: 'key', label: t('Копировать пароль') }] : []),
    { action: 'export', icon: 'download', label: t('Экспорт в TXT') },
    'sep',
    { action: 'delete', icon: 'trash', label: t('Удалить аккаунт'), danger: true },
  ];
  const menu = document.createElement('div');
  menu.className = 'row-menu';
  menu.id = 'row-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = items.map((item) => item === 'sep'
    ? '<div class="menu-sep"></div>'
    : `<button class="menu-item ${item.danger ? 'danger' : ''}" type="button" role="menuitem" data-menu-action="${item.action}">${icon(item.icon, 15)}<span>${esc(item.label)}</span>${item.submenu ? `<span class="menu-arrow">${icon('chevron-right', 14)}</span>` : ''}</button>`).join('');
  (document.getElementById('menu-root') || document.body).appendChild(menu);

  const mw = 228;
  const mh = menu.offsetHeight;
  let x;
  let y;
  if (anchor instanceof Element) {
    const rect = anchor.getBoundingClientRect();
    x = rect.right - mw;
    y = rect.bottom + 6;
  } else {
    x = anchor?.x ?? 0;
    y = (anchor?.y ?? 0) + 4;
  }
  x = Math.max(10, Math.min(x, window.innerWidth - mw - 10));
  if (y + mh > window.innerHeight - 10) y = Math.max(10, (anchor instanceof Element ? anchor.getBoundingClientRect().top : anchor.y) - mh - 6);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  menu.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-menu-action]');
    if (!btn) return;
    const action = btn.dataset.menuAction;
    if (action === 'filters') {
      openRowFilterMenu(account, btn);
      return;
    }
    if (action === 'open-account') {
      openAccountOpenMenu(account, btn);
      return;
    }
    hideRowMenu();
    if (action === 'open' || action === 'guard') openDetail(account.id);
    else if (action === 'switch') switchAccount(account.id);
    else if (action === 'edit') openAccountModal('edit', account.id);
    else if (action === 'favorite') toggleFavorite(account.id);
    else if (action === 'copy-login') copyToClipboard(account.login, t('Логин скопирован'));
    else if (action === 'copy-password') {
      try {
        const detail = await api.accounts.get(account.id);
        if (detail.password) copyToClipboard(detail.password, t('Пароль скопирован'));
        else toast(t('В аккаунте не указан пароль'), 'error');
      } catch (err) { toast(cleanError(err), 'error'); }
    } else if (action === 'export') exportAccounts([account.id], 'txt');
    else if (action === 'delete') confirmDelete([account.id]);
  });

  state.menuOutside = (event) => {
    const sub = document.getElementById('row-submenu');
    if (!menu.contains(event.target) && !(sub && sub.contains(event.target))) hideRowMenu();
  };
  setTimeout(() => document.addEventListener('pointerdown', state.menuOutside, true), 0);
}

/* ========================================================================== */
/*  Command palette                                                           */
/* ========================================================================== */

function buildPaletteItems(query) {
  const q = String(query || '').trim().toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);
  const matches = (text) => tokens.every((token) => text.toLowerCase().includes(token));
  const actions = [
    { id: 'nav-accounts', group: t('Навигация'), icon: 'users', title: t('Аккаунты'), sub: t('Перейти к списку аккаунтов'), run: () => navigate('accounts') },
    { id: 'nav-import', group: t('Навигация'), icon: 'download', title: t('Импорт аккаунтов'), sub: t('Steam, SteamData, maFile, файлы'), run: () => navigate('import') },
    { id: 'nav-nicks', group: t('Навигация'), icon: 'tag', title: t('Ник-генератор'), sub: t('Ники под вайб аватарки — в твоём стиле'), run: () => navigate('nicks') },
    { id: 'nav-settings', group: t('Навигация'), icon: 'settings', title: t('Настройки'), sub: t('Внешний вид, Steam, трей, хранилище'), run: () => navigate('settings') },
    { id: 'act-updates', group: t('Действия'), icon: 'arrow-up-circle', title: t('Проверить обновления'), sub: t('Автообновление через GitHub Releases'), run: () => openUpdateModal() },
    { id: 'act-add', group: t('Действия'), icon: 'plus', title: t('Добавить аккаунт'), sub: t('Создать новую запись вручную'), run: () => openAccountModal('create') },
    { id: 'act-customize', group: t('Действия'), icon: 'sparkle', title: t('Кастомизация интерфейса'), sub: t('Цвета, иконки, даты и оформление столбцов'), run: () => openColumnsModal() },
    { id: 'act-refresh', group: t('Действия'), icon: 'refresh', title: t('Обновить данные из Steam'), sub: t('Профили, аватары, VAC Ban и VAC Live'), run: () => refreshProfiles() },
    { id: 'act-theme', group: t('Действия'), icon: state.resolvedTheme === 'dark' ? 'sun' : 'moon', title: state.resolvedTheme === 'dark' ? t('Светлая тема') : t('Тёмная тема'), sub: t('Переключить оформление приложения'), run: () => changeTheme(state.resolvedTheme === 'dark' ? 'light' : 'dark') },
    ...(state.accounts.length ? [{ id: 'act-export', group: t('Действия'), icon: 'file-text', title: t('Экспортировать все аккаунты'), sub: t('Сохранить 19-полевой TXT-файл'), run: () => exportAccounts(null, 'txt') }] : []),
  ].filter((item) => matches(`${item.title} ${item.sub} ${item.group}`));

  const sortedAccounts = [...state.accounts].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return (Date.parse(b.lastUsedAt || b.updatedAt || 0) || 0) - (Date.parse(a.lastUsedAt || a.updatedAt || 0) || 0);
  });
  const accountItems = sortedAccounts
    .filter((account) => matches(`${account.persona} ${account.login} ${account.email} ${account.steamId64}`))
    .slice(0, q ? 8 : 5)
    .map((account) => ({
      id: `acc-${account.id}`,
      group: t('Аккаунты'),
      icon: null,
      avatar: account,
      title: account.persona || account.login,
      sub: [account.login, account.steamId64].filter(Boolean).join(' · '),
      badge: account.guardReady ? 'Steam Guard' : '',
      run: () => { navigate('accounts'); openDetail(account.id); },
    }));

  const groups = [];
  if (actions.length) groups.push({ label: t('Действия'), items: actions });
  if (accountItems.length) groups.push({ label: t('Аккаунты'), items: accountItems });
  const items = groups.flatMap((group) => group.items.map((item) => ({ ...item, group: group.label })));
  return { groups, items };
}

function openPalette() {
  hideRowMenu();
  state.palette.open = true;
  state.palette.query = '';
  state.palette.index = 0;
  const root = document.getElementById('palette-root');
  root.innerHTML = `
    <div class="palette-backdrop" data-palette-backdrop>
      <div class="palette" role="dialog" aria-modal="true">
        <div class="palette-input-wrap">
          ${icon('search', 18)}
          <input class="palette-input" id="palette-input" type="text" placeholder="${esc(t('Поиск аккаунтов или действий…'))}" spellcheck="false" autocomplete="off">
          <span class="palette-kbd">Esc</span>
        </div>
        <div class="palette-list" id="palette-list"></div>
        <div class="palette-foot">
          <span class="keys"><span class="palette-kbd">↑</span><span class="palette-kbd">↓</span> ${esc(t('навигация'))}</span>
          <span class="keys"><span class="palette-kbd">Enter</span> ${esc(t('выбрать'))}</span>
        </div>
      </div>
    </div>`;
  refreshPaletteItems();
  const input = document.getElementById('palette-input');
  input.addEventListener('input', () => {
    state.palette.query = input.value;
    state.palette.index = 0;
    refreshPaletteItems();
  });
  input.addEventListener('keydown', onPaletteKeyDown);
  root.querySelector('[data-palette-backdrop]').addEventListener('mousedown', (event) => {
    if (event.target === event.currentTarget) closePalette();
  });
  root.querySelector('#palette-list').addEventListener('click', (event) => {
    const item = event.target.closest('[data-palette-index]');
    if (!item) return;
    state.palette.index = Number(item.dataset.paletteIndex);
    runPaletteSelection();
  });
  requestAnimationFrame(() => input.focus());
}

function closePalette() {
  state.palette.open = false;
  const root = document.getElementById('palette-root');
  if (root) root.innerHTML = '';
}

function refreshPaletteItems() {
  const result = buildPaletteItems(state.palette.query);
  state.palette.groups = result.groups;
  state.palette.items = result.items;
  if (state.palette.index >= result.items.length) state.palette.index = Math.max(0, result.items.length - 1);
  const list = document.getElementById('palette-list');
  if (!list) return;
  if (!result.items.length) {
    list.innerHTML = `<div class="palette-empty">${esc(t('Ничего не найдено по запросу «{query}»', { query: state.palette.query }))}</div>`;
    return;
  }
  let index = 0;
  list.innerHTML = result.groups.map((group) => {
    const rows = group.items.map((item) => {
      const currentIndex = index;
      index += 1;
      const iconHtml = item.avatar ? avatarHtml(item.avatar, 'sm') : `<span class="palette-icon">${icon(item.icon || 'sparkle', 16)}</span>`;
      return `
        <button class="palette-item ${currentIndex === state.palette.index ? 'active' : ''}" type="button" data-palette-index="${currentIndex}">
          ${iconHtml}
          <span class="palette-text">
            <span class="palette-text-main">${esc(item.title)}</span>
            <span class="palette-text-sub">${esc(item.sub || '')}</span>
          </span>
          ${item.badge ? `<span class="palette-meta">${icon('shield-check', 12)} ${esc(item.badge)}</span>` : ''}
        </button>`;
    }).join('');
    return `<div class="palette-group">${esc(group.label)}</div>${rows}`;
  }).join('');
  scrollPaletteActive();
}

function updatePaletteSelection() {
  document.querySelectorAll('#palette-list .palette-item').forEach((el) => {
    el.classList.toggle('active', Number(el.dataset.paletteIndex) === state.palette.index);
  });
  scrollPaletteActive();
}

function scrollPaletteActive() {
  const list = document.getElementById('palette-list');
  const active = list?.querySelector('.palette-item.active');
  if (active && list) {
    const top = active.offsetTop;
    const bottom = top + active.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 8;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 8;
  }
}

function onPaletteKeyDown(event) {
  const count = state.palette.items.length;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    if (count) { state.palette.index = (state.palette.index + 1) % count; updatePaletteSelection(); }
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    if (count) { state.palette.index = (state.palette.index - 1 + count) % count; updatePaletteSelection(); }
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runPaletteSelection();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closePalette();
  }
}

function runPaletteSelection() {
  const item = state.palette.items[state.palette.index];
  if (!item) return;
  closePalette();
  try { item.run(); } catch (err) { toast(cleanError(err), 'error'); }
}

/* ========================================================================== */
/*  Глобальные обработчики                                                    */
/* ========================================================================== */

function onGlobalKeyDown(event) {
  const key = String(event.key || '');
  // Win/Meta/OS — системная клавиша, она не должна открывать поиск приложения.
  if (key === 'Meta' || key === 'OS' || key === 'Super') return;
  // Поиск приложения открывается только по Ctrl+K; Win/Meta-сочетания не перехватываем.
  const mod = event.ctrlKey && !event.metaKey && !event.altKey;
  if (mod && key.toLowerCase() === 'k') {
    event.preventDefault();
    if (state.palette.open) closePalette(); else openPalette();
    return;
  }
  if (key !== 'Escape') return;
  if (state.palette.open) { closePalette(); return; }
  if (isUpdateModalOpen()) { if (!isUpdateBusy()) closeUpdateModal(); return; }
  if (document.getElementById('row-menu')) { hideRowMenu(); return; }
  if (state.confirm) { if (!state.confirm.busy) closeConfirm(); return; }
  if (state.accountForm) { if (!state.accountForm.saving) closeAccountModal(); return; }
  if (state.columnsModal) { closeColumnsModal(); return; }
  if (state.filterForm) { closeFilterModal(); return; }
  if (state.switchModal) { if (state.switchModal.status !== 'progress') closeSwitchModal(); return; }
  if (state.detailId) closeDetail();
}

function bindShell() {
  document.getElementById('command-trigger')?.addEventListener('click', openPalette);
  document.getElementById('theme-toggle')?.addEventListener('click', () => changeTheme(state.resolvedTheme === 'dark' ? 'light' : 'dark'));
  document.getElementById('win-min')?.addEventListener('click', () => api.win.minimize());
  document.getElementById('win-max')?.addEventListener('click', () => api.win.toggleMaximize());
  document.getElementById('win-close')?.addEventListener('click', () => api.win.close());
  document.getElementById('title-steam-pill')?.addEventListener('click', () => navigate('settings'));

  document.getElementById('sidebar')?.addEventListener('click', async (event) => {
    const routeBtn = event.target.closest('[data-route]');
    if (routeBtn) { navigate(routeBtn.dataset.route); return; }
    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.action;
    if (action === 'launch-steam') { /* кнопка удалена */ }
    else if (action === 'open-data-folder') openDataFolder();
    else if (action === 'dismiss-security') setSetting({ hideSecurityCard: true });
  });

  document.addEventListener('keydown', onGlobalKeyDown);
  const closePopups = () => {
    hideRowMenu();
    closeSelectMenu();
    closeColorPicker();
  };
  window.addEventListener('resize', hideRowMenu);
  window.addEventListener('blur', closePopups);
  document.getElementById('main')?.addEventListener('scroll', hideRowMenu, { passive: true });
  window.addEventListener('focus', () => {
    if (!state.ready) return;
    if (state.switchModal && state.switchModal.status === 'progress') return;
    refreshSteamStatus(true);
  });

  api.win.onMaximized((maximized) => {
    const btn = document.getElementById('win-max');
    if (!btn) return;
    btn.innerHTML = icon(maximized ? 'restore' : 'maximize', 14);
    btn.title = t(maximized ? 'Восстановить' : 'Развернуть');
    btn.setAttribute('aria-label', btn.title);
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if ((state.settings.theme || 'light') === 'system') {
      applyVisuals();
      updateShell();
      if (views[state.route]?.update) views[state.route].update(ctx);
      if (state.detailId) refreshDetail();
    }
  });
}

/* ========================================================================== */
/*  Запуск                                                                    */
/* ========================================================================== */

let updateRefreshFrame = 0;

function onUpdateStateChange(snapshot) {
  if (snapshot && snapshot.openSettings) {
    closeUpdateModal(true);
    navigate('settings');
    return;
  }
  if (!state.ready) return;
  if (state.route !== 'settings') return;
  if (updateRefreshFrame) return;
  updateRefreshFrame = requestAnimationFrame(() => {
    updateRefreshFrame = 0;
    if (state.route === 'settings') views.settings.update(ctx);
  });
}

async function init() {
  initUpdateUi({ onChange: onUpdateStateChange });
  bindShell();
  try {
    const data = await api.app.bootstrap();
    applyPayload(data, true);
    state.ready = true;
  } catch (err) {
    const view = document.getElementById('view');
    if (view) {
      view.innerHTML = `<div class="card" style="padding:28px;max-width:640px;margin:40px auto;text-align:center"><div class="confirm-icon" style="margin-bottom:14px">${icon('alert-triangle', 24)}</div><div class="confirm-title">${esc(t('Ошибка загрузки'))}</div><div class="confirm-text">${esc(cleanError(err))}</div></div>`;
    }
    return;
  }
  applyStaticI18n();
  updateShell();
  navigate(state.route, true);
  api.events.onDataChanged(onDataChanged);
  api.events.onNavigate((route) => { if (typeof route === 'string' && views[route]) navigate(route); });
  setInterval(() => guardStore.tick(), 250);
}

init();
