import { icon } from './icons.js';
import { t, tp, setLang, translateMainMessage } from './i18n.js';
import {
  api, esc, avatarHtml, avatarGradient, initials, cleanError, applyAccentColor, applyThemeColor,
  isDarkThemeColor, DEFAULT_CUSTOM_THEME_COLOR,
} from './utils.js';

const state = {
  data: null,
  switching: false,
  guard: null,
  guardLoading: false,
  statusLocked: false,
  statusTimer: null,
  resizeRaf: null,
};

/* -------------------------------------------------------------------------- */
/*  Тема, акцент, язык                                                        */
/* -------------------------------------------------------------------------- */

function resolveTheme() {
  const pref = state.data?.settings?.theme || 'light';
  if (pref === 'system') {
    return state.data?.themeResolved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
  if (pref === 'custom') {
    const color = state.data?.settings?.themeColor || DEFAULT_CUSTOM_THEME_COLOR;
    return isDarkThemeColor(color) ? 'dark' : 'light';
  }
  return pref === 'dark' ? 'dark' : 'light';
}

function applyVisuals() {
  const settings = state.data?.settings || {};
  setLang(settings.language === 'en' ? 'en' : 'ru');
  const resolved = resolveTheme();
  document.documentElement.dataset.theme = resolved;
  document.documentElement.lang = settings.language === 'en' ? 'en' : 'ru';
  const themeColor = settings.theme === 'custom' ? (settings.themeColor || DEFAULT_CUSTOM_THEME_COLOR) : '';
  applyThemeColor(document.documentElement, themeColor, resolved);
  applyAccentColor(document.documentElement, settings.accentColor || '#f48120', resolved);
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
}

function currentAccount() {
  const data = state.data;
  if (!data) return null;
  const current = data.steam?.current;
  if (!current) return null;
  return data.accounts.find((account) => (
    (account.steamId64 && current.steamId64 && account.steamId64 === current.steamId64)
    || (account.login || '').toLowerCase() === (current.login || '').toLowerCase()
  )) || null;
}

function applyData(data, replace = false) {
  if (!data) return;
  if (replace || !state.data) {
    state.data = data;
  } else {
    state.data = {
      ...state.data,
      ...data,
      limit: state.data.limit || 5,
      encryptionMode: state.data.encryptionMode,
    };
  }
  applyVisuals();
  render();
  ensureGuard();
}

/* -------------------------------------------------------------------------- */
/*  Статус                                                                    */
/* -------------------------------------------------------------------------- */

function scheduleResize() {
  if (state.resizeRaf) cancelAnimationFrame(state.resizeRaf);
  state.resizeRaf = requestAnimationFrame(() => {
    state.resizeRaf = null;
    const panel = document.getElementById('tray-panel');
    if (!panel) return;
    const height = Math.ceil(panel.getBoundingClientRect().height + 18);
    api.tray.resize(height).catch(() => {});
  });
}

function showStatus(html, type = 'info', timeout = 0, locked = false) {
  if (state.switching && !locked) return;
  clearTimeout(state.statusTimer);
  state.statusLocked = locked;
  const el = document.getElementById('tray-status');
  if (!el) return;
  el.className = `tray-status ${type}`;
  el.innerHTML = html;
  el.classList.remove('hidden');
  if (timeout > 0) {
    state.statusTimer = setTimeout(() => { if (!state.statusLocked) hideStatus(); }, timeout);
  }
  scheduleResize();
}

function flashStatus(html, type = 'info', timeout = 3000) {
  showStatus(html, type, timeout, false);
}

function hideStatus(force = false) {
  if (state.statusLocked && !force) return;
  clearTimeout(state.statusTimer);
  state.statusLocked = false;
  const el = document.getElementById('tray-status');
  if (!el) return;
  el.classList.add('hidden');
  el.innerHTML = '';
  scheduleResize();
}

/* -------------------------------------------------------------------------- */
/*  Steam Guard текущего аккаунта (код + полоса)                              */
/* -------------------------------------------------------------------------- */

function guardAccount() {
  const account = currentAccount();
  return account && account.guardReady ? account : null;
}

function ensureGuard() {
  const account = guardAccount();
  if (!account) {
    state.guard = null;
    updateGuardDom();
    return;
  }
  if (!state.guard || state.guard.id !== account.id) {
    state.guard = { id: account.id, code: '', period: 30, expiresAt: 0, error: null };
  }
  if (state.guard.expiresAt <= Date.now() && !state.guardLoading) fetchGuard(account.id);
  updateGuardDom();
}

async function fetchGuard(id) {
  if (state.guardLoading) return;
  state.guardLoading = true;
  try {
    const res = await api.guard.code(id);
    const account = guardAccount();
    if (!account || account.id !== id) return;
    state.guard = {
      id,
      code: res.code,
      period: res.period || 30,
      expiresAt: Date.now() + res.secondsRemaining * 1000 + 150,
      error: null,
    };
  } catch (err) {
    const account = guardAccount();
    if (account && account.id === id) {
      state.guard = { id, code: '', period: 30, expiresAt: Date.now() + 5000, error: cleanError(err) };
    }
  } finally {
    state.guardLoading = false;
    updateGuardDom();
  }
}

function tickGuard() {
  const account = guardAccount();
  if (account) {
    if (!state.guard || state.guard.id !== account.id) ensureGuard();
    else if (state.guard.expiresAt <= Date.now() && !state.guardLoading) fetchGuard(account.id);
  } else if (state.guard) {
    state.guard = null;
  }
  updateGuardDom();
}

function updateGuardDom() {
  const row = document.querySelector('.tray-guard');
  if (!row) return;
  const g = state.guard;
  const codeEl = row.querySelector('[data-tray-guard-code]');
  const barEl = document.querySelector('[data-tray-guard-bar]');
  if (!codeEl) return;
  if (!g) {
    codeEl.textContent = '•••••';
    codeEl.classList.remove('error');
    if (barEl) barEl.style.width = '0%';
    return;
  }
  if (g.error) {
    codeEl.textContent = g.error;
    codeEl.classList.add('error');
    if (barEl) barEl.style.width = '0%';
    return;
  }
  const sec = Math.max(0, Math.ceil((g.expiresAt - Date.now()) / 1000));
  const ratio = Math.max(0, Math.min(1, sec / (g.period || 30)));
  codeEl.classList.remove('error');
  codeEl.textContent = g.code || '•••••';
  if (barEl) barEl.style.width = `${(ratio * 100).toFixed(1)}%`;
}

async function copyGuard() {
  if (state.switching) return;
  const account = guardAccount();
  if (!account) return;
  if (!state.guard || state.guard.error || state.guard.expiresAt <= Date.now()) await fetchGuard(account.id);
  const g = state.guard;
  if (!g || g.error || !g.code) {
    flashStatus(`${icon('alert-triangle', 15)}<span>${esc(g?.error || t('Не удалось получить код Steam Guard'))}</span>`, 'error', 5000);
    return;
  }
  try {
    await api.app.copy(g.code);
    flashStatus(`${icon('check-circle', 15)}<span>${esc(t('Код Steam Guard скопирован'))}</span>`, 'success', 2400);
  } catch (err) {
    flashStatus(`${icon('alert-triangle', 15)}<span>${esc(cleanError(err))}</span>`, 'error', 5000);
  }
}

/* -------------------------------------------------------------------------- */
/*  Рендер                                                                    */
/* -------------------------------------------------------------------------- */

function currentHtml() {
  const data = state.data;
  const steam = data.steam || {};
  const account = currentAccount();

  if (!steam.found) {
    return `
      <div class="tray-current">
        <div class="tray-current-top">
          <div class="tray-current-avatar">${icon('folder', 19)}</div>
          <div class="tray-current-info">
            <div class="tray-current-eyebrow"><span class="status-dot"></span>${esc(t('Steam не найден'))}</div>
            <div class="tray-current-name">${esc(t('Укажите папку Steam'))}</div>
            <div class="tray-current-login">${esc(t('Настройки'))}</div>
          </div>
          <button class="tray-current-btn glass" type="button" data-tray-action="open-settings">${icon('settings', 14)} ${esc(t('Настройки'))}</button>
        </div>
      </div>`;
  }

  const current = steam.current;
  if (!current) {
    const running = Boolean(steam.running);
    return `
      <div class="tray-current">
        <div class="tray-current-top">
          <div class="tray-current-avatar">${icon('gamepad', 19)}</div>
          <div class="tray-current-info">
            <div class="tray-current-eyebrow"><span class="status-dot ${running ? 'online' : ''}"></span>${esc(t(running ? 'Steam запущен' : 'Steam не запущен'))}</div>
            <div class="tray-current-name">${esc(t(running ? 'Вход не выполнен' : 'Steam не запущен'))}</div>
            <div class="tray-current-login">${esc(t('Выберите аккаунт ниже, чтобы войти'))}</div>
          </div>
          <button class="tray-current-btn ${running ? 'glass' : 'primary'}" type="button" data-tray-action="launch">${icon(running ? 'external' : 'arrow-right', 14)} ${esc(t(running ? 'Открыть' : 'Запустить'))}</button>
        </div>
      </div>`;
  }

  const name = account?.persona || current.persona || current.login;
  const running = Boolean(steam.running);
  const seed = current.login || name;
  const avatar = account
    ? `<div class="tray-current-avatar has-account" style="background:${avatarGradient(seed)}">${initials(name)}</div>`
    : `<div class="tray-current-avatar">${icon('user', 18)}</div>`;
  const guardHtml = account?.guardReady ? `
    <div class="guard-mini tray-guard" data-tray-action="copy-guard" title="${esc(t('Копировать код'))}">
      <div class="guard-mini-main">
        <span class="guard-code tray-guard-code" data-tray-guard-code>•••••</span>
        <button class="icon-btn guard-copy-icon" type="button" data-tray-action="copy-guard" title="${esc(t('Копировать код'))}" aria-label="${esc(t('Копировать код'))}">${icon('copy', 17)}</button>
      </div>
      <div class="guard-progress tray-guard-progress"><span data-tray-guard-bar></span></div>
    </div>` : '';

  return `
    <div class="tray-current">
      <div class="tray-current-top">
        ${avatar}
        <div class="tray-current-info">
          <div class="tray-current-eyebrow"><span class="status-dot ${running ? 'online' : ''}"></span>${esc(t(running ? 'Steam запущен' : 'Steam не запущен'))}</div>
          <div class="tray-current-name" title="${esc(name)}">${esc(name)}</div>
          <div class="tray-current-login">${esc(current.login)}${current.steamId64 && false ? ` · ${esc(current.steamId64)}` : ''}</div>
        </div>
        <button class="tray-current-btn ${running ? 'glass' : 'primary'}" type="button" data-tray-action="launch">${icon(running ? 'external' : 'arrow-right', 14)} ${esc(t(running ? 'Открыть' : 'Запустить'))}</button>
      </div>
      ${guardHtml}
    </div>`;
}

function rowHtml(account) {
  const data = state.data;
  const activeNow = Boolean(account.isCurrent && data.steam?.running);
  const sub = [
    `<span>${esc(account.login)}</span>`,
    '<span class="mini-dot"></span>',
    `<span>${esc(t(account.guardReady ? 'Steam Guard' : 'Нет Guard'))}</span>`,
    ...(account.country ? ['<span class="mini-dot"></span>', `<span>${esc(account.country)}</span>`] : []),
  ].join('');
  return `
    <div class="tray-row ${activeNow ? 'active' : ''}">
      ${avatarHtml(account, 'sm')}
      <div class="tray-row-info">
        <div class="tray-row-name" title="${esc(account.persona || account.login)}">${account.favorite ? `<span style="color:#e8a317;vertical-align:-1px">${icon('star-filled', 11)}</span> ` : ''}${esc(account.persona || account.login)}</div>
        <div class="tray-row-sub">${sub}</div>
      </div>
      ${activeNow
    ? `<button class="tray-row-btn current" type="button" disabled>${icon('check', 13)} ${esc(t('Активен'))}</button>`
    : `<button class="tray-row-btn" type="button" data-tray-action="switch" data-id="${esc(account.id)}" ${state.switching ? 'disabled' : ''}>${icon('login', 13)} ${state.switching ? '…' : esc(t('Войти'))}</button>`}
    </div>`;
}

function render() {
  const data = state.data;
  if (!data) return;
  const steam = data.steam || {};
  const current = steam.current;

  const statusEl = document.getElementById('tray-steam-status');
  if (statusEl) {
    if (!steam.found) statusEl.innerHTML = `<span class="status-dot offline"></span><span>${esc(t('Steam не найден'))}</span>`;
    else if (steam.running && current) statusEl.innerHTML = `<span class="status-dot online"></span><span>Steam · <b>${esc(current.login)}</b></span>`;
    else if (steam.running) statusEl.innerHTML = `<span class="status-dot online"></span><span>${esc(t('Steam запущен'))}</span>`;
    else statusEl.innerHTML = `<span class="status-dot offline"></span><span>${esc(t('Steam не запущен'))}${current ? ` · <b>${esc(current.login)}</b>` : ''}</span>`;
  }

  const currentHost = document.getElementById('tray-current');
  if (currentHost) currentHost.innerHTML = currentHtml();

  const accounts = data.accounts || [];
  const limit = Number(data.limit) || 5;
  const shown = accounts.slice(0, limit);
  const countEl = document.getElementById('tray-count');
  if (countEl) {
    countEl.textContent = accounts.length === 0 ? '0' : accounts.length > shown.length
      ? `${t('Показано')} ${shown.length} / ${accounts.length}`
      : `${accounts.length} ${tp(accounts.length, 'аккаунт', 'аккаунта', 'аккаунтов', 'account', 'accounts')}`;
  }
  const listEl = document.getElementById('tray-list');
  if (listEl) {
    listEl.innerHTML = shown.length
      ? shown.map(rowHtml).join('')
      : `<div class="tray-empty"><b>${esc(t('Аккаунтов пока нет'))}</b>${esc(t('Откройте приложение, чтобы импортировать аккаунты.'))}</div>`;
  }
  updateGuardDom();
  scheduleResize();
}

/* -------------------------------------------------------------------------- */
/*  Действия                                                                  */
/* -------------------------------------------------------------------------- */

async function refreshData(showInfo = false) {
  try {
    const data = await api.tray.data();
    applyData(data, true);
    if (showInfo) flashStatus(`${icon('check-circle', 15)}<span>${esc(t('Данные обновлены'))}</span>`, 'success', 1600);
  } catch (err) {
    flashStatus(`${icon('alert-triangle', 15)}<span>${esc(cleanError(err))}</span>`, 'error', 5000);
  }
}

async function launchSteam() {
  if (state.switching) return;
  try {
    await api.steam.launch();
    flashStatus(`${icon('refresh', 15, 'spin')}<span>${esc(t('Steam запускается…'))}</span>`, 'info', 2600);
    setTimeout(() => refreshData(false), 1900);
  } catch (err) {
    flashStatus(`${icon('alert-triangle', 15)}<span>${esc(cleanError(err))}</span>`, 'error', 6000);
  }
}

async function switchAccount(id) {
  if (state.switching) return;
  const account = (state.data?.accounts || []).find((item) => item.id === id);
  if (!account) return;
  state.switching = true;
  showStatus(`${icon('refresh', 15, 'spin')}<span>${esc(t('Переключаем аккаунт'))} <b>${esc(account.login)}</b>…</span>`, 'info', 0, true);
  render();
  try {
    const res = await api.steam.switchAccount(id);
    state.switching = false;
    render();
    if (res.action === 'already-active') {
      showStatus(`${icon('check-circle', 15)}<span>${esc(t('Аккаунт уже активен в Steam'))}</span>`, 'success', 4000, false);
    } else if (res.guardCode) {
      showStatus(`${icon('shield-check', 15)}<span>Steam Guard:<span class="tray-status-code">${esc(res.guardCode)}</span>${res.guardCopied ? ` · ${esc(t('Скопировано'))}` : ''}</span>`, 'success', 15000, false);
    } else {
      showStatus(`${icon('check-circle', 15)}<span>${esc(translateMainMessage(res.message || t('Аккаунт переключён')))}</span>`, 'success', 5000, false);
    }
  } catch (err) {
    state.switching = false;
    render();
    showStatus(`${icon('alert-triangle', 15)}<span>${esc(cleanError(err))}</span>`, 'error', 9000, false);
  }
  try {
    const data = await api.tray.data();
    applyData(data, true);
  } catch { /* ignore */ }
}

function onDocumentClick(event) {
  const btn = event.target.closest('[data-tray-action]');
  if (!btn) return;
  const action = btn.dataset.trayAction;
  if (action === 'open-main') {
    api.tray.hide().catch(() => {});
    api.app.showMain().catch(() => {});
  } else if (action === 'open-settings') {
    api.tray.hide().catch(() => {});
    api.app.showMain('settings').catch(() => {});
  } else if (action === 'quit') {
    api.app.quit().catch(() => {});
  } else if (action === 'hide') {
    api.tray.hide().catch(() => {});
  } else if (action === 'refresh') {
    if (state.switching) return;
    hideStatus(true);
    refreshData(true);
  } else if (action === 'launch') {
    launchSteam();
  } else if (action === 'switch') {
    switchAccount(btn.dataset.id);
  } else if (action === 'copy-guard') {
    copyGuard();
  }
}

/* -------------------------------------------------------------------------- */
/*  Запуск                                                                    */
/* -------------------------------------------------------------------------- */

async function init() {
  document.addEventListener('click', onDocumentClick);
  api.events.onDataChanged((payload) => applyData(payload, false));
  api.events.onTrayRefresh(() => {
    if (!state.switching) hideStatus(true);
    refreshData(false);
  });
  api.steam.onProgress((event) => {
    if (!state.switching) return;
    if (event?.message) showStatus(`${icon('refresh', 15, 'spin')}<span>${esc(translateMainMessage(event.message))}</span>`, 'info', 0, true);
  });
  await refreshData(false);
  ensureGuard();
  setInterval(tickGuard, 250);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if ((state.data?.settings?.theme || 'light') === 'system') applyVisuals();
  });
}

init().catch((err) => {
  const el = document.getElementById('tray-list');
  if (el) el.innerHTML = `<div class="tray-empty"><b>${esc(t('Ошибка загрузки'))}</b>${esc(cleanError(err))}</div>`;
});
