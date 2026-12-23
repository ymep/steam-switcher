import { icon } from '../icons.js';
import { t, tp, getLang } from '../i18n.js';
import { countryInfo } from '../countries.js';
import {
  esc, avatarHtml, formatDate, formatRelative, primarySource, debounce,
} from '../utils.js';
import { openSelectMenu, selectTriggerHtml } from '../dropdown.js';

export const DEFAULT_CUSTOMIZE = Object.freeze({
  accountNameColor: '',
  accountLoginColor: '',
  securityIcons: true,
  securityLabels: true,
  securityGuardColor: '',
  securitySdaColor: '',
  securityTwofaColor: '',
  securityNoneColor: '',
  vacIcon: true,
  vacShowLabel: true,
  vacShowDate: true,
  vacShowDays: false,
  vacLiveText: '',
  vacBanText: '',
  vacPartOrder: ['icon', 'label', 'date', 'days'],
  vacDateOrder: 'dmy',
  vacDateSeparator: '.',
  vacDaysStyle: 'left',
  vacColor: '',
  vacCleanColor: '',
  countryCodeColor: '',
  flagGloss: true,
  flagPlacement: 'column',
  actionsStyle: 'both',
  actionsColor: '',
  sourceColor: '',
  tableHeaderColor: '',
  tableStriped: false,
  tableStickyHeader: true,
  tableStickyToolbar: true,
  tableRowLines: true,
});

const VAC_PART_TOKENS = ['icon', 'label', 'date', 'days', 'break'];

export function customizeOf(settings) {
  const merged = { ...DEFAULT_CUSTOMIZE, ...(settings?.customize || {}) };
  const rawOrder = Array.isArray(merged.vacPartOrder) ? merged.vacPartOrder : [];
  const order = [];
  for (const raw of rawOrder) {
    const token = String(raw || '');
    if (!VAC_PART_TOKENS.includes(token)) continue;
    if (token !== 'break' && order.includes(token)) continue;
    if (order.length >= 16) break;
    order.push(token);
  }
  for (const token of ['icon', 'label', 'date', 'days']) {
    if (!order.includes(token)) order.push(token);
  }
  merged.vacPartOrder = order;
  return merged;
}

export function columnOrderOf(settings) {
  const raw = Array.isArray(settings?.columnOrder) ? settings.columnOrder : [];
  const order = [];
  for (const value of raw) {
    if (COLUMN_DEFS.some((column) => column.key === value) && !order.includes(value)) order.push(value);
  }
  for (const column of COLUMN_DEFS) {
    if (!order.includes(column.key)) order.push(column.key);
  }
  return order;
}

function actionTextColor(hex) {
  const value = String(hex || "").replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return "#ffffff";
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? "#0b0e13" : "#ffffff";
}

const viewState = {
  query: '',
  filterId: 'all',
  sort: 'recent',
};

let lastListSignature = '';
const tableCache = { headKey: '', idsKey: '', rows: new Map() };

function tableHeadKey(ctx, cols) {
  const settings = ctx.state.settings || {};
  return JSON.stringify([[...cols].sort(), settings.columnOrder || [], Boolean(settings.compactRows), settings.columnWidths || {}, settings.customize || {}]);
}

function listSignature(ctx) {
  const settings = ctx.state.settings || {};
  try {
    return JSON.stringify([
      viewState.filterId, viewState.sort, viewState.query,
      settings.visibleColumns, settings.columnOrder, settings.vacDisplay, settings.countryDisplay,
      settings.showAvatars, settings.showLogin, settings.compactRows,
      settings.columnWidths, settings.customize, settings.accountFilters,
      ctx.state.steam?.running, ctx.state.steam?.current?.login,
      ctx.state.accounts,
    ]);
  } catch {
    return '';
  }
}

let bound = null;

export const FILTER_TYPE_LABELS = {
  favorite: 'Избранные',
  guard: 'С Steam Guard',
  noGuard: 'Без Steam Guard',
  steam: 'Steam',
  sda: 'SDA / maFile',
  vacBan: 'VAC Ban',
  noVacBan: 'Без VAC Ban',
  hasPassword: 'С паролем',
  noPassword: 'Без пароля',
  mafile: 'maFile',
  custom: 'Свой список',
};

export const FILTER_TYPES = Object.keys(FILTER_TYPE_LABELS);

export const COLUMN_DEFS = [
  { key: 'steamId', label: 'Steam ID' },
  { key: 'email', label: 'Email' },
  { key: 'security', label: 'Безопасность' },
  { key: 'vac', label: 'VAC' },
  { key: 'source', label: 'Источник' },
  { key: 'country', label: 'Страна' },
];

const COLUMN_CLASS = {
  steamId: 'steamid', email: 'email', security: 'security', vac: 'vac', source: 'source', country: 'country',
};

const MIN_COL_WIDTHS = {
  account: 132, steamId: 100, email: 110, security: 92, vac: 104, source: 96, country: 76, actions: 86,
};

function columnStyle(widths, key) {
  const value = Number(widths?.[key]);
  return Number.isFinite(value) && value >= 40 ? ` style="width:${Math.round(value)}px"` : '';
}

function resizerHtml(key) {
  return `<span class="col-resizer" data-resize-col="${key}" title="${esc(t('Потяните, чтобы изменить ширину. Двойной клик — вернуть автоширину'))}"></span>`;
}

function flagButtonHtml(info, cfg) {
  if (!info?.flag || !info.code) return "";
  const code = String(info.code || "").toLowerCase();
  return `<button class="flag-btn ${cfg.flagGloss ? "" : "no-gloss"}" type="button" data-action="copy-country" data-country-code="${esc(info.code)}" title="${esc(t("Скопировать код страны"))}: ${esc(info.code)}" aria-label="${esc(t("Скопировать код страны"))}: ${esc(info.code)}"><img class="flag-img" src="assets/flags/${esc(code)}.svg" alt="" draggable="false" decoding="async"></button>`;
}

function countryParts(account, mode, cfg) {
  const raw = account?.country || "";
  if (!raw) return null;
  const info = countryInfo(raw, getLang());
  const title = info ? `${info.name}${info.code ? ` · ${info.code}` : ""}` : raw;
  const codeStyle = cfg.countryCodeColor ? ` style="color:${esc(cfg.countryCodeColor)}"` : "";
  if (mode === "name" || !info?.code) {
    return { title, inner: `<span class="country-name"${codeStyle}>${esc(raw)}</span>`, info };
  }
  const flag = flagButtonHtml(info, cfg);
  const codeHtml = `<span class="country-code"${codeStyle}>${esc(info.code)}</span>`;
  const inner = mode === "flag" ? flag : mode === "code" ? codeHtml : `${flag}${codeHtml}`;
  return { title, inner, info };
}

function countryCellHtml(account, mode = "flag-code", custom = null) {
  const cfg = { ...DEFAULT_CUSTOMIZE, ...(custom || {}) };
  const raw = account.country || "";
  if (!raw) return `<div class="cell-text empty">—</div>`;
  const parts = countryParts(account, mode, cfg);
  if (!parts || !parts.inner) return `<div class="cell-text empty">—</div>`;
  if (mode === "name" || !parts.info?.code) {
    return `<div class="cell-text" title="${esc(parts.title)}">${parts.inner}</div>`;
  }
  return `<div class="country-cell" title="${esc(parts.title)}">${parts.inner}</div>`;
}

function countryInlineHtml(account, mode, cfg) {
  const parts = countryParts(account, mode, cfg);
  if (!parts || !parts.inner) return "";
  return `<span class="acc-inline-country" title="${esc(parts.title)}">${parts.inner}</span>`;
}

