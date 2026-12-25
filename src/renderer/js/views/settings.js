import { icon } from '../icons.js';
import { t, tp } from '../i18n.js';
import {
  api, esc, toast, cleanError, formatDate, ACCENT_PRESETS, THEME_COLOR_PRESETS, normalizeHexColor, applyAccentColor, applyThemeColor,
  themeColorPreview, DEFAULT_CUSTOM_THEME_COLOR,
} from '../utils.js';
import { getUpdateState, applyUpdateState, openUpdateModal, kindLabel as updateKindLabel, formatBytes } from '../updateUi.js';
import { COLUMN_DEFS } from './accounts.js';
import { colorTriggerHtml, openColorPicker, closeColorPicker } from '../colorpicker.js';
import { selectTriggerHtml, openSelectMenu, closeSelectMenu } from '../dropdown.js';

let bound = null;
let lastSignature = '';

function swatch(kind, preview = null) {
  const style = preview
    ? ` style="--sw-bg:${preview.vars['--bg']};--sw-side:${preview.vars['--surface']};--sw-line:${preview.vars['--border']};--sw-card:${preview.vars['--surface-2']};--sw-card-border:${preview.vars['--border']}"`
    : '';
  return `
    <div class="theme-swatch ${kind}"${style}>
      <div class="theme-swatch-side">
        <div class="theme-swatch-line accent"></div>
        <div class="theme-swatch-line"></div>
        <div class="theme-swatch-line"></div>
      </div>
      <div class="theme-swatch-main">
        <div class="theme-swatch-bar"></div>
        <div class="theme-swatch-card"><span class="theme-swatch-btn"></span></div>
      </div>
    </div>`;
}

function toggleButton(setting, value, label) {
  return `<button class="toggle ${value ? 'on' : ''}" type="button" role="switch" aria-checked="${value ? 'true' : 'false'}" aria-label="${esc(label)}" data-setting="${esc(setting)}"></button>`;
}

function accentHtml(ctx) {
  const current = normalizeHexColor(ctx.state.settings.accentColor) || '#f48120';
  const presets = ACCENT_PRESETS.map((preset) => `
    <button class="accent-swatch ${current === preset.color ? 'active' : ''}" type="button" style="--swatch:${preset.color}" data-accent-preset="${preset.color}" title="${esc(t(preset.label))}" aria-label="${esc(t(preset.label))}">
      <span class="accent-swatch-dot"></span>
      ${current === preset.color ? `<span class="accent-swatch-check">${icon('check', 12)}</span>` : ''}
    </button>`).join('');
  return `
    <div class="accent-row">
      <div class="accent-presets">${presets}</div>
      ${colorTriggerHtml({ id: 'accent-picker', field: 'accent', value: current, fallback: current, triggerLabel: t('Свой цвет'), label: t('Свой цвет') })}
    </div>`;
}

function themeColorHtml(ctx) {
  const stored = normalizeHexColor(ctx.state.settings.themeColor) || '';
  const current = stored || DEFAULT_CUSTOM_THEME_COLOR;
  const presets = THEME_COLOR_PRESETS.map((preset) => `
    <button class="accent-swatch ${current === preset.color ? 'active' : ''}" type="button" style="--swatch:${preset.color}" data-theme-color="${preset.color}" title="${esc(t(preset.label))}" aria-label="${esc(t(preset.label))}">
      <span class="accent-swatch-dot"></span>
      ${current === preset.color ? `<span class="accent-swatch-check">${icon('check', 12)}</span>` : ''}
    </button>`).join('');
  return `
    <div class="accent-row">
      <div class="accent-presets">${presets}</div>
      ${colorTriggerHtml({ id: 'theme-color-picker', field: 'themeColor', value: current, fallback: current, triggerLabel: t('Свой цвет'), label: t('Свой цвет темы'), codeAttr: 'data-theme-color-code' })}
    </div>`;
}

function columnTogglesHtml(settings) {
  const active = new Set(Array.isArray(settings.visibleColumns) ? settings.visibleColumns : []);
  return COLUMN_DEFS.map((column) => `
    <div class="column-toggle-item">
      <span>${esc(t(column.label))}</span>
      <button class="toggle ${active.has(column.key) ? 'on' : ''}" type="button" role="switch" aria-checked="${active.has(column.key)}" aria-label="${esc(t(column.label))}" data-column-toggle="${column.key}"></button>
    </div>`).join('');
}

