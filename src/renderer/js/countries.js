/**
 * Страны: буквенный код ISO 3166-1 alpha-2, флаг (SVG из flag-icons) и локализованное название.
 * В данных аккаунта страна может храниться как полное название («Canada», «Russia») или как код («CA»).
 */

const FLAG_CODES = new Set((
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DG DJ DK DM DO DZ EC EE EG EH ER ES ET EU FI FJ '
  + 'FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU IC ID IE IL IM IN IO '
  + 'IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG '
  + 'MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK '
  + 'PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC '
  + 'TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM UN US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' '));

// Частые варианты, которые не совпадают с названиями Intl.DisplayNames.
const ALIASES = {
  usa: 'US',
  'u s a': 'US',
  'united states of america': 'US',
  'the united states': 'US',
  america: 'US',
  uk: 'GB',
  'u k': 'GB',
  'great britain': 'GB',
  britain: 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'south korea': 'KR',
  'republic of korea': 'KR',
  'north korea': 'KP',
  'dprk': 'KP',
  'russian federation': 'RU',
  russia: 'RU',
  'czech republic': 'CZ',
  czechia: 'CZ',
  holland: 'NL',
  'the netherlands': 'NL',
  deutschland: 'DE',
  turkey: 'TR',
  turkiye: 'TR',
  'viet nam': 'VN',
  'ivory coast': "CI",
  "cote d'ivoire": 'CI',
  'cape verde': 'CV',
  'swaziland': 'SZ',
  eswatini: 'SZ',
  'burma': 'MM',
  myanmar: 'MM',
  'east timor': 'TL',
  'cape verdes': 'CV',
  'united arab emirates': 'AE',
  uae: 'AE',
  'saudi arabia': 'SA',
  'hong kong': 'HK',
  macao: 'MO',
  macau: 'MO',
  taiwan: 'TW',
  'chinese taipei': 'TW',
  palestine: 'PS',
  kosovo: 'XK',
  'bosnia and herzegovina': 'BA',
  'bosnia & herzegovina': 'BA',
  'macedonia': 'MK',
  'north macedonia': 'MK',
  'moldova': 'MD',
  'republic of moldova': 'MD',
  bolivia: 'BO',
  venezuela: 'VE',
  tanzania: 'TZ',
  laos: 'LA',
  iran: 'IR',
  syria: 'SY',
  'congo': 'CG',
  'dr congo': 'CD',
  'democratic republic of the congo': 'CD',
  'congo-kinshasa': 'CD',
  'congo-brazzaville': 'CG',
  'vatican': 'VA',
  'vatican city': 'VA',
  'micronesia': 'FM',
  'brunei': 'BN',
  'cabo verde': 'CV',
  'european union': 'EU',
  'united nations': 'UN',
};

const nameMaps = new Map();

function normalizeCountry(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function displayNamesFor(lang) {
  try {
    return new Intl.DisplayNames([lang === 'en' ? 'en' : 'ru'], { type: 'region' });
  } catch {
    return null;
  }
}

function reverseNames(lang) {
  const key = lang === 'en' ? 'en' : 'ru';
  if (nameMaps.has(key)) return nameMaps.get(key);
  const map = new Map();
  const dn = displayNamesFor(key);
  if (dn) {
    for (const code of FLAG_CODES) {
      if (['EU', 'UN', 'XK', 'XX', 'CP', 'IC', 'DG', 'EA', 'AC', 'TA'].includes(code)) continue;
      try {
        const name = dn.of(code);
        if (name && name !== code) map.set(normalizeCountry(name), code);
      } catch { /* ignore */ }
    }
  }
  nameMaps.set(key, map);
  return nameMaps.get(key);
}

export function flagCodes() {
  return FLAG_CODES;
}

/** Возвращает код страны (ISO alpha-2) или '' если распознать не удалось. */
export function resolveCountryCode(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const upper = raw.toUpperCase();
  if (upper.length === 2 && FLAG_CODES.has(upper)) return upper;
  const norm = normalizeCountry(raw);
  if (ALIASES[norm]) return ALIASES[norm];
  for (const lang of ['en', 'ru']) {
    const code = reverseNames(lang).get(norm);
    if (code) return code;
  }
  return '';
}

/** Информация о стране для отображения: исходное значение, код, локализованное название, путь к флагу. */
export function countryInfo(value, lang = 'ru') {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const code = resolveCountryCode(raw);
  let name = raw;
  let flag = '';
  if (code) {
    flag = `assets/flags/${code.toLowerCase()}.svg`;
    const dn = displayNamesFor(lang);
    try {
      const localized = dn?.of(code);
      if (localized && localized !== code) name = localized;
    } catch { /* ignore */ }
  }
  return { raw, code, name, flag };
}

/** HTML-фрагмент флага-«кнопки» (или пустая строка, если код неизвестен). */
export function flagImg(raw, className = 'flag-img') {
  const code = resolveCountryCode(raw);
  if (!code) return '';
  return `<span class="flag-tile"><img class="${className}" src="assets/flags/${code.toLowerCase()}.svg" alt="" draggable="false" decoding="async"></span>`;
}
