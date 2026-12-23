import { icon } from './icons.js';
import { t, getLang, translateMainMessage } from './i18n.js';

export const api = window.switcher;

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const AVATAR_PALETTES = [
  ['#ff9a4d', '#e8590c'],
  ['#5b8def', '#3451b2'],
  ['#2fb89a', '#0f766e'],
  ['#a78bfa', '#6d4bd8'],
  ['#f472a6', '#be2f6c'],
  ['#f2b84b', '#c27a0a'],
  ['#38bdf8', '#0b76a8'],
  ['#94a3b8', '#475569'],
];

export function hashString(text) {
  let hash = 0;
  const str = String(text || '');
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function avatarGradient(seed) {
  const palette = AVATAR_PALETTES[hashString(seed) % AVATAR_PALETTES.length];
  return `linear-gradient(135deg, ${palette[0]} 0%, ${palette[1]} 100%)`;
}

export function initials(name) {
  const clean = String(name || '').replace(/[@_\-.]+/g, ' ').trim();
  if (!clean) return '?';
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * Аватар: настоящая картинка из кэша Steam поверх цветного круга с инициалами.
 * Если картинка ещё не загружена или недоступна, виден круг с инициалами.
 */
export function avatarHtml(account, size = 'md', extra = '') {
  const seed = account?.login || account?.persona || account?.id || 'account';
  const label = initials(account?.persona || account?.login || '?');
  const url = account?.avatarUrl || '';
  const sizeClass = `avatar-${size}`;
  const fallback = `<span class="avatar-fallback">${esc(label)}</span>`;
  const image = url ? `<img class="avatar-img" src="${esc(url)}" alt="" draggable="false" decoding="async">` : '';
  return `<span class="avatar ${sizeClass} ${extra}" style="background:${avatarGradient(seed)}" aria-hidden="true">${fallback}${image}</span>`;
}

function localeTag() {
  return getLang() === 'en' ? 'en-US' : 'ru-RU';
}

export function formatDate(value, withTime = false) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const options = withTime
    ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat(localeTag(), options).format(date).replace(' г.', '');
}

export function formatRelative(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const en = getLang() === 'en';
  const diff = Date.now() - date.getTime();
  const day = 86400000;
  if (diff < 60000) return en ? 'just now' : 'только что';
  if (diff < 3600000) return en ? `${Math.floor(diff / 60000)} min ago` : `${Math.floor(diff / 60000)} мин назад`;
  if (diff < day) return en ? `${Math.floor(diff / 3600000)} h ago` : `${Math.floor(diff / 3600000)} ч назад`;
  if (diff < day * 2) return en ? 'yesterday' : 'вчера';
  if (diff < day * 7) return en ? `${Math.floor(diff / day)} d ago` : `${Math.floor(diff / day)} дн назад`;
  return formatDate(value);
}

export function plural(n, one, few, many) {
  const abs = Math.abs(Number(n) || 0) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

const SOURCE_KEYS = {
  steam: 'Steam',
  steamdata: 'SteamData',
  sda: 'SDA',
  text: 'Текст',
  manual: 'Вручную',
};

export function sourceLabels(account) {
  const list = Array.isArray(account.sources) ? account.sources : [];
  const ordered = ['manual', 'text', 'sda', 'steamdata', 'steam'].filter((item) => list.includes(item));
  const labels = ordered.map((item) => t(SOURCE_KEYS[item] || item));
  if (account.savedSession) labels.push(t('Сессия'));
  return labels;
}

export function primarySource(account) {
  const list = Array.isArray(account.sources) ? account.sources : [];
  if (list.includes('manual')) return { key: 'manual', label: t('Вручную') };
  if (list.includes('sda') && !list.includes('steam')) return { key: 'sda', label: t('SDA maFile') };
  if (list.includes('steam')) return { key: 'steam', label: t('Steam') };
  if (list.includes('steamdata')) return { key: 'steamdata', label: t('SteamData') };
  if (list.includes('text')) return { key: 'text', label: t('Текст') };
  return { key: 'manual', label: t('Вручную') };
}

export function cleanError(error) {
  let message = error && error.message ? String(error.message) : t('Неизвестная ошибка');
  message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '');
  message = message.replace(/^Error:\s*/i, '');
  return translateMainMessage(message);
}

export function debounce(fn, ms = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function isValidUrl(value) {
  return /^https?:\/\/\S+$/i.test(String(value || '').trim());
}

export function isJsonObjectString(value) {
  const text = String(value || '').trim();
  return text.startsWith('{') && text.endsWith('}');
}

export function toast(message, type = 'success', timeout = 3400) {
  const container = document.getElementById('toasts');
  if (!container) return;
  const iconName = type === 'error' ? 'alert-triangle' : type === 'info' ? 'info' : 'check-circle';
  const element = document.createElement('div');
  element.className = `toast toast-${type}`;
  element.innerHTML = `<span class="toast-icon">${icon(iconName, 18)}</span><span class="toast-text">${esc(message)}</span>`;
  container.appendChild(element);
  requestAnimationFrame(() => element.classList.add('show'));
  const remove = () => {
    element.classList.remove('show');
    element.classList.add('hide');
    setTimeout(() => element.remove(), 220);
  };
  element.addEventListener('click', remove);
  setTimeout(remove, timeout);
  while (container.children.length > 4) container.firstElementChild.remove();
}

export async function copyToClipboard(text, message = t('Скопировано в буфер обмена')) {
  try {
    await api.app.copy(String(text ?? ''));
    toast(message, 'success', 2200);
    return true;
  } catch (err) {
    toast(cleanError(err), 'error');
    return false;
  }
}

export function openExternal(url) {
  if (!isValidUrl(url)) {
    toast(t('Ссылка имеет неверный формат'), 'error');
    return;
  }
  api.app.openExternal(url).catch((err) => toast(cleanError(err), 'error'));
}

/* -------------------------------------------------------------------------- */
/*  Акцентный цвет                                                            */
/* -------------------------------------------------------------------------- */

export const ACCENT_PRESETS = [
  { id: 'orange', color: '#f48120', label: 'Оранжевый' },
  { id: 'blue', color: '#3b82f6', label: 'Синий' },
  { id: 'violet', color: '#7c5cf0', label: 'Фиолетовый' },
  { id: 'green', color: '#16a34a', label: 'Зелёный' },
  { id: 'teal', color: '#0d9488', label: 'Бирюзовый' },
  { id: 'pink', color: '#ec4899', label: 'Розовый' },
  { id: 'red', color: '#e5484d', label: 'Красный' },
  { id: 'slate', color: '#64748b', label: 'Графитовый' },
];

export const THEME_COLOR_PRESETS = [
  { id: 'blue', color: '#3b82f6', label: 'Синий' },
  { id: 'violet', color: '#7c5cf0', label: 'Фиолетовый' },
  { id: 'green', color: '#10b981', label: 'Зелёный' },
  { id: 'teal', color: '#0d9488', label: 'Бирюзовый' },
  { id: 'pink', color: '#ec4899', label: 'Розовый' },
  { id: 'amber', color: '#f59e0b', label: 'Янтарный' },
  { id: 'red', color: '#ef4444', label: 'Красный' },
  { id: 'slate', color: '#64748b', label: 'Графитовый' },
];

export function normalizeHexColor(value) {
  const text = String(value || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.toLowerCase();
  if (/^[0-9a-fA-F]{6}$/.test(text)) return `#${text.toLowerCase()}`;
  if (/^#[0-9a-fA-F]{3}$/.test(text)) {
    return `#${text.slice(1).split('').map((ch) => ch + ch).join('').toLowerCase()}`;
  }
  return '';
}

function hexToRgb(hex) {
  const value = normalizeHexColor(hex) || '#f48120';
  return {
    r: parseInt(value.slice(1, 3), 16),
    g: parseInt(value.slice(3, 5), 16),
    b: parseInt(value.slice(5, 7), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const part = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function mix(hex, targetHex, weight) {
  const a = hexToRgb(hex);
  const b = hexToRgb(targetHex);
  return rgbToHex({
    r: a.r + (b.r - a.r) * weight,
    g: a.g + (b.g - a.g) * weight,
    b: a.b + (b.b - a.b) * weight,
  });
}

function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Вычисляет CSS-переменные акцента для светлой/тёмной темы и применяет их к корню документа.
 */
export function applyAccentColor(root, hex, resolvedTheme) {
  const base = normalizeHexColor(hex) || '#f48120';
  const dark = resolvedTheme === 'dark';
  const top = mix(base, '#ffffff', dark ? 0.2 : 0.12);
  const bottom = mix(base, '#000000', dark ? 0.04 : 0.08);
  const borderStrong = mix(base, '#000000', 0.16);
  const soft = dark ? rgba(base, 0.15) : mix(base, '#ffffff', 0.89);
  const soft2 = dark ? rgba(base, 0.24) : mix(base, '#ffffff', 0.78);
  const softBorder = dark ? rgba(base, 0.38) : mix(base, '#ffffff', 0.6);
  const textColor = dark ? mix(base, '#ffffff', 0.42) : mix(base, '#000000', 0.26);
  const focus = rgba(base, dark ? 0.36 : 0.28);
  const vars = {
    '--accent': base,
    '--accent-bright': top,
    '--accent-strong': bottom,
    '--accent-top': top,
    '--accent-bottom': bottom,
    '--accent-border-strong': borderStrong,
    '--accent-soft': soft,
    '--accent-soft-2': soft2,
    '--accent-border': softBorder,
    '--accent-text': textColor,
    '--focus-ring': focus,
    '--accent-shadow': rgba(base, 0.3),
    '--bg-glow': rgba(base, dark ? 0.11 : 0.085),
  };
  if (root && root.style) {
    for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
  }
  return vars;
}

/* -------------------------------------------------------------------------- */
/*  Цвет темы (фон и поверхности)                                             */
/* -------------------------------------------------------------------------- */

const THEME_COLOR_VARS = [
  '--bg', '--surface', '--surface-2', '--surface-3', '--surface-hover', '--surface-inset',
  '--border', '--border-strong', '--border-soft',
  '--text', '--text-2', '--text-3', '--text-inverse',
];

function hexToHsl(hex) {
  const { r, g, b } = hexToRgb(hex);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  return { h: h * 360, s, l };
}

function hsl(h, s, lPercent) {
  const sat = Math.max(0, Math.min(1, s)) * 100;
  const light = Math.max(0, Math.min(100, lPercent)) / 100;
  const c = (1 - Math.abs(2 * light - 1)) * (sat / 100);
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hp < 1) [rn, gn, bn] = [c, x, 0];
  else if (hp < 2) [rn, gn, bn] = [x, c, 0];
  else if (hp < 3) [rn, gn, bn] = [0, c, x];
  else if (hp < 4) [rn, gn, bn] = [0, x, c];
  else if (hp < 5) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  const m = light - c / 2;
  return rgbToHex({ r: (rn + m) * 255, g: (gn + m) * 255, b: (bn + m) * 255 });
}

export const DEFAULT_CUSTOM_THEME_COLOR = '#3b82f6';

function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Тёмный ли оттенок: в теме Custom тёмные цвета дают тёмную палитру, светлые — светлую. */
export function isDarkThemeColor(hex) {
  const base = normalizeHexColor(hex);
  if (!base) return false;
  return relativeLuminance(base) < 0.5;
}

function themeColorVars(base, dark) {
  const { h, s } = hexToHsl(base);
  if (!dark) {
    const sat = Math.min(0.85, s * 0.75);
    return {
      '--bg': hsl(h, sat * 0.8, 95),
      '--surface': hsl(h, sat * 0.45, 99.5),
      '--surface-2': hsl(h, sat * 0.5, 98),
      '--surface-3': hsl(h, sat * 0.65, 94.5),
      '--surface-hover': hsl(h, sat * 0.6, 96.5),
      '--surface-inset': hsl(h, sat * 0.55, 96.5),
      '--border': hsl(h, sat * 0.6, 88),
      '--border-strong': hsl(h, sat * 0.6, 80),
      '--border-soft': hsl(h, sat * 0.55, 92.5),
      '--text': hsl(h, Math.min(0.35, sat * 0.4), 11),
      '--text-2': hsl(h, Math.min(0.22, sat * 0.3), 35),
      '--text-3': hsl(h, Math.min(0.15, sat * 0.25), 55),
      '--text-inverse': '#ffffff',
    };
  }
  const sat = Math.min(0.6, s * 0.8);
  return {
    '--bg': hsl(h, sat * 0.75, 6),
    '--surface': hsl(h, sat * 0.7, 9.5),
    '--surface-2': hsl(h, sat * 0.7, 11.5),
    '--surface-3': hsl(h, sat * 0.7, 14.5),
    '--surface-hover': hsl(h, sat * 0.7, 12),
    '--surface-inset': hsl(h, sat * 0.7, 8),
    '--border': hsl(h, sat * 0.6, 19),
    '--border-strong': hsl(h, sat * 0.55, 27),
    '--border-soft': hsl(h, sat * 0.55, 15),
    '--text': hsl(h, Math.min(0.25, sat * 0.4), 95),
    '--text-2': hsl(h, Math.min(0.18, sat * 0.35), 74),
    '--text-3': hsl(h, Math.min(0.14, sat * 0.3), 58),
    '--text-inverse': hsl(h, sat * 0.4, 6),
  };
}

/** Палитра для предпросмотра (свотч темы Custom): { dark, vars }. */
export function themeColorPreview(hex) {
  const base = normalizeHexColor(hex) || DEFAULT_CUSTOM_THEME_COLOR;
  const dark = isDarkThemeColor(base);
  return { dark, vars: themeColorVars(base, dark) };
}

/**
 * Применяет пользовательский цвет темы: из выбранного оттенка строятся фон, поверхности,
 * границы и текст для светлой или тёмной темы. Пустое значение возвращает стандартную палитру.
 */
export function applyThemeColor(root, hex, resolvedTheme) {
  const base = normalizeHexColor(hex);
  if (!root || !root.style) return null;
  if (!base) {
    for (const key of THEME_COLOR_VARS) root.style.removeProperty(key);
    return null;
  }
  const vars = themeColorVars(base, resolvedTheme === 'dark');
  for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
  return vars;
}