function updateStatusLine(upd) {
  switch (upd?.status) {
    case 'checking': return t('Проверяем обновления…');
    case 'available': return t('Доступно обновление v{version}', { version: upd.release?.version || '' });
    case 'downloading': return t('Загрузка обновления… {percent}%', { percent: Math.floor(Number(upd.progress?.percent) || 0) });
    case 'downloaded': return t('Обновление v{version} скачано — готово к установке', { version: upd.release?.version || '' });
    case 'installing': return t('Установка и перезапуск…');
    case 'none': return t('У вас последняя версия');
    case 'error': return t('Ошибка: {message}', { message: upd.error || t('не удалось проверить обновления') });
    default: return t('Проверка ещё не выполнялась');
  }
}

function updateCardHtml(upd, settings, meta) {
  if (!upd) return '';
  const status = upd.status || 'idle';
  const release = upd.release;
  const busy = status === 'checking' || status === 'downloading' || status === 'installing';
  const percent = Math.max(0, Math.min(100, Number(upd.progress?.percent) || 0));
  const lineClass = status === 'error' ? 'is-error'
    : (release && !upd.skipped && ['available', 'downloaded', 'downloading', 'installing'].includes(status)) ? 'is-ready' : '';
  const lineIcon = status === 'error' ? 'alert-triangle'
    : status === 'none' ? 'check-circle'
      : status === 'available' || status === 'downloaded' ? 'arrow-up-circle'
        : status === 'downloading' || status === 'checking' ? 'refresh' : 'cloud';
  const parts = [];
  parts.push(`
    <div class="update-settings-line ${lineClass}">
      <span class="update-settings-icon">${icon(lineIcon, 15)}</span>
      <span class="update-settings-text">${esc(updateStatusLine(upd))}</span>
    </div>`);
  if (status === 'downloading') {
    const received = Number(upd.progress?.received) || 0;
    const total = Number(upd.progress?.total) || 0;
    const speed = Number(upd.progress?.bytesPerSec) || 0;
    parts.push(`
      <div class="update-progress update-settings-progress" data-update-progress data-percent="${percent.toFixed(1)}">
        <div class="update-progress-track"><div class="update-progress-bar" style="width:${percent.toFixed(1)}%"></div></div>
        <div class="update-progress-meta">
          <span>${Math.round(percent)}%${total > 0 ? ` · ${esc(formatBytes(received))} / ${esc(formatBytes(total))}` : ''}</span>
          <span>${speed > 0 ? `${esc(formatBytes(speed))}/с` : ''}</span>
        </div>
      </div>`);
  }
  if (release && !upd.skipped && (status === 'available' || status === 'downloaded' || status === 'downloading')) {
    parts.push(`
      <div class="update-settings-actions">
        <button class="btn btn-sm btn-primary" type="button" data-settings-action="open-update">${icon('arrow-up-circle', 14)} ${esc(status === 'downloaded' ? t('Установить обновление') : t('Открыть обновление v{version}', { version: release.version }))}</button>
        <button class="btn btn-sm btn-secondary" type="button" data-settings-action="open-updates-folder">${icon('folder-open', 14)} ${esc(t('Папка загрузок'))}</button>
      </div>`);
  } else if (release && upd.skipped) {
    parts.push(`
      <div class="update-skipped-note">
        ${icon('info', 14)}
        <span>${esc(t('Версия v{version} пропущена и не предлагается.', { version: release.version }))}</span>
        <button class="link-btn" type="button" data-settings-action="unskip-update">${esc(t('Вернуться к обновлению'))}</button>
      </div>`);
  }
  return `
    <div class="settings-card" id="settings-updates-card">
      <div class="settings-card-head">
        <div class="settings-card-title">${esc(t('Обновления'))}</div>
      </div>
      <div class="settings-card-body">
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-title">${esc(t('Текущая версия'))} <span class="update-version-badge">v${esc(meta.version || upd.currentVersion || '')}</span></div>
            <div class="setting-desc">${esc(updateKindLabel(upd.kind))}${upd.lastCheckedAt ? ` · ${esc(t('Проверено: {date}', { date: formatDate(upd.lastCheckedAt, true) }))}` : ''}</div>
          </div>
          <div class="setting-control">
            <button class="btn btn-sm btn-secondary" type="button" data-settings-action="check-updates" ${busy ? 'disabled' : ''}>${icon('refresh', 14)} ${esc(status === 'checking' ? t('Проверяем…') : t('Проверить обновления'))}</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-title">${esc(t('Проверять обновления автоматически'))}</div>
            <div class="setting-desc">${esc(t('При запуске и каждые 6 часов — через GitHub Releases'))}</div>
          </div>
          <div class="setting-control">${toggleButton('autoUpdateCheck', settings.autoUpdateCheck !== false, t('Проверять обновления автоматически'))}</div>
        </div>
        <div class="update-settings-box">${parts.join('')}</div>
      </div>
    </div>`;
}

