import {
  api, normalizeHexColor, applyAccentColor, applyThemeColor, isDarkThemeColor, DEFAULT_CUSTOM_THEME_COLOR,
} from './utils.js';

const params = new URLSearchParams(window.location.search);
let lang = params.get('lang') === 'en' ? 'en' : 'ru';

const TEXTS = {
  ru: { status: 'Проверяем последнюю версию…', close: 'Закрыть', langButton: 'EN' },
  en: { status: 'Checking the latest version…', close: 'Close', langButton: 'RU' },
};

function resolvedTheme() {
  const pref = params.get('theme') || 'light';
  if (pref === 'system') return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  if (pref === 'custom') {
    const color = params.get('themeColor') || DEFAULT_CUSTOM_THEME_COLOR;
    return isDarkThemeColor(color) ? 'dark' : 'light';
  }
  return pref === 'dark' ? 'dark' : 'light';
}

function applyVisuals() {
  const theme = resolvedTheme();
  document.documentElement.dataset.theme = theme;
  document.documentElement.lang = lang;
  const pref = params.get('theme') || 'light';
  const themeColor = pref === 'custom' ? (params.get('themeColor') || DEFAULT_CUSTOM_THEME_COLOR) : '';
  applyThemeColor(document.documentElement, themeColor, theme);
  applyAccentColor(document.documentElement, params.get('accent') || '#f48120', theme);
  const status = document.getElementById('splash-status');
  const langBtn = document.getElementById('splash-lang');
  const closeBtn = document.getElementById('splash-close');
  if (status) status.textContent = TEXTS[lang].status;
  if (langBtn) langBtn.textContent = TEXTS[lang].langButton;
  if (closeBtn) closeBtn.setAttribute('aria-label', TEXTS[lang].close);
}

const version = document.getElementById('splash-version');
if (version) version.textContent = params.get('version') ? `v${params.get('version')}` : '';

document.getElementById('splash-lang')?.addEventListener('click', () => {
  lang = lang === 'ru' ? 'en' : 'ru';
  applyVisuals();
});

document.getElementById('splash-close')?.addEventListener('click', () => {
  api?.splash?.close?.().catch?.(() => {});
});

applyVisuals();