function countryUnderAvatarHtml(account, mode, cfg) {
  const raw = account?.country || "";
  if (!raw) return "";
  const info = countryInfo(raw, getLang());
  const title = info ? `${info.name}${info.code ? ` · ${info.code}` : ""}` : raw;
  if (!info?.code) return "";
  const codeStyle = cfg.countryCodeColor ? ` style="color:${esc(cfg.countryCodeColor)}"` : "";
  const flag = flagButtonHtml(info, cfg);
  const codeHtml = `<span class="country-code"${codeStyle}>${esc(info.code)}</span>`;
  let inner;
  if (mode === "code" || mode === "name") inner = codeHtml;
  else inner = flag || codeHtml;
  return `<span class="avatar-flag" title="${esc(title)}">${inner}</span>`;
}

function isSteamSource(account) {
  return Boolean(account.isCurrent || account.savedSession || (account.sources || []).includes('steam'));
}

export function accountPassesFilterType(account, type, filter = null) {
  switch (type) {
    case 'favorite': return Boolean(account.favorite);
    case 'guard': return Boolean(account.guardReady);
    case 'noGuard': return !account.guardReady;
    case 'steam': return isSteamSource(account);
    case 'sda': return Boolean(account.hasIdentitySecret || (account.sources || []).includes('sda') || account.hasMfaFile);
    case 'vacBan': return account.vacBanned === true;
    case 'noVacBan': return account.vacBanned === false;
    case 'hasPassword': return Boolean(account.hasPassword);
    case 'noPassword': return !account.hasPassword;
    case 'mafile': return Boolean(account.inlineMaFile || account.hasMfaFile || account.hasIdentitySecret);
    case 'custom': return Array.isArray(filter?.accountIds) && filter.accountIds.includes(account.id);
    default: return true;
  }
}

export function accountPassesFilter(account, filter) {
  if (!filter) return true;
  return accountPassesFilterType(account, filter.type, filter);
}

export function filterLabel(filter) {
  return filter.name || t(FILTER_TYPE_LABELS[filter.type] || '');
}

export function filterCount(ctx, filter) {
  if (!filter) return ctx.state.accounts.length;
  return ctx.state.accounts.filter((account) => accountPassesFilter(account, filter)).length;
}

function matchesQuery(account, query) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = [account.login, account.persona, account.email, account.steamId64, account.country, account.note]
    .filter(Boolean).join(' ').toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function sortAccounts(list) {
  const result = [...list];
  const time = (value) => Date.parse(value || 0) || 0;
  if (viewState.sort === 'name') {
    result.sort((a, b) => (a.persona || a.login).localeCompare(b.persona || b.login));
  } else if (viewState.sort === 'login') {
    result.sort((a, b) => (a.login || '').localeCompare(b.login || ''));
  } else if (viewState.sort === 'guard') {
    result.sort((a, b) => Number(b.guardReady) - Number(a.guardReady) || (a.persona || a.login).localeCompare(b.persona || b.login));
  } else if (viewState.sort === 'added') {
    result.sort((a, b) => time(b.createdAt) - time(a.createdAt));
  } else {
    result.sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return Math.max(time(b.lastUsedAt), time(b.updatedAt)) - Math.max(time(a.lastUsedAt), time(a.updatedAt));
    });
  }
  return result;
}

function activeFilter(ctx) {
  const filters = ctx.state.settings.accountFilters || [];
  return filters.find((filter) => filter.id === viewState.filterId) || null;
}

function filteredAccounts(ctx) {
  const { state } = ctx;
  let list = state.accounts;
  const filter = activeFilter(ctx);
  if (filter) list = list.filter((account) => accountPassesFilter(account, filter));
  list = list.filter((account) => matchesQuery(account, viewState.query));
  return sortAccounts(list);
}

function pluralRu(n, one, few, many) {
  const abs = Math.abs(Number(n) || 0) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

function shortDate(value, custom = null) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  const cfg = custom || DEFAULT_CUSTOMIZE;
  const pad = (n) => String(n).padStart(2, "0");
  const dd = pad(date.getDate());
  const mm = pad(date.getMonth() + 1);
  const yyyy = String(date.getFullYear());
  const rawSep = cfg.vacDateSeparator;
  const separator = rawSep === undefined || rawSep === "" ? "." : String(rawSep);
  const order = cfg.vacDateOrder || "dmy";
  let parts;
  if (order === "mdy") parts = [mm, dd, yyyy];
  else if (order === "ymd") parts = [yyyy, mm, dd];
  else parts = [dd, mm, yyyy];
  return parts.join(separator);
}