function contentHtml(ctx) {
  const { state } = ctx;
  const settings = state.settings || {};
  const meta = state.meta || {};
  const isDpapi = meta.encryptionMode === 'dpapi';
  const total = state.accounts.length;
  const selectedTheme = settings.theme || 'light';
  const customColor = normalizeHexColor(settings.themeColor) || DEFAULT_CUSTOM_THEME_COLOR;
  const customPreview = themeColorPreview(customColor);
  const themes = [
    { id: 'light', name: 'Светлая', icon: 'sun' },
    { id: 'dark', name: 'Тёмная', icon: 'moon' },
    { id: 'system', name: 'Системная', icon: 'monitor' },
    { id: 'custom', name: 'Custom', icon: 'sparkle' },
  ];
  const lang = settings.language === 'en' ? 'en' : 'ru';

  return `
    <div class="settings-card">
      <div class="settings-card-head">
        <div class="settings-card-title">${esc(t('Внешний вид'))}</div>
      </div>
      <div class="settings-card-body">
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Язык'))}</div></div>
          <div class="setting-control">
            <div class="segmented" role="group" aria-label="${esc(t('Язык'))}">
              <button class="seg-btn ${lang === 'ru' ? 'active' : ''}" type="button" data-language="ru">Русский</button>
              <button class="seg-btn ${lang === 'en' ? 'active' : ''}" type="button" data-language="en">English</button>
            </div>
          </div>
        </div>
        <div class="setting-row align-start">
          <div class="setting-info"><div class="setting-title">${esc(t('Тема'))}</div></div>
          <div class="setting-control theme-control">
            <div class="theme-options" role="radiogroup" aria-label="${esc(t('Тема'))}">
              ${themes.map((theme) => `
                <button class="theme-option ${selectedTheme === theme.id ? 'active' : ''}" type="button" role="radio" aria-checked="${selectedTheme === theme.id}" data-theme-option="${theme.id}">
                  ${swatch(theme.id, theme.id === 'custom' ? customPreview : null)}
                  <div class="theme-option-foot">
                    <span class="theme-option-name">${esc(t(theme.name))}</span>
                    <span class="theme-option-icon">${icon(selectedTheme === theme.id ? 'check-circle' : theme.icon, 15)}</span>
                  </div>
                </button>`).join('')}
            </div>
          </div>
        </div>
        <div class="setting-row align-start">
          <div class="setting-info"><div class="setting-title">${esc(t('Акцентный цвет'))}</div></div>
          <div class="setting-control accent-control">${accentHtml(ctx)}</div>
        </div>
        ${selectedTheme === 'custom' ? `
        <div class="setting-row align-start" data-theme-color-row>
          <div class="setting-info">
            <div class="setting-title">${esc(t('Цвет темы'))}</div>
            <div class="setting-desc">${esc(t('Фон и поверхности для темы Custom'))}</div>
          </div>
          <div class="setting-control accent-control">${themeColorHtml(ctx)}</div>
        </div>` : ''}
      </div>
    </div>

    <div class="settings-card" id="settings-accounts-card">
      <div class="settings-card-head">
        <div class="settings-card-title">${esc(t("Кастомизация"))}</div>
      </div>
      <div class="settings-card-body">
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-title">${esc(t("Кастомизация интерфейса"))}</div>
            <div class="setting-desc">${esc(t("Цвета, иконки, даты, флаги, порядок столбцов и оформление каждого элемента"))}</div>
          </div>
          <div class="setting-control">
            <button class="btn btn-sm btn-secondary" type="button" data-settings-action="open-customize">${icon("sparkle", 14)} ${esc(t("Настроить"))}</button>
          </div>
        </div>
      </div>
    </div>

    <div class="settings-card" id="settings-steam-card">
      <div class="settings-card-head">
        <div class="settings-card-title">${esc(t('Steam'))}</div>
      </div>
      <div class="settings-card-body">
        <div class="steam-path-row">
          <div class="path-box" title="${esc(state.steam?.path || '')}">${icon('folder', 15)}<span>${esc(state.steam?.path || t('Steam не найден'))}</span></div>
          <button class="btn btn-sm btn-secondary" type="button" data-settings-action="choose-steam">${icon('folder-open', 14)} ${esc(t('Выбрать папку'))}</button>
        </div>
      </div>
    </div>

    ${updateCardHtml(getUpdateState(), settings, meta)}

    <div class="settings-card">
      <div class="settings-card-head">
        <div class="settings-card-title">${esc(t('Окно и трей'))}</div>
      </div>
      <div class="settings-card-body">
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Закрывать окно в трей'))}</div></div>
          <div class="setting-control">${toggleButton('closeToTray', settings.closeToTray, t('Закрывать окно в трей'))}</div>
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Сворачивать в трей'))}</div></div>
          <div class="setting-control">${toggleButton('minimizeToTray', settings.minimizeToTray, t('Сворачивать в трей'))}</div>
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Запускать вместе с Windows'))}</div></div>
          <div class="setting-control">${toggleButton('startWithWindows', settings.startWithWindows, t('Запускать вместе с Windows'))}</div>
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Аккаунтов в трее'))}</div></div>
          <div class="setting-control">
            ${selectTriggerHtml({
              key: 'trayRecentLimit',
              value: Number(settings.trayRecentLimit) || 5,
              options: [3, 4, 5, 6, 7, 8].map((n) => ({ value: n, label: String(n) })),
              label: t('Аккаунтов в трее'),
              className: 'settings-select',
            })}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Копировать код Steam Guard при входе'))}</div></div>
          <div class="setting-control">${toggleButton('autoCopyGuard', settings.autoCopyGuard, t('Копировать код Steam Guard при входе'))}</div>
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Показывать карточку «Защищённое хранилище»'))}</div></div>
          <div class="setting-control">${toggleButton('hideSecurityCard', !settings.hideSecurityCard, t('Показывать карточку «Защищённое хранилище»'))}</div>
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-title">${esc(t('Загружать аватарки и статусы VAC из Steam'))}</div></div>
          <div class="setting-control">${toggleButton('loadSteamAvatars', settings.loadSteamAvatars, t('Загружать аватарки и статусы VAC из Steam'))}</div>
        </div>
      </div>
    </div>

    <div class="settings-card">
      <div class="settings-card-head">
        <div class="settings-card-title">${esc(t('Хранилище и безопасность'))}</div>
      </div>
      <div class="settings-card-body">
        <div class="storage-grid">
          <div class="storage-item">
            <div class="storage-item-head">${icon(isDpapi ? 'lock' : 'shield', 14)} ${esc(t('Шифрование'))}</div>
            <div class="storage-item-value">${isDpapi ? esc(t('Windows DPAPI · Electron safeStorage')) : esc(t('AES-256-GCM (резервный режим)'))}</div>
          </div>
          <div class="storage-item">
            <div class="storage-item-head">${icon('database', 14)} ${esc(t('Файл хранилища'))}</div>
            <div class="storage-item-value path-value">${esc(meta.vaultPath || '—')}</div>
          </div>
        </div>
        <div class="storage-actions">
          <button class="btn btn-sm btn-secondary" type="button" data-settings-action="open-data">${icon('folder-open', 14)} ${esc(t('Папка данных'))}</button>
          <button class="btn btn-sm btn-secondary" type="button" data-settings-action="open-backups">${icon('history', 14)} ${esc(t('Резервные копии Steam'))}</button>
          <button class="btn btn-sm btn-secondary" type="button" data-settings-action="export-txt" ${total ? '' : 'disabled'}>${icon('download', 14)} ${esc(t('Экспорт всех в TXT'))}</button>
          <button class="btn btn-sm btn-secondary" type="button" data-settings-action="export-json" ${total ? '' : 'disabled'}>${icon('file-text', 14)} ${esc(t('Экспорт в JSON'))}</button>
        </div>
      </div>
    </div>

    <div class="settings-card danger-zone">
      <div class="settings-card-head">
        <div class="settings-card-title">${esc(t('Опасная зона'))}</div>
      </div>
      <div class="settings-card-body">
        <div class="danger-row">
          <div class="setting-info">
            <div class="setting-title">${esc(t('Удалить все аккаунты'))}</div>
          </div>
          <div class="setting-control">
            <button class="btn btn-sm btn-danger" type="button" data-settings-action="clear-all" ${total ? '' : 'disabled'}>${icon('trash', 15)} ${esc(t('Удалить все аккаунты'))}</button>
          </div>
        </div>
      </div>
    </div>

    <div class="settings-about">
      <span><b>Steam Switcher ${esc(meta.version ? 'v' + meta.version : '')}</b></span>
      <span>${esc(meta.platform || '')}${meta.isPackaged ? ' · portable' : ''}</span>
    </div>
  `;
}

function refresh(ctx, force = false) {
  const host = document.getElementById('settings-content');
  if (!host) return;
  let signature = '';
  try {
    signature = JSON.stringify([
      ctx.state.settings, ctx.state.meta, ctx.state.accounts.length,
      ctx.state.steam?.path || '', ctx.state.resolvedTheme || '',
      getUpdateState(),
    ]);
  } catch { /* ignore */ }
  if (!force && signature && signature === lastSignature) return;
  lastSignature = signature;
  host.innerHTML = contentHtml(ctx);
}

async function onClick(ctx, event) {
  const langBtn = event.target.closest('[data-language]');
  if (langBtn) {
    await ctx.setSetting({ language: langBtn.dataset.language });
    return;
  }
  const colorTrigger = event.target.closest('[data-color-trigger]');
  if (colorTrigger) {
    const field = colorTrigger.dataset.colorTrigger;
    if (field === 'accent') {
      openColorPicker(colorTrigger, {
        value: ctx.state.settings.accentColor,
        label: t('Свой цвет'),
        closeLabel: t('Готово'),
        onInput: (hex) => applyAccentColor(document.documentElement, hex, ctx.state.resolvedTheme),
        onChange: (hex) => ctx.setSetting({ accentColor: hex }),
      });
    } else if (field === 'themeColor') {
      openColorPicker(colorTrigger, {
        value: ctx.state.settings.themeColor || DEFAULT_CUSTOM_THEME_COLOR,
        label: t('Свой цвет темы'),
        closeLabel: t('Готово'),
        onInput: (hex) => {
          applyThemeColor(document.documentElement, hex, ctx.state.resolvedTheme);
          const code = colorTrigger.querySelector('[data-theme-color-code]');
          if (code) code.textContent = hex.toUpperCase();
        },
        onChange: (hex) => ctx.setSetting({ themeColor: hex }),
      });
    }
    return;
  }
  const selectTrigger = event.target.closest('[data-select-trigger="trayRecentLimit"]');
  if (selectTrigger) {
    const options = [3, 4, 5, 6, 7, 8].map((n) => ({ value: n, label: String(n) }));
    openSelectMenu(selectTrigger, {
      options,
      value: Number(ctx.state.settings.trayRecentLimit) || 5,
      align: 'end',
      onSelect: (value) => ctx.setSetting({ trayRecentLimit: Number(value) }),
    });
    return;
  }
  const preset = event.target.closest('[data-accent-preset]');
  if (preset) {
    await ctx.setSetting({ accentColor: preset.dataset.accentPreset });
    return;
  }
  const themePreset = event.target.closest('[data-theme-color]');
  if (themePreset) {
    await ctx.setSetting({ themeColor: themePreset.dataset.themeColor || '' });
    return;
  }
  const countryBtn = event.target.closest('[data-country-display]');
  if (countryBtn) {
    await ctx.setSetting({ countryDisplay: countryBtn.dataset.countryDisplay });
    return;
  }
  const themeBtn = event.target.closest('[data-theme-option]');
  if (themeBtn) {
    const id = themeBtn.dataset.themeOption;
    // Тема Custom требует цвет темы: если он не выбран, подставляем базовый синий.
    if (id === 'custom' && !normalizeHexColor(ctx.state.settings.themeColor)) {
      await ctx.setSetting({ theme: 'custom', themeColor: DEFAULT_CUSTOM_THEME_COLOR });
    } else {
      ctx.changeTheme(id);
    }
    return;
  }
  const toggle = event.target.closest('[data-setting]');
  if (toggle) {
    const key = toggle.dataset.setting;
    const current = Boolean(ctx.state.settings[key]);
    await ctx.setSetting({ [key]: !current });
    return;
  }
  const vacBtn = event.target.closest('[data-vac-display]');
  if (vacBtn) {
    await ctx.setSetting({ vacDisplay: vacBtn.dataset.vacDisplay });
    return;
  }
  const colBtn = event.target.closest('[data-column-toggle]');
  if (colBtn) {
    const key = colBtn.dataset.columnToggle;
    const current = Array.isArray(ctx.state.settings.visibleColumns) ? ctx.state.settings.visibleColumns : [];
    const set = new Set(current);
    if (set.has(key)) set.delete(key); else set.add(key);
    const next = COLUMN_DEFS.map((column) => column.key).filter((columnKey) => set.has(columnKey));
    await ctx.setSetting({ visibleColumns: next });
    return;
  }
  const btn = event.target.closest('[data-settings-action]');
  if (!btn) return;
  const action = btn.dataset.settingsAction;
  if (action === 'choose-steam') {
    await ctx.chooseSteamPath();
  } else if (action === 'open-data') {
    ctx.openDataFolder();
  } else if (action === 'open-backups') {
    ctx.openBackupsFolder();
  } else if (action === 'export-txt') {
    ctx.exportAccounts(null, 'txt');
  } else if (action === 'export-json') {
    ctx.exportAccounts(null, 'json');
  } else if (action === 'clear-all') {
    ctx.confirmClearAll();
  } else if (action === 'open-customize') {
    ctx.openColumnsModal();
  } else if (action === 'check-updates') {
    try {
      const state = await api.updates.check();
      if (state) applyUpdateState(state);
    } catch (err) {
      toast(cleanError(err), 'error');
    }
  } else if (action === 'open-update') {
    openUpdateModal();
  } else if (action === 'open-updates-folder') {
    try { await api.updates.openFolder(); } catch (err) { toast(cleanError(err), 'error'); }
  } else if (action === 'unskip-update') {
    try {
      const state = await api.updates.unskip();
      if (state) applyUpdateState(state);
    } catch (err) {
      toast(cleanError(err), 'error');
    }
  }
}

function onChange() {}

function onInput() {}

function render() {
  lastSignature = '';
  return `
    <div class="page-head">
      <div class="page-head-main">
        <h1 class="page-title">${esc(t('Настройки'))}</h1>
      </div>
    </div>
    <div class="settings-layout" id="settings-content"></div>
  `;
}

function mount(ctx) {
  refresh(ctx, true);
  const view = document.getElementById('view');
  if (!view) return;
  const clickHandler = (event) => onClick(ctx, event);
  const changeHandler = (event) => onChange(ctx, event);
  const inputHandler = (event) => onInput(ctx, event);
  view.addEventListener('click', clickHandler);
  view.addEventListener('change', changeHandler);
  view.addEventListener('input', inputHandler);
  bound = { view, clickHandler, changeHandler, inputHandler };
}

function update(ctx) {
  refresh(ctx);
}

function destroy() {
  closeColorPicker();
  closeSelectMenu();
  lastSignature = '';
  if (!bound) return;
  bound.view.removeEventListener('click', bound.clickHandler);
  bound.view.removeEventListener('change', bound.changeHandler);
  bound.view.removeEventListener('input', bound.inputHandler);
  bound = null;
}

export const settingsView = { render, mount, update, destroy };