function vacDurationParts(until, nowMs = Date.now()) {
  const ms = Date.parse(until || "");
  if (!Number.isFinite(ms)) return null;
  const totalMinutes = Math.max(0, Math.ceil((ms - nowMs) / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return { days, hours, minutes };
}

function vacDaysText(until, nowMs = Date.now(), custom = null) {
  const parts = vacDurationParts(until, nowMs);
  if (!parts) return "";
  const cfg = custom || DEFAULT_CUSTOMIZE;
  const style = cfg.vacDaysStyle || "left";
  const en = getLang() === "en";
  if (style === "compact") {
    const u = en ? ["d", "h", "m"] : ["д", "ч", "м"];
    const out = [];
    if (parts.days) out.push(`${parts.days}${u[0]}`);
    if (parts.hours) out.push(`${parts.hours}${u[1]}`);
    if (parts.minutes || !out.length) out.push(`${parts.minutes}${u[2]}`);
    return out.join(" ");
  }
  if (style === "full") {
    const out = [];
    if (en) {
      if (parts.days) out.push(`${parts.days} ${parts.days === 1 ? "day" : "days"}`);
      if (parts.hours) out.push(`${parts.hours} ${parts.hours === 1 ? "hour" : "hours"}`);
      if (parts.minutes || !out.length) out.push(`${parts.minutes} ${parts.minutes === 1 ? "minute" : "minutes"}`);
    } else {
      if (parts.days) out.push(`${parts.days} ${pluralRu(parts.days, "день", "дня", "дней")}`);
      if (parts.hours) out.push(`${parts.hours} ${pluralRu(parts.hours, "час", "часа", "часов")}`);
      if (parts.minutes || !out.length) out.push(`${parts.minutes} ${pluralRu(parts.minutes, "минута", "минуты", "минут")}`);
    }
    return out.join(" ");
  }
  // Стиль по умолчанию: «осталось 30 дн. 5 ч 10 мин.» / «30d 5h 10m left».
  if (en) {
    const out = [];
    if (parts.days) out.push(`${parts.days}d`);
    if (parts.hours) out.push(`${parts.hours}h`);
    if (parts.minutes || !out.length) out.push(`${parts.minutes}m`);
    return `${out.join(" ")} left`;
  }
  const out = [];
  if (parts.days) out.push(`${parts.days} дн.`);
  if (parts.hours) out.push(`${parts.hours} ч`);
  if (parts.minutes || !out.length) out.push(`${parts.minutes} мин.`);
  return `осталось ${out.join(" ")}`;
}

function vacBadgeHtml({ tone, label, dateText = "", daysText = "", title, size = 11, custom = null }) {
  const cfg = custom || DEFAULT_CUSTOMIZE;
  const cls = tone === "clean"
    ? "badge badge-success-soft badge-vac"
    : tone === "danger"
      ? "badge badge-danger badge-vac"
      : "badge badge-muted badge-vac";
  const iconHtml = tone === "danger"
    ? (cfg.vacIcon ? icon("alert-triangle", size) : "")
    : tone === "clean"
      ? (cfg.vacIcon ? icon("shield-check", size) : "")
      : "";
  const otherVisible = Boolean(iconHtml || dateText || daysText);
  const showLabel = cfg.vacShowLabel !== false || !otherVisible;
  const labelHtml = showLabel ? `<span class="badge-label">${esc(label)}</span>` : "";
  const dateHtml = dateText ? `<span class="badge-date">${esc(dateText)}</span>` : "";
  const daysHtml = daysText ? `<span class="badge-days">${esc(daysText)}</span>` : "";
  const customColor = tone === "danger" ? cfg.vacColor : tone === "clean" ? cfg.vacCleanColor : "";
  const styleAttr = customColor ? ` style="${tone === "danger" ? "--vac-color" : "--vac-clean-color"}:${esc(customColor)}"` : "";
  const customCls = customColor ? " has-custom" : "";

  // Части плашки можно скрывать и перетаскивать в любом порядке, добавляя переносы строки.
  const parts = { icon: iconHtml, label: labelHtml, date: dateHtml, days: daysHtml };
  const order = Array.isArray(cfg.vacPartOrder) && cfg.vacPartOrder.length ? cfg.vacPartOrder : DEFAULT_CUSTOMIZE.vacPartOrder;
  const tokens = [];
  for (const raw of order) {
    const token = String(raw || "");
    if (token === "break" || Object.prototype.hasOwnProperty.call(parts, token)) tokens.push(token);
  }
  for (const key of ["icon", "label", "date", "days"]) {
    if (!tokens.includes(key)) tokens.push(key);
  }
  const sequence = [];
  for (const token of tokens) {
    if (token === "break") sequence.push({ type: "break" });
    else if (parts[token]) sequence.push({ type: "part", html: parts[token] });
  }
  // Оставляем только осмысленные переносы: между видимыми частями, без ведущих/хвостовых/подряд идущих.
  const cleaned = [];
  for (let i = 0; i < sequence.length; i += 1) {
    const item = sequence[i];
    if (item.type === "break") {
      const hasBefore = cleaned.some((entry) => entry.type === "part");
      const hasAfter = sequence.slice(i + 1).some((entry) => entry.type === "part");
      const last = cleaned[cleaned.length - 1];
      if (hasBefore && hasAfter && last && last.type !== "break") cleaned.push(item);
    } else {
      cleaned.push(item);
    }
  }
  const hasBreak = cleaned.some((entry) => entry.type === "break");
  const inner = cleaned.map((entry) => (entry.type === "break" ? '<span class="badge-break"></span>' : entry.html)).join("");
  return `<span class="${cls}${customCls}${hasBreak ? " has-break" : ""}"${styleAttr} title="${esc(title)}">${inner}</span>`;
}

function cleanStatusBadge(label, size, custom) {
  return vacBadgeHtml({ tone: "clean", label, title: `${label}: ${t("чисто")}`, size, custom });
}

function unknownStatusBadge(label, custom) {
  return vacBadgeHtml({ tone: "unknown", label, title: `${label}: ${t("неизвестно")}`, custom });
}

function dangerVacBadge(label, dateText, daysText, title, size, custom) {
  return vacBadgeHtml({ tone: "danger", label, dateText, daysText, title, size, custom });
}

export function vacBadges(account, size = 11, mode = "live", custom = null, nowMs = Date.now()) {
  if (mode === "off") return "";
  const cfg = customizeOf({ customize: custom || {} });
  const liveLabel = String(cfg.vacLiveText || "").trim() || "VAC Live";
  const banLabel = String(cfg.vacBanText || "").trim() || "VAC Ban";
  const checked = account.profileCheckedAt;
  const live = account.vacLive === true;
  const banned = account.vacBanned === true;
  const until = account.vacUntil || account.profile?.vacUntil || account.profile?.vacBanEnd || "";
  const checkedShort = shortDate(checked, cfg);
  const untilShort = shortDate(until, cfg);
  const checkedFull = formatDate(checked, true);
  const untilFull = formatDate(until, true);
  const titleFor = (label) => {
    const parts = [`${label}: ${t("обнаружен")}`];
    if (untilFull !== "-") parts.push(`${t("окончание бана")} ${untilFull}`);
    if (checkedFull !== "-") parts.push(`${t("проверено")} ${checkedFull}`);
    return parts.join(" · ");
  };
  const dateFor = (withCheckedFallback) => {
    if (cfg.vacShowDate === false) return "";
    if (untilShort) return `${t("до")} ${untilShort}`;
    return withCheckedFallback ? checkedShort : "";
  };
  const daysFor = () => (cfg.vacShowDays && until ? vacDaysText(until, nowMs, cfg) : "");

  if (mode === "all") {
    if ((account.vacBanned === null || account.vacBanned === undefined)
      && (account.vacLive === null || account.vacLive === undefined)) {
      return vacBadgeHtml({ tone: "unknown", label: "VAC —", title: t("Нет данных"), custom: cfg });
    }
    const parts = [];
    if (live) {
      parts.push(dangerVacBadge(liveLabel, dateFor(true), daysFor(), titleFor(liveLabel), size, cfg));
    } else if (account.vacLive === false) {
      parts.push(cleanStatusBadge(liveLabel, size, cfg));
    } else if (banned) {
      parts.push(unknownStatusBadge(liveLabel, cfg));
    }
    if (banned) {
      parts.push(dangerVacBadge(banLabel, dateFor(false), daysFor(), titleFor(banLabel), size, cfg));
    } else if (account.vacBanned === false) {
      parts.push(cleanStatusBadge(banLabel, size, cfg));
    } else if (live) {
      parts.push(unknownStatusBadge(banLabel, cfg));
    }
    return parts.join("");
  }

  // Режим по умолчанию: только реальные баны (VAC Live или VAC Ban). Чистые профили не занимают место.
  if (live) {
    return dangerVacBadge(liveLabel, dateFor(true), daysFor(), titleFor(liveLabel), size, cfg);
  }
  if (banned) {
    return dangerVacBadge(banLabel, dateFor(false), daysFor(), titleFor(banLabel), size, cfg);
  }
  return "";
}

function visibleColumns(ctx) {
  const settings = ctx.state.settings || {};
  const list = Array.isArray(settings.visibleColumns) ? settings.visibleColumns : [];
  const set = new Set(list);
  if (settings.vacDisplay === 'off') set.delete('vac');
  if (customizeOf(settings).flagPlacement !== 'column') set.delete('country');
  return set;
}

function orderedColumnKeys(ctx) {
  const cols = visibleColumns(ctx);
  return columnOrderOf(ctx.state.settings || {}).filter((key) => cols.has(key));
}

/* -------------------------------------------------------------------------- */
/*  Таблица                                                                   */
/* -------------------------------------------------------------------------- */

function securityTagsHtml(account, cfg) {
  const secColor = (color) => (color ? ` style="color:${esc(color)}"` : "");
  const security = [];
  const secLabel = cfg.securityLabels || !cfg.securityIcons;
  if (account.guardReady) security.push(`<span class="security-tag guard" title="Steam Guard"${secColor(cfg.securityGuardColor)}>${cfg.securityIcons ? icon("shield-check", 12) : ""}${secLabel ? "<span>Guard</span>" : ""}</span>`);
  if (account.hasIdentitySecret) security.push(`<span class="security-tag sda" title="SDA"${secColor(cfg.securitySdaColor)}><span>SDA</span></span>`);
  if (account.has2FaField) security.push(`<span class="security-tag twofa" title="2FA"${secColor(cfg.securityTwofaColor)}><span>2FA</span></span>`);
  if (!security.length) security.push(`<span class="security-tag none"${secColor(cfg.securityNoneColor)}>${cfg.securityIcons ? icon("shield", 12) : ""}${secLabel ? `<span>${esc(t("Нет Guard"))}</span>` : ""}</span>`);
  return security.join("");
}

function rowHtml(ctx, account) {
  const { state } = ctx;
  const settings = state.settings || {};
  const cfg = customizeOf(settings);
  const cols = visibleColumns(ctx);
  const selected = state.selection.has(account.id);
  const running = Boolean(state.steam?.running);
  const activeNow = Boolean(account.isCurrent && running);
  const showAvatars = settings.showAvatars !== false;
  const showLogin = settings.showLogin !== false;
  const security = securityTagsHtml(account, cfg);

  const source = primarySource(account);
  const sourceStyle = cfg.sourceColor ? ` style="color:${esc(cfg.sourceColor)}"` : "";
  let sourceHtml;
  if (activeNow) {
    sourceHtml = `<div class="source-line"><span class="source-chip"${sourceStyle}><span class="status-dot online"></span>${esc(t("В Steam"))}</span><span class="source-sub">${esc(source.label)}</span></div>`;
  } else if (account.isCurrent) {
    sourceHtml = `<div class="source-line"><span class="source-chip"${sourceStyle}><span class="status-dot warn"></span>${esc(t("Последний вход"))}</span><span class="source-sub">${esc(source.label)}</span></div>`;
  } else {
    const sub = account.lastUsedAt ? formatRelative(account.lastUsedAt) : account.savedSession ? t("сессия сохранена") : t("не входил");
    sourceHtml = `<div class="source-line"><span class="source-chip"${sourceStyle}><span class="status-dot offline"></span>${esc(source.label)}</span><span class="source-sub">${esc(sub)}</span></div>`;
  }

  const cells = [];
  for (const key of orderedColumnKeys(ctx)) {
    if (key === "steamId") cells.push(`<td class="col-steamid"><div class="cell-text">${account.steamId64 ? esc(account.steamId64) : "—"}</div></td>`);
    else if (key === "email") cells.push(`<td class="col-email"><div class="cell-text ${account.email ? "" : "empty"}" title="${esc(account.email || "")}">${account.email ? esc(account.email) : "—"}</div></td>`);
    else if (key === "security") cells.push(`<td class="col-security"><div class="security-tags">${security}</div></td>`);
    else if (key === "vac") cells.push(`<td class="col-vac"><div class="badges">${vacBadges(account, 11, settings.vacDisplay || "live", cfg)}</div></td>`);
    else if (key === "source") cells.push(`<td class="col-source">${sourceHtml}</td>`);
    else if (key === "country") cells.push(`<td class="col-country">${countryCellHtml(account, settings.countryDisplay || "flag-code", cfg)}</td>`);
  }

  const flagPlacement = cfg.flagPlacement || "column";
  const countryMode = settings.countryDisplay || "flag-code";
  const underAvatarHtml = flagPlacement === "under-avatar" ? countryUnderAvatarHtml(account, countryMode, cfg) : "";
  const beforeNameHtml = flagPlacement === "before-name" ? countryInlineHtml(account, countryMode, cfg) : "";
  const afterNameHtml = flagPlacement === "after-name" ? countryInlineHtml(account, countryMode, cfg) : "";
  const avatarCol = (showAvatars || underAvatarHtml)
    ? `<div class="acc-avatar-col">${showAvatars ? avatarHtml(account, "md") : ""}${underAvatarHtml}</div>`
    : "";

  const nameStyle = cfg.accountNameColor ? ` style="color:${esc(cfg.accountNameColor)}"` : "";
  const loginStyle = cfg.accountLoginColor ? ` style="color:${esc(cfg.accountLoginColor)}"` : "";
  const actStyle = cfg.actionsColor ? ` style="--act-color:${esc(cfg.actionsColor)};--act-text:${actionTextColor(cfg.actionsColor)}"` : "";
  const actCustom = cfg.actionsColor ? " has-custom" : "";
  const loginLabel = t("Войти");
  const activeLabel = t("В Steam");
  const styleMode = cfg.actionsStyle || "both";
  const switchInner = styleMode === "icon" ? icon("login", 13) : styleMode === "text" ? esc(loginLabel) : `${icon("login", 13)} ${esc(loginLabel)}`;
  const currentInner = styleMode === "icon" ? icon("check", 13) : styleMode === "text" ? esc(activeLabel) : `${icon("check", 13)} ${esc(activeLabel)}`;
  const actionBtn = activeNow
    ? `<button class="btn btn-xs btn-switch current style-${esc(styleMode)}" type="button" disabled title="${esc(activeLabel)}" aria-label="${esc(activeLabel)}">${currentInner}</button>`
    : `<button class="btn btn-xs btn-primary btn-switch style-${esc(styleMode)}${actCustom}" type="button" data-action="switch" data-id="${esc(account.id)}"${actStyle} title="${esc(loginLabel)}" aria-label="${esc(loginLabel)}">${switchInner}</button>`;

  return `
    <tr class="account-row ${activeNow ? "is-current" : ""} ${selected ? "selected" : ""}" data-id="${esc(account.id)}">
      <td class="col-check">
        <label class="checkbox" title="${esc(t("Выбрать"))}">
          <input type="checkbox" data-action="select-row" data-id="${esc(account.id)}" ${selected ? "checked" : ""} aria-label="${esc(t("Выбрать"))}">
          <span></span>
        </label>
      </td>
      <td class="col-account">
        <div class="acc-cell ${showAvatars ? "" : "no-avatar"}">
          ${avatarCol}
          <div class="acc-meta">
            <div class="acc-name-line">
              ${beforeNameHtml}
              <button class="acc-name" type="button" data-action="open-detail" data-id="${esc(account.id)}" title="${esc(account.persona || account.login)}"${nameStyle}>${esc(account.persona || account.login)}</button>
              ${afterNameHtml}
            </div>
            ${showLogin ? `<div class="acc-login" title="${esc(account.login)}"${loginStyle}>${esc(account.login)}</div>` : ""}
          </div>
        </div>
      </td>
      ${cells.join("")}
      <td class="col-actions">
        <div class="row-actions">${actionBtn}</div>
      </td>
    </tr>`;
}

export function customizePreviewHtml(settings, tab = "general", nowMs = Date.now()) {
  const cfg = customizeOf(settings || {});
  const liveSample = {
    id: "preview-live", login: "sample_live", persona: "Sample Live", accountUsername: "Sample Live",
    country: "Canada", guardReady: true, hasIdentitySecret: true, has2FaField: false,
    profileCheckedAt: new Date(nowMs - 3600000).toISOString(), vacLive: true, vacBanned: true,
    vacUntil: new Date(nowMs + 30 * 86400000).toISOString(), sources: ["steam"],
  };
  const banSample = {
    ...liveSample, id: "preview-ban", login: "sample_ban", persona: "Sample Ban",
    vacLive: false, vacBanned: true, vacUntil: new Date(nowMs + 3 * 86400000).toISOString(),
    hasIdentitySecret: false, has2FaField: true,
  };
  if (tab === "vac") {
    const cleanSample = { ...liveSample, vacLive: false, vacBanned: false, vacUntil: "" };
    const badges = [vacBadges(liveSample, 11, "live", cfg, nowMs), vacBadges(banSample, 11, "live", cfg, nowMs)];
    if ((settings?.vacDisplay || "live") === "all") badges.push(vacBadges(cleanSample, 11, "all", cfg, nowMs));
    return `<span class="preview-badges">${badges.join("")}</span>`;
  }
  if (tab === "security") {
    return `<span class="preview-badges"><span class="security-tags">${securityTagsHtml({ guardReady: true, hasIdentitySecret: true, has2FaField: true }, cfg)}</span><span class="security-tags">${securityTagsHtml({}, cfg)}</span></span>`;
  }
  if (tab === "country") {
    const mode = settings?.countryDisplay || "flag-code";
    const cell = countryCellHtml({ country: "Canada" }, mode, cfg);
    const under = cfg.flagPlacement === "under-avatar" ? countryUnderAvatarHtml({ country: "Canada" }, mode, cfg) : "";
    return `<span class="preview-country">${cell}${under ? `<span class="preview-under">${under}</span>` : ""}</span>`;
  }
  if (tab === "actions") {
    const styleMode = cfg.actionsStyle || "both";
    const loginLabel = t("Войти");
    const activeLabel = t("В Steam");
    const inner = styleMode === "icon" ? icon("login", 13) : styleMode === "text" ? esc(loginLabel) : `${icon("login", 13)} ${esc(loginLabel)}`;
    const activeInner = styleMode === "icon" ? icon("check", 13) : styleMode === "text" ? esc(activeLabel) : `${icon("check", 13)} ${esc(activeLabel)}`;
    const actStyle = cfg.actionsColor ? ` style="--act-color:${esc(cfg.actionsColor)};--act-text:${actionTextColor(cfg.actionsColor)}"` : "";
    return `<span class="preview-actions"><button class="btn btn-xs btn-primary btn-switch style-${esc(styleMode)}${cfg.actionsColor ? " has-custom" : ""}" type="button" tabindex="-1"${actStyle}>${inner}</button><button class="btn btn-xs btn-switch current style-${esc(styleMode)}" type="button" tabindex="-1">${activeInner}</button></span>`;
  }
  if (tab === "columns") {
    const cols = orderedColumnKeys({ state: { settings: settings || {} } });
    const labels = { steamId: "Steam ID", email: "Email", security: "Безопасность", vac: "VAC", source: "Источник", country: "Страна" };
    const all = ["Аккаунт", ...cols.map((key) => labels[key] || key), "Действия"];
    return `<span class="preview-columns">${all.map((label, index) => `<span class="preview-col-chip ${index === 0 || index === all.length - 1 ? "fixed" : ""}">${esc(t(label))}</span>`).join("")}</span>`;
  }
  const previewSettings = { ...(settings || {}), visibleColumns: ["security", "vac", "country"] };
  const fakeCtx = { state: { settings: previewSettings, selection: new Set(), steam: { running: false, current: null }, accounts: [] } };
  return `<div class="preview-row-wrap"><table class="accounts-table preview-table"><tbody>${rowHtml(fakeCtx, liveSample)}${rowHtml(fakeCtx, banSample)}</tbody></table></div>`;
}

function emptyNoAccountsHtml() {
  return `
    <div class="empty-state">
      <div class="empty-title">${esc(t('Пока нет аккаунтов'))}</div>
      <div class="empty-text">${esc(t('Добавьте аккаунты из Steam или загрузите файлы — они появятся здесь.'))}</div>
      <div class="empty-actions">
        <button class="btn btn-secondary" type="button" data-action="go-import">${icon('download', 16)} ${esc(t('Импортировать'))}</button>
        <button class="btn btn-primary" type="button" data-action="add-account">${icon('plus', 16)} ${esc(t('Добавить аккаунт'))}</button>
      </div>
    </div>`;
}

function tableRegionHtml(ctx) {
  const { state } = ctx;
  if (state.accounts.length === 0) return emptyNoAccountsHtml();

  const cols = visibleColumns(ctx);
  const list = filteredAccounts(ctx);
  const visibleIds = list.map((account) => account.id);
  const selectedVisible = visibleIds.filter((id) => state.selection.has(id)).length;
  const allSelected = visibleIds.length > 0 && selectedVisible === visibleIds.length;
  const someSelected = selectedVisible > 0 && !allSelected;

  const widths = state.settings.columnWidths || {};
  const cfg = customizeOf(state.settings);
  const headCells = [];
  const headDefs = {
    steamId: ['steamid', 'Steam ID'],
    email: ['email', 'Email'],
    security: ['security', 'Безопасность'],
    vac: ['vac', 'VAC'],
    source: ['source', 'Источник'],
    country: ['country', 'Страна'],
  };
  for (const key of orderedColumnKeys(ctx)) {
    const [cls, label] = headDefs[key] || [COLUMN_CLASS[key] || key, key];
    headCells.push(`<th class="col-${cls}" data-col="${key}"${columnStyle(widths, key)}>${esc(t(label))}${resizerHtml(key)}</th>`);
  }

  // Если ширины столбцов заданы вручную, таблица не сжимается меньше их суммы.
  // Без ручных ширин таблица всегда помещается в карточку (без принудительного min-width).
  const widthOrder = ['account', ...COLUMN_DEFS.map((column) => column.key).filter((key) => cols.has(key)), 'actions'];
  const widthSum = widthOrder.reduce((sum, key) => sum + Number(widths[key] || 0), 0);
  const widthsComplete = widthOrder.every((key) => Number(widths[key]) >= 40);
  const tableMinWidth = widthsComplete ? Math.max(44 + widthSum, 0) : 0;
  const tableStyles = [];
  if (tableMinWidth) tableStyles.push(`min-width:${tableMinWidth}px`);
  if (cfg.tableHeaderColor) tableStyles.push(`--table-head-color:${cfg.tableHeaderColor}`);
  const tableStyleAttr = tableStyles.length ? ` style="${tableStyles.join(';')}"` : '';
  const tableClasses = [
    'accounts-table',
    state.settings.compactRows ? 'compact' : '',
    cols.has('country') ? 'with-country' : '',
    cfg.tableStriped ? 'striped' : '',
    cfg.tableRowLines === false ? 'no-row-lines' : '',
  ].filter(Boolean).join(' ');

  const head = `
    <table class="${tableClasses}"${tableStyleAttr}>
      <thead>
        <tr>
          <th class="col-check">
            <label class="checkbox" title="${esc(t('Выбрать'))}">
              <input type="checkbox" id="select-all" ${allSelected ? 'checked' : ''} ${someSelected ? 'data-indeterminate="1"' : ''} aria-label="${esc(t('Выбрать'))}">
              <span></span>
            </label>
          </th>
          <th class="col-account" data-col="account"${columnStyle(widths, 'account')}>${esc(t('Аккаунт'))}${resizerHtml('account')}</th>
          ${headCells.join('')}
          <th class="col-actions" data-col="actions"${columnStyle(widths, 'actions')}>${esc(t('Действия'))}${resizerHtml('actions')}</th>
        </tr>
      </thead>
      <tbody>${list.map((account) => rowHtml(ctx, account)).join('')}</tbody>
    </table>`;

  if (list.length === 0) {
    return `
      ${head}
      <div class="empty-state compact">
        <div class="empty-title">${esc(t('Ничего не найдено'))}</div>
        <div class="empty-text">${esc(t('Попробуйте изменить запрос или сбросить фильтр.'))}</div>
        <div class="empty-actions"><button class="btn btn-secondary btn-sm" type="button" data-action="reset-filters">${icon('refresh', 14)} ${esc(t('Сбросить фильтры'))}</button></div>
      </div>`;
  }
  return head;
}

function bulkBarHtml(ctx) {
  const count = ctx.state.selection.size;
  if (!count) return '';
  return `
    <span>${icon('check-circle', 15)} ${esc(t('Выбрано'))}: <b>${count}</b></span>
    <span class="bulk-spacer"></span>
    <button class="btn btn-xs btn-ghost" type="button" data-action="bulk-clear">${esc(t('Снять выбор'))}</button>
    <button class="btn btn-xs btn-secondary" type="button" data-action="bulk-export">${icon('download', 13)} ${esc(t('Экспорт'))}</button>
    <button class="btn btn-xs btn-danger-soft" type="button" data-action="bulk-delete">${icon('trash', 13)} ${esc(t('Удалить'))}</button>`;
}

function footerHtml(ctx) {
  const list = filteredAccounts(ctx);
  const total = ctx.state.accounts.length;
  if (!total) return '';
  return `<span>${esc(t('Показано'))} <b>${list.length}</b> ${esc(t('из'))} <b>${total}</b> ${esc(tp(total, 'аккаунта', 'аккаунтов', 'аккаунтов', 'account', 'accounts'))}</span>`;
}

function filterChipsHtml(ctx) {
  const { state } = ctx;
  const filters = Array.isArray(state.settings.accountFilters) ? state.settings.accountFilters : [];
  if (viewState.filterId !== 'all' && !filters.some((filter) => filter.id === viewState.filterId)) viewState.filterId = 'all';
  const allChip = `<button class="seg-btn ${viewState.filterId === 'all' ? 'active' : ''}" type="button" data-filter-id="all">${esc(t('Все'))} <span class="seg-count">${state.accounts.length}</span></button>`;
  const custom = filters.map((filter) => `
    <button class="seg-btn ${viewState.filterId === filter.id ? 'active' : ''}" type="button" data-filter-id="${esc(filter.id)}" data-filter-chip="1" title="${esc(t('Нажмите ПКМ, чтобы удалить фильтр'))}">${esc(filterLabel(filter))} <span class="seg-count">${filterCount(ctx, filter)}</span></button>`).join('');
  const addBtn = `<button class="seg-btn seg-add" type="button" data-action="add-filter" title="${esc(t('Добавить фильтр'))}" aria-label="${esc(t('Добавить фильтр'))}">${icon('plus', 15)}</button>`;
  return `${allChip}${custom}${addBtn}`;
}

let filterMenuOutside = null;

function hideFilterMenu() {
  document.getElementById('filter-menu')?.remove();
  if (filterMenuOutside) {
    document.removeEventListener('pointerdown', filterMenuOutside, true);
    filterMenuOutside = null;
  }
}

function showFilterMenu(ctx, filter, point) {
  hideFilterMenu();
  const menu = document.createElement('div');
  menu.className = 'row-menu filter-menu';
  menu.id = 'filter-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `<button class="menu-item danger" type="button" role="menuitem" data-filter-menu-action="delete">${icon('trash', 15)}<span>${esc(t('Удалить фильтр'))}</span></button>`;
  (document.getElementById('menu-root') || document.body).appendChild(menu);
  const mw = 204;
  const mh = menu.offsetHeight;
  let x = point?.x ?? 0;
  let y = (point?.y ?? 0) + 4;
  x = Math.max(10, Math.min(x, window.innerWidth - mw - 10));
  if (y + mh > window.innerHeight - 10) y = Math.max(10, y - mh - 6);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.style.width = `${mw}px`;
  menu.addEventListener('click', async (event) => {
    if (!event.target.closest('[data-filter-menu-action="delete"]')) return;
    hideFilterMenu();
    const next = (ctx.state.settings.accountFilters || []).filter((item) => item.id !== filter.id);
    if (viewState.filterId === filter.id) viewState.filterId = 'all';
    await ctx.setSetting({ accountFilters: next });
    if (ctx.state.route === 'accounts') renderList(ctx);
  });
  filterMenuOutside = (event) => {
    if (!menu.contains(event.target)) hideFilterMenu();
  };
  setTimeout(() => document.addEventListener('pointerdown', filterMenuOutside, true), 0);
}

let toolbarSyncKey = '';
let footerSyncKey = '';
let bulkSyncKey = '';

function syncToolbar(ctx) {
  const root = document.getElementById('view');
  if (!root) return;
  const filters = Array.isArray(ctx.state.settings.accountFilters) ? ctx.state.settings.accountFilters : [];
  const syncKey = JSON.stringify([
    viewState.filterId, ctx.state.accounts.length,
    filters.map((filter) => [filter.id, filter.type, filter.name, filterCount(ctx, filter)]),
    ctx.state.accounts.length === 0,
  ]);
  if (syncKey !== toolbarSyncKey) {
    toolbarSyncKey = syncKey;
    const chipsHost = root.querySelector('#filter-chips-host');
    if (chipsHost) chipsHost.innerHTML = filterChipsHtml(ctx);
    const titleCount = root.querySelector('#accounts-count');
    if (titleCount) titleCount.textContent = String(ctx.state.accounts.length);
    const exportBtn = root.querySelector('[data-action="export-all"]');
    if (exportBtn) exportBtn.disabled = ctx.state.accounts.length === 0;
  }
}

function syncAccountsLayout(ctx, root = document.getElementById('view')) {
  if (!root) return;
  const card = root.querySelector('#accounts-card');
  if (!card) return;
  const cfg = customizeOf(ctx.state.settings || {});
  card.classList.toggle('sticky-toolbar', cfg.tableStickyToolbar !== false);
  card.classList.toggle('sticky-header', cfg.tableStickyHeader !== false);
  const toolbar = card.querySelector('.accounts-toolbar');
  if (toolbar) card.style.setProperty('--accounts-toolbar-h', `${toolbar.offsetHeight}px`);
  const wrap = card.querySelector('.table-wrap');
  const table = wrap?.querySelector('table.accounts-table');
  if (wrap) {
    const overflow = Boolean(table && table.scrollWidth > wrap.clientWidth + 1);
    if (wrap.classList.contains('is-scroll-x') !== overflow) wrap.classList.toggle('is-scroll-x', overflow);
  }
}

function renderList(ctx) {
  const root = document.getElementById('view');
  if (!root) return;
  const region = root.querySelector('#accounts-region');
  let patched = false;
  if (region) {
    const list = ctx.state.accounts.length ? filteredAccounts(ctx) : [];
    const cols = visibleColumns(ctx);
    const headKey = list.length ? tableHeadKey(ctx, cols) : '';
    const idsKey = list.map((account) => account.id).join('|');
    const canPatch = list.length > 0
      && tableCache.headKey === headKey
      && tableCache.idsKey === idsKey
      && Boolean(region.querySelector('table.accounts-table tbody'));
    if (canPatch) {
      // При обновлении данных (профиль, VAC Live, избранное) меняем только изменившиеся строки,
      // не пересобирая всю таблицу с аватарами и флагами.
      const tbody = region.querySelector('table.accounts-table tbody');
      patched = true;
      for (const account of list) {
        const html = rowHtml(ctx, account);
        if (tableCache.rows.get(account.id) === html) continue;
        const row = tbody.querySelector(`tr[data-id="${CSS.escape(account.id)}"]`);
        if (!row) { patched = false; break; }
        const holder = document.createElement('tbody');
        holder.innerHTML = html;
        const nextRow = holder.firstElementChild;
        if (!nextRow) { patched = false; break; }
        row.replaceWith(nextRow);
        tableCache.rows.set(account.id, html);
      }
    }
    if (!patched) {
      region.innerHTML = tableRegionHtml(ctx);
      const selectAll = region.querySelector('#select-all');
      if (selectAll?.dataset.indeterminate === '1') selectAll.indeterminate = true;
      tableCache.headKey = headKey;
      tableCache.idsKey = list.length ? idsKey : '';
      tableCache.rows = new Map(list.map((account) => [account.id, rowHtml(ctx, account)]));
    }
  }
  const bulk = root.querySelector('#bulk-bar');
  if (bulk) {
    const html = bulkBarHtml(ctx);
    if (html !== bulkSyncKey) {
      bulkSyncKey = html;
      if (bulk.innerHTML !== html) bulk.innerHTML = html;
      bulk.classList.toggle('hidden', !html);
    }
  }
  const footer = root.querySelector('#accounts-footer');
  if (footer) {
    const html = footerHtml(ctx);
    const hidden = ctx.state.accounts.length === 0;
    const key = `${hidden ? '1' : '0'}|${html}`;
    if (key !== footerSyncKey) {
      footerSyncKey = key;
      footer.innerHTML = html;
      footer.classList.toggle('hidden', hidden);
    }
  }
  syncToolbar(ctx);
  if (!patched) {
    syncAccountsLayout(ctx, root);
    requestAnimationFrame(() => syncAccountsLayout(ctx, document.getElementById('view')));
  }
  lastListSignature = listSignature(ctx);
}

// Обновление только выделения (чекбоксы, класс selected, панель массовых действий) без пересборки таблицы.
function updateSelectionDom(ctx) {
  const root = document.getElementById('view');
  if (!root) return;
  const region = root.querySelector('#accounts-region');
  if (region) {
    const list = filteredAccounts(ctx);
    region.querySelectorAll('tr.account-row').forEach((row) => {
      const selected = ctx.state.selection.has(row.dataset.id);
      row.classList.toggle('selected', selected);
      const box = row.querySelector('[data-action="select-row"]');
      if (box) box.checked = selected;
    });
    const selectAll = region.querySelector('#select-all');
    if (selectAll) {
      const selectedVisible = list.filter((account) => ctx.state.selection.has(account.id)).length;
      selectAll.checked = list.length > 0 && selectedVisible === list.length;
      selectAll.indeterminate = selectedVisible > 0 && selectedVisible < list.length;
    }
  }
  const bulk = root.querySelector('#bulk-bar');
  if (bulk) {
    const html = bulkBarHtml(ctx);
    bulk.innerHTML = html;
    bulk.classList.toggle('hidden', !html);
  }
}

/* -------------------------------------------------------------------------- */
/*  Рендер                                                                    */
/* -------------------------------------------------------------------------- */

function sortSelectOptions() {
  return [
    { value: 'recent', label: t('Сначала недавние') },
    { value: 'name', label: t('По имени') },
    { value: 'login', label: t('По логину') },
    { value: 'guard', label: t('Сначала со Steam Guard') },
    { value: 'added', label: t('Сначала добавленные') },
  ];
}

function render(ctx) {
  const { state } = ctx;
  toolbarSyncKey = '';
  footerSyncKey = '';
  bulkSyncKey = '';
  const cfg = customizeOf(state.settings || {});
  if (viewState.filterId !== 'all' && !(state.settings.accountFilters || []).some((filter) => filter.id === viewState.filterId)) viewState.filterId = 'all';
  return `
    <div class="page-head">
      <div class="page-head-main">
        <h1 class="page-title">${esc(t('Аккаунты'))}</h1>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary" type="button" data-action="go-import">${icon('download', 16)} ${esc(t('Импорт'))}</button>
        <button class="btn btn-primary" type="button" data-action="add-account">${icon('plus', 16)} ${esc(t('Добавить аккаунт'))}</button>
      </div>
    </div>

    <section class="card accounts-card ${cfg.tableStickyToolbar !== false ? 'sticky-toolbar' : ''} ${cfg.tableStickyHeader !== false ? 'sticky-header' : ''}" id="accounts-card">
      <div class="accounts-toolbar">
        <div class="accounts-title">
          <h2>${esc(t('Все аккаунты'))}</h2>
          <span class="count-chip" id="accounts-count">${state.accounts.length}</span>
        </div>
        <div class="toolbar-controls">
          <div class="segmented filter-segmented" id="filter-chips-host" role="tablist" aria-label="${esc(t('Фильтр'))}">${filterChipsHtml(ctx)}</div>
          <div class="search-field">
            ${icon('search', 14)}
            <input type="search" id="account-search" placeholder="${esc(t('Логин, ник, email…'))}" value="${esc(viewState.query)}" spellcheck="false" autocomplete="off" aria-label="${esc(t('Логин, ник, email…'))}">
          </div>
          ${selectTriggerHtml({ id: 'account-sort', key: 'account-sort', value: viewState.sort, options: sortSelectOptions(), label: t('Сортировка'), className: 'toolbar-select' })}
          <button class="icon-btn icon-btn-bordered" type="button" data-action="refresh-all" title="${esc(t('Обновить данные из Steam'))}" aria-label="${esc(t('Обновить данные из Steam'))}">${icon('refresh', 16)}</button>
          <button class="icon-btn icon-btn-bordered" type="button" data-action="open-columns" title="${esc(t('Кастомизация интерфейса'))}" aria-label="${esc(t('Кастомизация интерфейса'))}">${icon('columns', 16)}</button>
          <button class="icon-btn icon-btn-bordered" type="button" data-action="export-all" title="${esc(t('Экспортировать все аккаунты в TXT'))}" aria-label="${esc(t('Экспортировать все аккаунты'))}">${icon('download', 16)}</button>
        </div>
      </div>
      <div class="bulk-bar ${state.selection.size ? '' : 'hidden'}" id="bulk-bar"></div>
      <div class="table-wrap" id="accounts-region"></div>
      <div class="table-footer" id="accounts-footer"></div>
    </section>
  `;
}

function startColumnResize(ctx, handle, downEvent) {
  const table = handle.closest('table.accounts-table');
  if (!table || downEvent.button !== 0) return;
  const ths = [...table.querySelectorAll('thead th[data-col]')];
  const byKey = new Map(ths.map((th) => [th.dataset.col, th]));
  const order = ths.map((th) => th.dataset.col);
  const key = handle.dataset.resizeCol;
  const index = order.indexOf(key);
  const nextKey = order[index + 1] || '';
  if (index < 0) return;
  const start = {};
  for (const k of order) start[k] = Math.round(byKey.get(k).getBoundingClientRect().width);
  for (const k of order) byKey.get(k).style.width = `${start[k]}px`;
  const minA = Math.min(MIN_COL_WIDTHS[key] || 60, start[key]);
  const minB = nextKey ? Math.min(MIN_COL_WIDTHS[nextKey] || 60, start[nextKey]) : 0;
  const pairTotal = nextKey ? start[key] + start[nextKey] : 0;
  const wrap = table.parentElement;
  const baseTableWidth = table.getBoundingClientRect().width;
  const wrapWidth = wrap ? wrap.clientWidth : baseTableWidth;
  const startX = downEvent.clientX;
  let moved = false;
  handle.classList.add('dragging');
  document.body.classList.add('col-resizing');
  const onMove = (event) => {
    const dx = event.clientX - startX;
    if (Math.abs(dx) > 0) moved = true;
    if (nextKey) {
      const a = Math.round(Math.max(minA, Math.min(pairTotal - minB, start[key] + dx)));
      byKey.get(key).style.width = `${a}px`;
      byKey.get(nextKey).style.width = `${pairTotal - a}px`;
    } else {
      // Последний столбец (actions): меняет ширину сам, при нехватке места таблица расширяется и прокручивается.
      const a = Math.round(Math.max(minA, start[key] + dx));
      byKey.get(key).style.width = `${a}px`;
      const needed = baseTableWidth + (a - start[key]);
      const over = needed > wrapWidth + 0.5;
      table.style.width = over ? `${needed}px` : '';
      wrap?.classList.toggle('is-scroll-x', over || Boolean(wrap?.querySelector('table')?.style.minWidth && parseFloat(table.style.minWidth) > wrapWidth + 0.5));
    }
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    handle.classList.remove('dragging');
    document.body.classList.remove('col-resizing');
    if (!moved) return;
    const widths = {};
    for (const k of order) widths[k] = Math.round(byKey.get(k).getBoundingClientRect().width);
    ctx.setSetting({ columnWidths: widths });
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function startColumnReorder(ctx, th, downEvent) {
  const table = th.closest("table.accounts-table");
  const key = th.dataset.col;
  const movable = COLUMN_DEFS.map((column) => column.key);
  if (!table || !movable.includes(key)) return;
  const ths = movable.map((k) => table.querySelector(`thead th[data-col="${k}"]`)).filter(Boolean);
  if (ths.length < 2) return;
  const startX = downEvent.clientX;
  let moved = false;
  let lastTarget = null;
  let lastPlace = "before";
  const clearMarkers = () => {
    for (const el of ths) el.classList.remove("col-drop-before", "col-drop-after");
  };
  const onMove = (ev) => {
    if (!moved && Math.abs(ev.clientX - startX) < 5) return;
    moved = true;
    clearMarkers();
    const first = ths[0].getBoundingClientRect();
    const last = ths[ths.length - 1].getBoundingClientRect();
    let target = null;
    let place = "before";
    if (ev.clientX <= first.left) {
      target = ths[0];
      place = "before";
    } else if (ev.clientX >= last.right) {
      target = ths[ths.length - 1];
      place = "after";
    } else {
      for (const el of ths) {
        if (el === th) continue;
        const rect = el.getBoundingClientRect();
        if (ev.clientX >= rect.left && ev.clientX <= rect.right) {
          target = el;
          place = ev.clientX < rect.left + rect.width / 2 ? "before" : "after";
          break;
        }
      }
    }
    lastTarget = target;
    lastPlace = place;
    if (target && target !== th) target.classList.add(place === "before" ? "col-drop-before" : "col-drop-after");
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    th.classList.remove("col-dragging");
    document.body.classList.remove("col-reordering");
    clearMarkers();
    if (!moved || !lastTarget || lastTarget === th) return;
    const current = columnOrderOf(ctx.state.settings || {});
    const next = current.filter((k) => k !== key);
    const idx = next.indexOf(lastTarget.dataset.col);
    if (idx < 0) return;
    next.splice(idx + (lastPlace === "after" ? 1 : 0), 0, key);
    if (next.join(",") !== current.join(",")) ctx.setSetting({ columnOrder: next });
  };
  th.classList.add("col-dragging");
  document.body.classList.add("col-reordering");
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

function mount(ctx) {
  renderList(ctx);
  const view = document.getElementById('view');
  if (!view) return;

  const onClick = (event) => {
    const filterBtn = event.target.closest('[data-filter-id]');
    if (filterBtn) {
      hideFilterMenu();
      viewState.filterId = filterBtn.dataset.filterId;
      renderList(ctx);
      return;
    }
    const actionEl = event.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      const id = actionEl.dataset.id;
      if (action === 'add-account') { ctx.openAccountModal('create'); return; }
      if (action === 'go-import') { ctx.navigate('import'); return; }
      if (action === 'export-all') { ctx.exportAccounts(null, 'txt'); return; }
      if (action === 'refresh-all') {
        if (actionEl.classList.contains('refreshing')) return;
        actionEl.classList.add('refreshing');
        setTimeout(() => actionEl.classList.remove('refreshing'), 2200);
        ctx.refreshProfiles();
        return;
      }
      if (action === 'open-columns') { ctx.openColumnsModal(); return; }
      if (action === 'add-filter') { ctx.openFilterModal(); return; }
      if (action === 'open-detail') { ctx.openDetail(id); return; }
      if (action === 'copy-country') { ctx.copyToClipboard(actionEl.dataset.countryCode, t('Код страны скопирован')); return; }
      if (action === 'switch') { ctx.switchAccount(id); return; }
      if (action === 'reset-filters') {
        viewState.query = '';
        viewState.filterId = 'all';
        const search = document.getElementById('account-search');
        if (search) search.value = '';
        renderList(ctx);
        return;
      }
      if (action === 'bulk-clear') { ctx.state.selection.clear(); updateSelectionDom(ctx); return; }
      if (action === 'bulk-delete') { ctx.confirmDelete([...ctx.state.selection]); return; }
      if (action === 'bulk-export') { ctx.exportAccounts([...ctx.state.selection], 'txt'); return; }
    }
    if (!event.target.closest('button, a, input, label, .checkbox, select')) {
      const row = event.target.closest('tr.account-row');
      if (row) ctx.openDetail(row.dataset.id);
    }
  };

  const onSortClick = (event) => {
    const trigger = event.target.closest('[data-select-trigger="account-sort"]');
    if (!trigger) return;
    const options = sortSelectOptions();
    openSelectMenu(trigger, {
      options,
      value: viewState.sort,
      align: 'end',
      onSelect: (value) => {
        viewState.sort = value;
        renderList(ctx);
      },
    });
  };

  const onInput = (event) => {
    if (event.target.id === 'account-search') {
      viewState.query = event.target.value;
      renderList(ctx);
    }
  };

  const onChange = (event) => {
    const target = event.target;
    if (target.id === 'select-all') {
      const list = filteredAccounts(ctx);
      if (target.checked) list.forEach((account) => ctx.state.selection.add(account.id));
      else list.forEach((account) => ctx.state.selection.delete(account.id));
      updateSelectionDom(ctx);
    } else if (target.matches('[data-action="select-row"]')) {
      const id = target.dataset.id;
      if (target.checked) ctx.state.selection.add(id);
      else ctx.state.selection.delete(id);
      updateSelectionDom(ctx);
    }
  };

  const onContextMenu = (event) => {
    const filterBtn = event.target.closest('[data-filter-id]');
    if (filterBtn) {
      event.preventDefault();
      if (filterBtn.dataset.filterId === 'all') return;
      const filters = ctx.state.settings.accountFilters || [];
      const filter = filters.find((item) => item.id === filterBtn.dataset.filterId);
      if (filter) {
        hideRowMenuInDom();
        showFilterMenu(ctx, filter, { x: event.clientX, y: event.clientY });
      }
      return;
    }
    const row = event.target.closest('tr.account-row');
    if (!row) return;
    event.preventDefault();
    hideFilterMenu();
    const account = ctx.state.accounts.find((item) => item.id === row.dataset.id);
    if (account) ctx.showRowMenu(account, { x: event.clientX, y: event.clientY });
  };

  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    const handle = event.target.closest?.('.col-resizer');
    if (handle) {
      startColumnResize(ctx, handle, event);
      return;
    }
    const th = event.target.closest?.('thead th[data-col]');
    if (!th) return;
    const key = th.dataset.col;
    if (key === 'account' || key === 'actions') return;
    event.preventDefault();
    startColumnReorder(ctx, th, event);
  };

  const onDblClick = (event) => {
    const handle = event.target.closest?.('.col-resizer');
    if (!handle) return;
    event.preventDefault();
    ctx.setSetting({ columnWidths: {} });
  };

  const onWindowChange = () => {
    hideFilterMenu();
    syncAccountsLayout(ctx, document.getElementById('view'));
  };
  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    let scheduled = false;
    resizeObserver = new ResizeObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        syncAccountsLayout(ctx, document.getElementById('view'));
      });
    });
    resizeObserver.observe(view);
    const card = view.querySelector('#accounts-card');
    if (card) resizeObserver.observe(card);
  }
  window.addEventListener('resize', onWindowChange);
  window.addEventListener('blur', onWindowChange);
  view.addEventListener('click', onSortClick);
  view.addEventListener('click', onClick);
  view.addEventListener('dblclick', onDblClick);
  view.addEventListener('pointerdown', onPointerDown);
  view.addEventListener('input', onInput);
  view.addEventListener('change', onChange);
  view.addEventListener('contextmenu', onContextMenu);
  bound = { view, onClick, onSortClick, onDblClick, onPointerDown, onInput, onChange, onContextMenu, onWindowChange, resizeObserver };
}

function update(ctx) {
  const signature = listSignature(ctx);
  if (signature && signature === lastListSignature) return;
  renderList(ctx);
}

function hideRowMenuInDom() {
  document.getElementById('row-menu')?.remove();
}

function destroy() {
  hideFilterMenu();
  if (!bound) return;
  bound.view.removeEventListener('click', bound.onClick);
  bound.view.removeEventListener('click', bound.onSortClick);
  bound.view.removeEventListener('dblclick', bound.onDblClick);
  bound.view.removeEventListener('pointerdown', bound.onPointerDown);
  bound.view.removeEventListener('input', bound.onInput);
  bound.view.removeEventListener('change', bound.onChange);
  bound.view.removeEventListener('contextmenu', bound.onContextMenu);
  window.removeEventListener('resize', bound.onWindowChange);
  window.removeEventListener('blur', bound.onWindowChange);
  try { bound.resizeObserver?.disconnect(); } catch { /* ignore */ }
  bound = null;
}

export function setFilterId(id) {
  viewState.filterId = id || 'all';
}

export const accountsView = { render, mount, update, destroy };
