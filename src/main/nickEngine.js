'use strict';

/**
 * Ник-генератор под аватарку.
 *
 * 1. analyzePixels(rgba, w, h) — статистика изображения: яркость, насыщенность,
 *    контраст, цветность, доля тёмных/светлых/серых пикселей, оттенки, «плоскостность»
 *    (рисунок vs фото), кожаные тона.
 * 2. classifyVibes(stats) — вайб аватарки: тёмный/эмо/готика/нежность/каваи/кибер/
 *    глитч/природа/тепло/холод/моно/арт/фото/стрит.
 * 3. generateNicks(stats, options) — детерминированный набор ников (seed = хэш
 *    изображения + соль). Стиль (регистр, пробелы, leet, цифры, символы, CJK)
 *    подстраивается под личный профиль пользователя (profileNicks).
 *
 * Модуль чистый (без Electron и fs), поэтому легко тестируется.
 */

const DEFAULT_PROFILE_NICKS = Object.freeze([
  '2ch',
  'jane air',
  'gl0wrm',
  'Remembered Fragrance',
  'my mates are died in gates',
  'eliaNNNN',
]);

const MAX_NICK_CHARS = 24;
const MAX_NICK_BYTES = 32; // ограничение Steam на имя профиля

/* -------------------------------------------------------------------------- */
/*  PRNG и хэши                                                               */
/* -------------------------------------------------------------------------- */

function hashString(text) {
  let h = 2166136261 >>> 0;
  const str = String(text || '');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits = 3) {
  const p = 10 ** digits;
  return Math.round(value * p) / p;
}

/* -------------------------------------------------------------------------- */
/*  Анализ изображения                                                        */
/* -------------------------------------------------------------------------- */

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  let s = 0;
  if (d > 0.0001) s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (d > 0.0001) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  return [h * 360, s, l];
}

function toHex(r, g, b) {
  const h = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/**
 * @param {Uint8Array|Uint8ClampedArray} rgba — пиксели RGBA (4 байта на пиксель)
 * @param {number} width
 * @param {number} height
 */
function analyzePixels(rgba, width, height) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const count = Math.min(w * h, Math.floor(rgba.length / 4));
  if (!count) {
    return {
      width: w, height: h, lum: 0.5, sat: 0, contrast: 0, colorfulness: 0, darkRatio: 0, lightRatio: 0,
      grayRatio: 1, skinRatio: 0, edge: 0, flatness: 1, hueHist: new Array(12).fill(0), topColors: [], seed: 0,
    };
  }

  let sumL = 0;
  let sumL2 = 0;
  let sumS = 0;
  let sumChroma = 0;
  let dark = 0;
  let light = 0;
  let gray = 0;
  let skin = 0;
  const hueHist = new Array(12).fill(0);
  let hueWeight = 0;
  // Hasler–Süsstrunk colorfulness
  let rgSum = 0;
  let ybSum = 0;
  let rgSq = 0;
  let ybSq = 0;

  // Для edge / flatness / топ-цветов работаем по сетке (не более 64×64).
  const step = Math.max(1, Math.round(Math.sqrt(count / 4096)));
  const quant = new Map();
  const gridW = Math.ceil(w / step);
  const gridH = Math.ceil(h / step);
  const lumaGrid = new Float32Array(gridW * gridH);
  const colorGrid = new Int32Array(gridW * gridH);

  let idx = 0;
  let gridIdx = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = (y * w + x) * 4;
      const r = rgba[p] ?? 0;
      const g = rgba[p + 1] ?? 0;
      const b = rgba[p + 2] ?? 0;
      const a = rgba[p + 3] ?? 255;
      // Полупрозрачные пиксели смешиваем с белым фоном (как в превью).
      const alpha = a / 255;
      const rr = r * alpha + 255 * (1 - alpha);
      const gg = g * alpha + 255 * (1 - alpha);
      const bb = b * alpha + 255 * (1 - alpha);
      const [hue, sat, lum] = rgbToHsl(rr, gg, bb);

      sumL += lum;
      sumL2 += lum * lum;
      sumS += sat;
      const max = Math.max(rr, gg, bb);
      const min = Math.min(rr, gg, bb);
      const chroma = (max - min) / 255;
      sumChroma += chroma;
      if (lum < 0.22) dark += 1;
      if (lum > 0.8) light += 1;
      if (sat < 0.12 || chroma < 0.08) gray += 1;
      if (hue >= 8 && hue <= 48 && sat >= 0.16 && sat <= 0.68 && lum >= 0.28 && lum <= 0.9 && chroma > 0.08) skin += 1;
      if (chroma > 0.08 && sat > 0.1) {
        const bin = clamp(Math.floor(hue / 30), 0, 11);
        hueHist[bin] += chroma * (0.45 + sat);
        hueWeight += chroma * (0.45 + sat);
      }

      const rg = rr - gg;
      const yb = 0.5 * (rr + gg) - bb;
      rgSum += rg;
      ybSum += yb;
      rgSq += rg * rg;
      ybSq += yb * yb;

      if (x % step === 0 && y % step === 0) {
        const gx = Math.floor(x / step);
        const gy = Math.floor(y / step);
        const gi = gy * gridW + gx;
        lumaGrid[gi] = 0.299 * rr + 0.587 * gg + 0.114 * bb;
        const key = ((rr >> 4) << 8) | ((gg >> 4) << 4) | (bb >> 4);
        colorGrid[gi] = key;
        quant.set(key, (quant.get(key) || 0) + 1);
        gridIdx += 1;
      }
      idx += 1;
    }
  }

  const n = Math.max(1, count);
  const lum = sumL / n;
  const variance = Math.max(0, sumL2 / n - lum * lum);
  const contrast = Math.sqrt(variance);
  const sat = sumS / n;
  const colorfulness = Math.sqrt(Math.sqrt(rgSq / n + ybSq / n)) + 0.3 * Math.sqrt((rgSq + ybSq) / (n * n)) * 3;
  const meanRg = rgSum / n;
  const meanYb = ybSum / n;
  const colorfulnessNorm = clamp((Math.sqrt(Math.sqrt(rgSq / n + ybSq / n)) + 0.3 * Math.sqrt(meanRg * meanRg + meanYb * meanYb)) / 110, 0, 1);

  // Градиенты по сетке: гладкие заливки → рисунок, мелкая рябь → фото.
  let edgeSum = 0;
  let edgeN = 0;
  let flat = 0;
  let pairN = 0;
  for (let gy = 0; gy < gridH; gy += 1) {
    for (let gx = 0; gx < gridW; gx += 1) {
      const gi = gy * gridW + gx;
      if (gx + 1 < gridW) {
        const diff = Math.abs(lumaGrid[gi] - lumaGrid[gi + 1]) / 255;
        edgeSum += diff;
        edgeN += 1;
        pairN += 1;
        if (colorGrid[gi] === colorGrid[gi + 1]) flat += 1;
      }
      if (gy + 1 < gridH) {
        const diff = Math.abs(lumaGrid[gi] - lumaGrid[gi + gridW]) / 255;
        edgeSum += diff;
        edgeN += 1;
        pairN += 1;
        if (colorGrid[gi] === colorGrid[gi + gridW]) flat += 1;
      }
    }
  }
  const edge = edgeN ? edgeSum / edgeN : 0;
  const flatness = pairN ? flat / pairN : 1;

  const totalHue = hueWeight || 1;
  const hueNorm = hueHist.map((v) => round(v / totalHue, 4));

  const topColors = [...quant.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([key]) => toHex(((key >> 8) & 15) * 17, ((key >> 4) & 15) * 17, (key & 15) * 17));

  // Детерминированный seed из выборки пикселей.
  let seed = 2166136261 >>> 0;
  const stride = Math.max(1, Math.floor(count / 97));
  for (let i = 0; i < count; i += stride) {
    const p = i * 4;
    seed ^= rgba[p] | (rgba[p + 1] << 8) | (rgba[p + 2] << 16);
    seed = Math.imul(seed, 16777619) >>> 0;
  }

  return {
    width: w,
    height: h,
    lum: round(lum),
    sat: round(sat),
    contrast: round(contrast),
    colorfulness: round(colorfulnessNorm),
    chroma: round(sumChroma / n),
    darkRatio: round(dark / n),
    lightRatio: round(light / n),
    grayRatio: round(gray / n),
    skinRatio: round(skin / n),
    edge: round(edge),
    flatness: round(flatness),
    hueHist: hueNorm,
    topColors,
    seed: seed >>> 0,
  };
}

/* -------------------------------------------------------------------------- */
/*  Вайбы                                                                     */
/* -------------------------------------------------------------------------- */

const VIBES = [
  { id: 'dark', label: 'Тьма', labelEn: 'Dark', emoji: '🌑' },
  { id: 'emo', label: 'Эмо', labelEn: 'Emo', emoji: '🥀' },
  { id: 'goth', label: 'Готика', labelEn: 'Goth', emoji: '🦇' },
  { id: 'soft', label: 'Нежность', labelEn: 'Soft', emoji: '☁️' },
  { id: 'kawaii', label: 'Каваи', labelEn: 'Kawaii', emoji: '🎀' },
  { id: 'neon', label: 'Неон', labelEn: 'Neon', emoji: '🌆' },
  { id: 'cyber', label: 'Кибер', labelEn: 'Cyber', emoji: '👾' },
  { id: 'glitch', label: 'Глитч', labelEn: 'Glitch', emoji: '📼' },
  { id: 'nature', label: 'Природа', labelEn: 'Nature', emoji: '🌿' },
  { id: 'warm', label: 'Тепло', labelEn: 'Warm', emoji: '🍂' },
  { id: 'cold', label: 'Холод', labelEn: 'Cold', emoji: '❄️' },
  { id: 'mono', label: 'Моно', labelEn: 'Mono', emoji: '◻️' },
  { id: 'art', label: 'Аниме', labelEn: 'Anime', emoji: '🎨' },
  { id: 'photo', label: 'Фото', labelEn: 'Photo', emoji: '📷' },
  { id: 'street', label: 'Стрит', labelEn: 'Street', emoji: '🛹' },
];

const VIBE_IDS = VIBES.map((v) => v.id);

/** Суммарные доли тёплых/холодных/розовых/зелёных оттенков по 12 корзинам. */
function hueFamilies(hist) {
  const h = Array.isArray(hist) && hist.length === 12 ? hist : new Array(12).fill(0);
  // Корзины: 0: 0-30°, 1: 30-60°, 2: 60-90°, 3: 90-120°, 4: 120-150°, 5: 150-180°,
  // 6: 180-210°, 7: 210-240°, 8: 240-270°, 9: 270-300°, 10: 300-330°, 11: 330-360°.
  const red = h[0] * 0.7 + h[11] * 0.35;
  const orange = h[0] * 0.35 + h[1] + h[2] * 0.2 + h[10] * 0.2;
  const yellow = h[2] + h[1] * 0.3;
  const green = h[3] + h[4] + h[5] * 0.4;
  const cyan = h[5] * 0.6 + h[6] + h[7] * 0.25;
  const blue = h[7] + h[8] * 0.7;
  const purple = h[8] * 0.4 + h[9];
  const pink = h[9] * 0.2 + h[10] + h[11] * 0.7 + h[0] * 0.15;
  return { red, orange, yellow, green, cyan, blue, purple, pink };
}

/** Нормированная энтропия распределения оттенков (0 — один цвет, 1 — все 12 корзин). */
function hueEntropy(hist) {
  const h = Array.isArray(hist) && hist.length === 12 ? hist : [];
  let total = 0;
  for (const v of h) total += Math.max(0, Number(v) || 0);
  if (total <= 0) return 0;
  let entropy = 0;
  for (const v of h) {
    const p = Math.max(0, Number(v) || 0) / total;
    if (p > 0) entropy -= p * Math.log(p);
  }
  return entropy / Math.log(12);
}

/**
 * Возвращает упорядоченный список вайбов: [{ id, score }], score 0..1.
 * Всегда есть минимум 2 вайба (даже для нейтральной картинки).
 */
function classifyVibes(stats) {
  const s = stats || {};
  const lum = clamp(Number(s.lum) || 0, 0, 1);
  const sat = clamp(Number(s.sat) || 0, 0, 1);
  const contrast = Math.max(0, Number(s.contrast) || 0);
  const colorfulness = clamp(Number(s.colorfulness) || 0, 0, 1);
  const darkRatio = clamp(Number(s.darkRatio) || 0, 0, 1);
  const lightRatio = clamp(Number(s.lightRatio) || 0, 0, 1);
  const grayRatio = clamp(Number(s.grayRatio) || 0, 0, 1);
  const skinRatio = clamp(Number(s.skinRatio) || 0, 0, 1);
  const edge = Math.max(0, Number(s.edge) || 0);
  const flatness = clamp(Number(s.flatness) == null ? 0.5 : Number(s.flatness), 0, 1);
  const families = hueFamilies(s.hueHist);
  const colorMass = Math.max(0.0001, families.red + families.orange + families.yellow + families.green + families.cyan + families.blue + families.purple + families.pink);
  const f = {};
  for (const key of Object.keys(families)) f[key] = families[key] / colorMass;

  const colorful = clamp(colorfulness * 0.65 + sat * 0.35, 0, 1); // 0..1
  const isDark = clamp(clamp((0.5 - lum) / 0.34, 0, 1) * 0.7 + clamp((darkRatio - 0.18) / 0.5, 0, 1) * 0.5, 0, 1);
  const isLight = clamp(clamp((lum - 0.52) / 0.3, 0, 1) * 0.7 + clamp((lightRatio - 0.25) / 0.5, 0, 1) * 0.4, 0, 1);
  // Серость: много обесцвеченных пикселей И низкая общая цветность (иначе пастель на белом фоне считалась бы моно).
  const isGray = clamp((grayRatio - 0.45) / 0.4, 0, 1) * clamp(1 - colorfulness / 0.22, 0, 1);
  const isNeon = colorful * clamp(contrast / 0.24, 0.4, 1.1) * clamp((darkRatio + 0.25) / 0.6, 0.35, 1.05);
  const entropy = hueEntropy(s.hueHist);

  const scores = {};
  const put = (id, value) => { scores[id] = (scores[id] || 0) + Math.max(0, value); };

  // Тьма: тёмная картинка; яркие неоновые акценты передают голос неону, а не тьме.
  put('dark', isDark * 0.55 * (1 - 0.6 * colorful) + clamp(darkRatio / 0.6, 0, 0.35));
  // Эмо: приглушённо, грустно, синевато/серо, возможен контраст.
  put('emo', (isDark * 0.5 * (1 - 0.45 * colorful) + isGray * 0.4 + (f.blue * 0.35 + f.purple * 0.25 + f.cyan * 0.12) * (0.6 + 0.5 * (1 - colorful)) + clamp((contrast - 0.16) / 0.25, 0, 0.25)) * (1 - 0.3 * colorful));
  // Готика: очень тёмная, низкая яркость, багровый/фиолетовый акцент или моно-чёрный.
  put('goth', clamp((0.36 - lum) / 0.3, 0, 1) * 0.5 + clamp((0.55 - colorful) / 0.5, 0, 1) * 0.35 + (f.red * 0.4 + f.purple * 0.35) * (0.5 + 0.6 * isDark));
  // Нежность: светлая пастель (не белый/серый).
  put('soft', (isLight * 0.8 + clamp((0.52 - sat) / 0.4, 0, 0.5) * (0.5 + 0.5 * isLight) + clamp((0.2 - contrast) / 0.2, 0, 0.2)) * (1 - 0.65 * isGray));
  // Каваи: светло + розовый/персиковый/жёлтый, высокая яркость.
  put('kawaii', (isLight * 0.55 + (f.pink * 0.6 + f.orange * 0.2 + f.yellow * 0.15 + f.red * 0.2) * clamp(sat / 0.32, 0.35, 1.15) + 0.12) * (1 - 0.55 * isGray));
  // Неон: яркие насыщенные цвета (розовый/циан/фиолетовый/красный) и контраст.
  put('neon', (f.pink * 0.4 + f.cyan * 0.32 + f.purple * 0.28 + f.blue * 0.18 + f.red * 0.2) * clamp(colorful / 0.42, 0.2, 1.2) * 1.45 + isNeon * 0.5);
  // Кибер: холодный неон + тёмный фон + зелёный/синий.
  put('cyber', isNeon * 0.5 + (f.cyan * 0.45 + f.blue * 0.4 + f.green * 0.25 + f.purple * 0.2) * clamp(colorful / 0.36, 0.2, 1.2) * 0.9 + clamp((0.3 - flatness) / 0.3, 0, 0.2));
  // Глитч/рейв: максимально цветно и разнообразно по оттенкам всей палитры.
  put('glitch', clamp((colorful - 0.42) / 0.35, 0, 1) * 0.7 + clamp((entropy - 0.45) / 0.4, 0, 1) * 0.45);
  // Природа: зелёный/землистый.
  put('nature', (f.green * 0.85 + f.cyan * 0.2 + f.yellow * 0.12) * clamp((sat + 0.12) / 0.32, 0.4, 1.2) * (1 - 0.25 * colorful) + clamp((0.55 - lightRatio) / 0.5, 0, 0.2) * (f.green + f.cyan));
  // Тепло/осень: оранжево-жёлто-красное, средняя насыщенность.
  put('warm', (f.orange * 0.75 + f.yellow * 0.45 + f.red * 0.45) * clamp(colorful / 0.34, 0.35, 1.15) * 1.15 * (1 - 0.35 * isLight * sat * 0.5));
  // Холод: голубой/синий/белый без дикой насыщенности.
  put('cold', (f.blue * 0.6 + f.cyan * 0.4 + f.purple * 0.15) * clamp((colorful + 0.2) / 0.4, 0.35, 1.1) + clamp((lightRatio - 0.4) / 0.5, 0, 0.2) * (f.cyan + f.blue));
  // Моно/минимализм.
  put('mono', isGray * 0.9 + clamp((0.2 - colorfulness) / 0.2, 0, 0.25) * (1 - 0.6 * clamp((sat - 0.5) / 0.4, 0, 1)) + clamp((0.1 - edge) / 0.08, 0, 0.08));
  // Аниме/рисунок: плоские заливки, тонкие контуры, не слишком тёмная и не серый градиент.
  put('art', (clamp((flatness - 0.42) / 0.35, 0, 1) * 0.36 + clamp((0.085 - edge) / 0.06, 0, 1) * 0.22 + clamp((colorfulness - 0.08) / 0.25, 0, 1) * 0.1) * (1 - 0.45 * isDark) * (1 - 0.7 * isGray));
  // Фото/архив: фактура и шум, не плоско.
  put('photo', clamp((edge - 0.075) / 0.1, 0, 0.85) + clamp((0.34 - flatness) / 0.3, 0, 0.4) + clamp(skinRatio / 0.25, 0, 0.35) * 0.4);
  // Стрит/ретро: тёмные землистые/тёплые фото, плёнка.
  put('street', clamp((edge - 0.06) / 0.1, 0, 1) * 0.4 + clamp((0.62 - lum) / 0.5, 0, 0.7) * (f.orange + f.red + f.yellow + f.green * 0.5) * 0.9 + clamp((0.28 - colorful) / 0.2, 0, 0.2) * 0.5);

  const entries = VIBE_IDS.map((id) => ({ id, score: round(scores[id] || 0, 4) }));
  entries.sort((a, b) => b.score - a.score || VIBE_IDS.indexOf(a.id) - VIBE_IDS.indexOf(b.id));
  // Оставляем только осмысленные вайбы, но минимум два.
  const top = entries.slice(0, 4);
  const filtered = top.filter((entry, index) => index < 2 || entry.score >= Math.max(0.28, top[0].score * 0.62));
  if (filtered.length < 2) filtered.push(...entries.slice(filtered.length, 2));
  return filtered.map((entry) => ({ id: entry.id, score: round(clamp(entry.score, 0, 1.5), 3) }));
}

function vibeMeta(id) {
  return VIBES.find((v) => v.id === id) || { id, label: id, labelEn: id, emoji: '✦' };
}

/* -------------------------------------------------------------------------- */
/*  Лексиконы ников по вайбам                                                 */
/* -------------------------------------------------------------------------- */

const LEXICON = {
  dark: {
    words: ['deadinside', 'hollow', 'numb', 'wilted', 'ghosted', 'sleepless', 'blackout', 'drowning', 'bones', 'cursed', 'lifeless', 'decay', 'pale', 'bruised', 'ash', 'emptiness', 'nobodyhome', 'homesick', 'wasted', 'buried', 'faded', 'silence', 'static', 'low', 'shadow', 'midnight', 'void', 'abyss', 'nightcrawl', '6feet', 'nights', 'insomnia', 'черновик', 'пусто', 'тишина', 'пепел', 'поздно', 'холодно', 'тьма', 'полночь', 'тень', 'прах', 'угасаю', 'немо', 'бездна'],
    adjs: ['dead', 'quiet', 'empty', 'faded', 'sleepless', 'hollow', 'cold', 'lost', 'pale', 'silent', 'broken', 'numb', 'dark'],
    nouns: ['soul', 'heart', 'dream', 'room', 'night', 'ghost', 'flower', 'eyes', 'sky', 'noise', 'note', 'rain', 'bones', 'mind'],
    phrases: ['nobody loves me', 'not okay', 'dead inside', 'never again', 'no sleep', 'stay quiet', 'leave me', 'too late', 'so tired', 'forgotten', 'empty room', 'no way out'],
  },
  emo: {
    words: ['crybaby', 'sadgirl', 'nevermine', 'bleeding', 'toolate', 'sayit', 'forgive', 'sorry', 'sigh', 'soggy', 'rainy', 'missyou', 'sadboy', 'heartache', 'fakehappy', 'imfine', 'nobody', 'wounded', '6feetdown', 'weteyes', 'tears', 'sleepless', 'lastlight', 'overdose', 'sleeptight', 'waiting', 'remember', 'fragrance', 'forgetmenot', 'blue', 'синий', 'устал', 'неболь', 'тихо', 'плачу', 'одиноко', 'забудь', 'уйди', 'прости', 'тоска', 'поздно', 'грустно', 'слёзы', 'печаль', 'дождь'],
    adjs: ['sad', 'blue', 'rainy', 'lonely', 'silent', 'sleepless', 'broken', 'sorry', 'cold', 'faded', 'soft', 'last'],
    nouns: ['tears', 'dream', 'letter', 'sweater', 'song', 'heart', 'rain', 'pillow', 'window', 'moon', 'cloud', 'memory', 'voice', 'name'],
    phrases: ['its too late', 'im not okay', 'do you remember', 'miss your voice', 'never enough', 'just rain', 'soft and sad', 'nobody knows', 'dont say goodbye', 'only memories', 'jane air', 'sad and quiet'],
  },
  goth: {
    words: ['raven', 'vesper', 'nocturne', 'requiem', 'obsidian', 'lilith', 'nemesis', 'sacrament', 'grave', 'dahlia', 'ophelia', 'morticia', 'demon', 'thorns', 'velvet', 'bloodmoon', 'nightshade', 'witch', 'sacrilege', 'morte', 'mortis', 'нуар', 'мор', 'склеп', 'ворон', 'крест', 'веспер', 'тьма', 'кровь', 'лилия', 'свеча', 'месса', 'пепел', 'прах', 'псалом', 'тлен'],
    adjs: ['black', 'crimson', 'sacred', 'dark', 'dead', 'pale', 'wicked', 'cursed', 'velvet', 'bloody'],
    nouns: ['rose', 'mass', 'moon', 'candle', 'cross', 'veil', 'angel', 'sin', 'grave', 'saint', 'nocturne', 'wings'],
    phrases: ['black rose', 'death and me', 'crimson moon', 'pray for me', 'bloody tears', 'lost saint', 'dark prayer', 'dead inside', 'velvet grave', 'no absolution'],
  },
  soft: {
    words: ['sugar', 'peach', 'mochi', 'cloud', 'honey', 'milk', 'cotton', 'blush', 'plushie', 'petal', 'bubble', 'cream', 'snowdrop', 'daisy', 'clover', 'dear', 'little', 'tiny', 'lullaby', 'cuddle', 'pillow', 'softie', 'dreamer', 'marshmallow', 'angel', 'котик', 'зайка', 'мила', 'няша', 'сладкая', 'персик', 'ромашка', 'солнышко', 'плюш', 'бусинка', 'облачко', 'пуся', 'нежность', 'молочко', 'зефирка'],
    adjs: ['soft', 'little', 'sweet', 'pink', 'tiny', 'sleepy', 'fluffy', 'gentle', 'warm', 'milky', 'rosy', 'quiet'],
    nouns: ['cloud', 'bunny', 'kitten', 'dream', 'angel', 'morning', 'tea', 'blanket', 'pillow', 'flower', 'garden', 'star', 'wish', 'hug'],
    phrases: ['soft and warm', 'little cloud', 'sweet dream', 'sleepy bunny', 'pink world', 'tiny angel', 'warm milk', 'gentle heart', 'milk and honey', 'kotik u tebya', 'my little star', 'sweet like peach'],
  },
  kawaii: {
    words: ['bunny', 'nyan', 'meow', 'doll', 'strawberry', 'cupcake', 'candy', 'pudding', 'donut', 'sparkle', 'kiss', 'ribbon', 'princess', 'cutie', 'gummy', 'sakura', 'mochi', 'chi', 'nya', 'usagi', 'neko', 'kawaii', 'хоня', 'няша', 'котейка', 'конфетка', 'булочка', 'киса', 'лапка', 'сердечко', 'тигрик', 'сладкоежка', 'ириска', 'пастила', 'мармеладка'],
    adjs: ['cute', 'tiny', 'pink', 'sweet', 'shy', 'fluffy', 'happy', 'bubbly', 'silly', 'baby', 'magical', 'soft'],
    nouns: ['bunny', 'cat', 'star', 'dream', 'cookie', 'kiss', 'girl', 'boy', 'paw', 'tail', 'witch', 'candy', 'cloud'],
    phrases: ['nya nya', 'pink bunny', 'sugar rush', 'cutie pie', 'meow meow', 'sweet tooth', 'candy heart', 'magical girl', 'tiny kitten', 'smol cat', 'berry milk', 'happy cloud'],
  },
  neon: {
    words: ['neon', 'pulse', 'vhs', 'laser', 'rave', 'acid', 'fluo', 'spark', 'voltage', 'arcade', 'trip', 'bloom', 'chrome', 'shimmer', 'prism', 'klaxon', 'ultra', 'hyper', 'nightdrive', 'strobe', 'люми', 'неон', 'вспышка', 'ультра', 'драйв', 'импульс', 'ярко', 'сияние', 'рейв'],
    adjs: ['neon', 'electric', 'burning', 'bright', 'hyper', 'toxic', 'midnight', 'city', 'pink', 'blue', 'wild', 'fast'],
    nouns: ['lights', 'pulse', 'dream', 'heart', 'night', 'drive', 'club', 'star', 'signal', 'flame', 'kiss', 'spark', 'glow'],
    phrases: ['neon heart', 'city lights', 'night drive', 'pink haze', 'electric dream', 'burn so bright', 'rave all night', 'glow in dark', 'too much light', 'high voltage'],
  },
  cyber: {
    words: ['neon', 'hex', 'null', 'zero', 'pixel', 'glitch', 'virus', 'proxy', 'root', 'sudo', 'matrix', 'vapor', 'chrome', 'nano', 'techno', 'signal', 'lag', 'disconnect', 'offline', 'online', 'unknown', 'guest', 'sys', 'byte', 'data', 'echo', '404', '500', '2ch', 'anon', 'код', 'ноль', 'сбой', 'глюк', 'пиксель', 'сеть', 'оффлайн', 'юзер', 'анон', 'система', 'поток', 'шум'],
    adjs: ['cyber', 'digital', 'dead', 'blue', 'hidden', 'ghost', 'deep', 'fast', 'silent', 'broken', 'local', 'remote'],
    nouns: ['ghost', 'signal', 'protocol', 'error', 'user', 'dream', 'heart', 'system', 'web', 'proxy', 'wave', 'code', 'boot'],
    phrases: ['404 not found', 'no signal', 'user not found', 'offline forever', 'ghost in shell', 'system error', 'disconnect me', 'dead channel', 'local ghost', 'lost in web', 'null and void', 'please reconnect'],
  },
  glitch: {
    words: ['glitch', 'static', 'error', 'broken', 'artifact', 'shift', 'corrupt', 'fuzzy', 'noise', 'tv', 'chroma', 'jitter', 'sync', 'lost', 'frame', 'loop', 'skip', 'buffer', 'debug', 'crash', 'глюк', 'сбой', 'помехи', 'сдвиг', 'шум', 'ошибка', 'поломка', 'тв', 'сигнал'],
    adjs: ['broken', 'glitchy', 'corrupted', 'fuzzy', 'noisy', 'lost', 'bad', 'low', 'dead', 'wrong', 'static', 'random'],
    nouns: ['frame', 'signal', 'tape', 'screen', 'dream', 'channel', 'pixel', 'wave', 'code', 'noise', 'memory', 'ghost'],
    phrases: ['no signal', 'lost signal', 'bad connection', 'please stand by', 'broken tape', 'dead pixels', 'error error', 'static noise', 'out of sync', 'rewind me', 'pause the tape', 'screen tear'],
  },
  nature: {
    words: ['moss', 'fern', 'sage', 'willow', 'meadow', 'river', 'pebble', 'thistle', 'maple', 'acorn', 'mushroom', 'fog', 'birch', 'forest', 'rainfall', 'petrichor', 'mossy', 'frog', 'toad', 'snail', 'moth', 'crane', 'fawn', 'foxglove', 'nightowl', 'dew', 'clover', 'ivy', 'мох', 'туман', 'лист', 'роса', 'ива', 'клевер', 'лягушка', 'сова', 'жук', 'гриб', 'тень', 'лес', 'трава', 'корень', 'гроза', 'камыш', 'ящерица'],
    adjs: ['green', 'wild', 'quiet', 'forest', 'mossy', 'rainy', 'soft', 'feral', 'wet', 'deep', 'little', 'ancient'],
    nouns: ['frog', 'moss', 'forest', 'leaf', 'river', 'stone', 'moth', 'owl', 'deer', 'fern', 'mushroom', 'rain', 'garden', 'root'],
    phrases: ['forest spirit', 'moss and dew', 'quiet frog', 'wet leaves', 'river stone', 'owl in fog', 'green silence', 'overgrown', 'small forest', 'rain on moss', 'wild and quiet', 'mushroom friend'],
  },
  warm: {
    words: ['ember', 'sunset', 'autumn', 'honey', 'amber', 'cinnamon', 'ochre', 'marigold', 'saffron', 'cider', 'sundown', 'apricot', 'goldn', 'burn', 'apricot', 'rust', 'cozy', 'maple', 'harvest', 'янтарь', 'закат', 'осень', 'пряник', 'мёд', 'корица', 'огонёк', 'зола', 'тепло', 'рыжик', 'солнце', 'трава', 'песок', 'очаг', 'листва'],
    adjs: ['golden', 'warm', 'rusty', 'amber', 'autumn', 'honey', 'soft', 'late', 'slow', 'burnt', 'orange', 'sweet'],
    nouns: ['sun', 'ember', 'leaf', 'fire', 'hour', 'honey', 'cider', 'tea', 'sweater', 'light', 'evening', 'window', 'smoke'],
    phrases: ['golden hour', 'autumn light', 'warm ember', 'slow evening', 'honey and tea', 'rust and gold', 'late sunset', 'cozy fire', 'amber eyes', 'sweet october', 'warm like you', 'burning slow'],
  },
  cold: {
    words: ['frost', 'icicle', 'glacier', 'snowfall', 'january', 'winter', 'crystal', 'silver', 'north', 'polar', 'icy', 'coldwave', 'midnight', 'starlight', 'bluehour', 'snow', 'hail', 'winterlude', 'lumen', 'glint', 'зима', 'лёд', 'иней', 'снег', 'стужа', 'север', 'мороз', 'звёзды', 'холод', 'метель', 'кристалл', 'серебро', 'ночь'],
    adjs: ['cold', 'icy', 'pale', 'white', 'silver', 'frozen', 'blue', 'quiet', 'still', 'winter', 'clean', 'glassy'],
    nouns: ['snow', 'ice', 'star', 'moon', 'wind', 'glass', 'night', 'silence', 'breath', 'dawn', 'lake', 'frost', 'feather'],
    phrases: ['cold morning', 'ice in veins', 'blue hour', 'winter silence', 'frozen heart', 'snow on glass', 'quiet winter', 'silver moon', 'still water', 'white noise', 'cold to touch', 'north wind'],
  },
  mono: {
    words: ['ink', 'blank', 'paper', 'mono', 'noir', 'sketch', 'erase', 'page', 'white', 'black', 'grey', 'copy', 'original', 'text', 'margin', 'line', 'draft', '2ch', 'anon', 'тлен', 'белый', 'чёрный', 'контур', 'след', 'пустота', 'черновик', 'линия', 'поле', 'знак', 'абзац'],
    adjs: ['blank', 'white', 'black', 'pale', 'plain', 'raw', 'quiet', 'clean', 'grey', 'empty', 'first', 'last'],
    nouns: ['page', 'ink', 'line', 'text', 'dot', 'frame', 'shadow', 'paper', 'letter', 'sign', 'draft', 'margin'],
    phrases: ['blank page', 'black ink', 'white noise', 'no color', 'just lines', 'empty paper', 'mono heart', 'first draft', 'grey morning', 'no name', 'plain text', 'black and white'],
  },
  art: {
    words: ['senpai', 'sensei', 'chan', 'kun', 'nyaa', 'neko', 'kitsune', 'sakura', 'yuki', 'hoshi', 'tsuki', 'sora', 'kuro', 'shiro', 'akari', 'haru', 'mio', 'yuu', 'rei', 'kaori', 'aiko', 'ren', 'rin', 'hana', 'kaze', '2ch', 'anime', 'аниме', 'тян', 'кун', 'кото', 'юки', 'хару', 'сакура', 'неко', 'кицунэ', 'сэмпай', 'тяночка'],
    adjs: ['dark', 'little', 'sweet', 'blue', 'lost', 'shy', 'lazy', 'sleepy', 'pink', 'cute', 'bored', 'silent'],
    nouns: ['cat', 'girl', 'boy', 'dream', 'star', 'moon', 'flower', 'fox', 'angel', 'ghost', 'heart', 'rain', 'soul', 'eye'],
    phrases: ['anime girl', 'neko chan', 'kitsune mask', 'sakura rain', 'small ghost', 'paper moon', 'blue haired', 'sleepy cat', 'manga dream', '2d forever', 'nya desu', 'last episode'],
  },
  photo: {
    words: ['polaroid', 'film', 'archive', 'memory', 'noise', 'grain', 'snapshot', 'retro', 'cassette', 'walkman', 'frame', 'exposure', 'flash', 'negative', 'shutter', 'плёнка', 'архив', 'кадр', 'вспышка', 'память', 'шум', 'зерно', 'снимок', 'негатив', 'фокус'],
    adjs: ['faded', 'old', 'warm', 'grainy', 'soft', 'lost', 'yellow', 'grey', 'blurry', 'still', 'last', 'frozen'],
    nouns: ['photo', 'memory', 'summer', 'frame', 'light', 'face', 'street', 'day', 'moment', 'window', 'film', 'shadow'],
    phrases: ['film grain', 'old photo', 'summer 2007', 'lost memory', 'polaroid heart', 'vhs dream', 'blurry face', 'last summer', 'keep the frame', 'faded picture', 'flash of light', 'remember this'],
  },
  street: {
    words: ['vhs', '90s', '2000', 'archive', 'cassette', 'retro', 'turbo', 'skate', 'trap', 'gang', 'noir', 'lurker', 'outsider', 'looser', 'loser', 'kid', 'boy', 'hooligan', 'obox', 'нигилист', 'двор', 'улица', 'свой', 'чужой', 'скит', 'треск', 'бетон', 'асфальт', 'район', 'шпана'],
    adjs: ['lost', 'local', 'street', 'wild', 'cheap', 'old', 'cool', 'dead', 'lazy', 'mad', 'nasty', 'silent'],
    nouns: ['kid', 'boy', 'ghost', 'dog', 'tape', 'block', 'street', 'corner', 'noise', 'crew', 'dealer', 'skate'],
    phrases: ['street kid', 'local ghost', 'dead end', 'no future', 'bad kid', 'lost boy', 'block noise', 'skate or die', 'after school', 'corner store', 'nine to five', 'out of town'],
  },
};

/* Дополнительные стилевые украшения (символы), совместимые со Steam. */
const DECOR = {
  emo: { pre: ['x', 'xx', '_', '.', '~', '†', '☆', '♡', '⋆'], suf: ['x', 'xx', '__', '..', '~', '†', '☆', '♡', '⋆'] },
  soft: { pre: ['~', '♡', '·', '⋆', '☁', '✿', '˚'], suf: ['~', '♡', '·', '⋆', '☁', '✿', '˚'] },
  goth: { pre: ['†', '✞', '☠', '✟', '§'], suf: ['†', '✞', '☠', '✟', '§'] },
  kawaii: { pre: ['✿', '♡', '⋆', '˚', '☆', '❀'], suf: ['✿', '♡', '⋆', '˚', '☆', '❀'] },
  cyber: { pre: ['//', '::', '__', '>', '[', '<'], suf: ['//', '::', '__', '>', ']', '_'] },
  glitch: { pre: ['//', '::', 'x', '_', '~'], suf: ['_', '//', '::', 'x', '~', '_'] },
  cold: { pre: ['*', '·', '❄', '⋆', '_'], suf: ['*', '·', '❄', '⋆', '_'] },
  dark: { pre: ['_', '.', '†', '✞', 'x'], suf: ['_', '.', '†', '✞', 'x'] },
};
const DEFAULT_DECOR = { pre: ['_', '.', 'x', '~', '☆', '♡'], suf: ['_', '.', 'x', '~', '☆', '♡'] };

/* -------------------------------------------------------------------------- */
/*  Стиль из личных ников                                                     */
/* -------------------------------------------------------------------------- */

const LEET_MAP = { a: '4', e: '3', i: '1', o: '0', s: '5', t: '7' };
const LEET_TABLE = { a: ['4', '@'], e: ['3'], i: ['1'], o: ['0'], s: ['5', '$'], t: ['7'], b: ['8'], g: ['9'], z: ['2'] };
const CYRILLIC_RE = /[а-яё]/i;
const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/;
const DIGIT_RE = /\d/;
const LEADING_SYMBOL_RE = /^[^a-zа-яё0-9\u3040-\u30ff\u3400-\u9fff]+|(?<!^)[^a-zа-яё0-9\u3040-\u30ff\u3400-\u9fff]+$/i;

/**
 * Извлекает стилевые предпочтения из списка ников (например, из профиля SteamHistory
 * или ников, которые пользователь ставит в non-Steam-играх).
 */
function analyzeProfile(profileNicks) {
  const list = (Array.isArray(profileNicks) ? profileNicks : DEFAULT_PROFILE_NICKS)
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .slice(0, 48);
  const count = Math.max(1, list.length);
  let lower = 0;
  let spaces = 0;
  let leet = 0;
  let digits = 0;
  let symbols = 0;
  let cjk = 0;
  let doubleTail = 0;
  let bold = 0; // Заглавная первая буква или Caps
  let totalLen = 0;
  let cyr = 0;
  for (const raw of list) {
    const nic = raw.replace(/\s+/g, ' ').trim();
    totalLen += nic.length;
    const letters = nic.replace(/[^a-zA-Zа-яА-ЯёЁ]/g, '');
    if (letters && letters === letters.toLowerCase()) lower += 1;
    if (/\s/.test(nic)) spaces += 1;
    if (/[a-zA-Z]/.test(nic) && /[01345789]/.test(nic) && /[a-zA-Z]{2,}/.test(nic.replace(/[01345789]/g, (ch) => {
      const rev = { '4': 'a', '3': 'e', '1': 'i', '0': 'o', '5': 's', '7': 't', '8': 'b', '9': 'g', '2': 'z' };
      return rev[ch] || ch;
    }))) leet += 1;
    if (DIGIT_RE.test(nic)) digits += 1;
    if (/[^a-zA-Zа-яА-ЯёЁ0-9\s]/.test(nic)) symbols += 1;
    if (CJK_RE.test(nic)) cjk += 1;
    if (/([a-zA-Zа-яА-ЯёЁ])\1\s*$/u.test(nic)) doubleTail += 1;
    if (/[A-ZА-ЯЁ]/.test(nic)) bold += 1;
    if (CYRILLIC_RE.test(nic)) cyr += 1;
  }
  const ratio = (n) => clamp(n / count, 0, 1);
  return {
    count: list.length,
    lowercase: ratio(lower),
    spaces: ratio(spaces),
    leet: ratio(leet),
    digits: ratio(digits),
    symbols: ratio(symbols),
    cjk: ratio(cjk),
    doubleTail: ratio(doubleTail),
    caps: ratio(bold),
    cyrillic: ratio(cyr),
    avgLength: totalLen / count,
    has2ch: list.some((nic) => /2ch|dvach|двач|anon|анон/i.test(nic)),
  };
}

/* -------------------------------------------------------------------------- */
/*  Генерация ников                                                           */
/* -------------------------------------------------------------------------- */

function cleanNick(raw) {
  let text = String(raw || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (text.length > MAX_NICK_CHARS) {
    // Не режем суррогатные пары и составные эмодзи.
    const chars = Array.from(text);
    text = chars.slice(0, MAX_NICK_CHARS).join('').trim();
  }
  while (text && Buffer.byteLength(text, 'utf8') > MAX_NICK_BYTES) {
    const chars = Array.from(text);
    chars.pop();
    text = chars.join('').trim();
  }
  return text;
}

function pick(rng, list) {
  if (!list || !list.length) return '';
  return list[Math.floor(rng() * list.length) % list.length];
}

function maybeLeet(rng, word, probability) {
  if (rng() > probability) return word;
  const chars = Array.from(word);
  let changed = false;
  const out = chars.map((ch) => {
    const low = ch.toLowerCase();
    const table = LEET_TABLE[low];
    if (!table) return ch;
    // Не превращаем весь ник в цифры: заменяем примерно каждую вторую подходящую букву.
    if (rng() < 0.55) {
      changed = true;
      return table[Math.floor(rng() * table.length)];
    }
    return ch;
  });
  return changed ? out.join('') : word;
}

function randomDigits(rng, length) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += String(Math.floor(rng() * 10));
  return out;
}

function randomLetters(rng, length) {
  const alphabet = 'aeiouxyz';
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(rng() * alphabet.length)];
  return out;
}

function doubleTail(rng, word) {
  const chars = Array.from(word);
  if (!chars.length) return word;
  const last = chars[chars.length - 1];
  const repeat = 1 + Math.floor(rng() * 3);
  return word + last.repeat(repeat);
}

/**
 * Подбирает слова из лексиконов нескольких вайбов, чтобы ник соответствовал
 * и основному настроению, и оттенкам (например, тёмный + каваи = «dead bunny»).
 */
function buildCandidates(rng, vibeIds, style, salt) {
  const primary = vibeIds[0] || 'mono';
  const secondary = vibeIds[1] || primary;
  const tertiary = vibeIds[2] || secondary;
  const lex = LEXICON[primary] || LEXICON.mono;
  const lex2 = LEXICON[secondary] || lex;
  const lex3 = LEXICON[tertiary] || lex2;
  const decor = DECOR[primary] || DEFAULT_DECOR;

  // Вероятности стилей: личный профиль задаёт базу, соль рандомизирует подбор.
  const leetP = clamp(0.1 + style.leet * 0.75 + (rng() - 0.5) * 0.25, 0.05, 0.85);
  const digitP = clamp(0.1 + style.digits * 0.5 + rng() * 0.25, 0.05, 0.6);
  const spaceP = clamp(0.14 + style.spaces * 0.45 + (rng() - 0.5) * 0.2, 0.05, 0.7);
  const symbolP = clamp(0.08 + style.symbols * 0.6 + rng() * 0.18, 0.03, 0.55);
  const doubleP = clamp(0.06 + style.doubleTail * 0.5 + rng() * 0.15, 0.03, 0.5);
  const cjkP = clamp(0.04 + style.cjk * 0.6 + (primary === 'art' ? 0.18 : 0) + (primary === 'kawaii' ? 0.08 : 0), 0.02, 0.6);
  const cyrP = clamp(0.08 + style.cyrillic * 0.5 + (primary === 'emo' || primary === 'dark' ? 0.08 : 0), 0.03, 0.6);

  const decorate = (word, force = false) => {
    if (force || rng() < symbolP) {
      const usePre = rng() < 0.55;
      const sym = usePre ? pick(rng, decor.pre) : pick(rng, decor.suf);
      return usePre ? `${sym}${word}` : `${word}${sym}`;
    }
    return word;
  };

  const words = [];
  const add = (value) => {
    const nic = cleanNick(value);
    if (nic && !words.includes(nic)) words.push(nic);
  };

  const word = () => pick(rng, lex.words);
  const word2 = () => pick(rng, lex2.words);
  const word3 = () => pick(rng, lex3.words);
  // Русские слова берём с той же вероятностью, что и английские, но с поправкой на профиль.
  const chooseWord = () => {
    const pool = rng() < 0.5 ? lex : (rng() < 0.65 ? lex2 : lex3);
    const all = pool.words;
    const cyr = all.filter((w) => CYRILLIC_RE.test(w));
    const nonCyr = all.filter((w) => !CYRILLIC_RE.test(w));
    if (cyr.length && rng() < cyrP) return pick(rng, cyr);
    return pick(rng, nonCyr.length ? nonCyr : all);
  };
  const chooseWordAny = () => {
    const roll = rng();
    if (roll < 0.55) return word();
    if (roll < 0.8) return word2();
    return word3();
  };

  const cjkWords = ['ゆき', 'はる', 'そら', 'つき', 'ほし', 'ねこ', 'くろ', 'しろ', 'さくら', 'あめ', 'こえ', 'ゆめ', 'ナナ', 'ミオ', 'レイ', 'ユウ', '猫', '月', '雪', '星', '夢', '空', '花', '黒'];
  const twoChBases = ['2ch', 'anon', '2ch anon', '2ch_anon', 'anon2ch', 'тред', 'мимо', 'анон', 'lurker', 'bump', 'op'];
  const makeCjk = () => {
    const a = pick(rng, cjkWords);
    if (rng() < 0.5) return `${a}${pick(rng, ['chan', 'kun', 'san', 'nya', 'desu', '_chan', '2', 'っ'])}`;
    return `${a}${pick(rng, ['ちゃん', 'くん', 'さん'])}`;
  };
  const cyrWord = () => {
    const pool = [lex, lex2, lex3].find((l) => l.words.some((w) => CYRILLIC_RE.test(w)));
    return pool ? pick(rng, pool.words.filter((w) => CYRILLIC_RE.test(w))) : chooseWordAny();
  };

  // 1. Одно слово (лёгкий leet по профилю).
  add(maybeLeet(rng, chooseWord(), leetP * 0.8));
  // 2. Фраза «прилагательное + существительное» (в стиле «jane air» / «dead inside»).
  const phraseAdj = rng() < 0.5 ? pick(rng, lex.adjs) : pick(rng, lex2.adjs);
  const phraseNoun = rng() < 0.6 ? pick(rng, lex.nouns) : pick(rng, lex2.nouns);
  const spacey = style.spaces >= 0.35;
  const joiner = spacey && rng() < 0.8 ? ' ' : (rng() < 0.5 ? '_' : ' ');
  add(maybeLeet(rng, `${phraseAdj}${joiner}${phraseNoun}`, leetP * 0.6));
  // 3. Готовая фраза из лексикона (или смесь вайбов).
  const phrasePool = rng() < 0.7 ? lex.phrases : lex2.phrases;
  const phraseJoiner = spacey ? (rng() < 0.8 ? ' ' : '_') : (rng() < spaceP ? ' ' : '_');
  add(maybeLeet(rng, pick(rng, phrasePool).replace(/\s+/g, phraseJoiner), leetP * 0.5));
  // 4. Слово + цифры (как «gl0wrm» или «mio777») — если профиль любит цифры.
  if (style.digits >= 0.12 || rng() < digitP) {
    const base = maybeLeet(rng, chooseWordAny(), leetP);
    const digits = rng() < 0.6 ? randomDigits(rng, 2 + Math.floor(rng() * 2)) : String(100 + Math.floor(rng() * 900));
    add(rng() < 0.5 ? `${base}${digits}` : `${base}_${digits}`);
  }
  // 5. Подпись стиля: 2ch/anon, если в личном профиле есть такой ник.
  if (style.has2ch) {
    add(maybeLeet(rng, pick(rng, twoChBases), leetP * 0.4));
  } else {
    // Короткий ник: обрезанное слово + цифры или слово с хвостом из букв.
    if (rng() < 0.5) {
      const w = chooseWordAny();
      const cut = 3 + Math.floor(rng() * Math.max(1, Math.min(5, w.length - 3)));
      add(maybeLeet(rng, w.slice(0, cut) + (digitP > 0.3 ? randomDigits(rng, 1 + Math.floor(rng() * 2)) : ''), leetP * 0.7));
    } else {
      const w = chooseWordAny();
      const extra = rng() < 0.5 ? randomLetters(rng, 1 + Math.floor(rng() * 2)) : '';
      add(`${w}${extra}` === w ? doubleTail(rng, w) : `${w}${extra}`);
    }
  }
  // 6. Подпись стиля: leet-ник, если профиль его использует; иначе украшение.
  if (style.leet >= 0.1) {
    add(maybeLeet(mulberry32((rng() * 4294967296) >>> 0), chooseWordAny(), 1));
  } else if (symbolP > 0.1 || rng() < 0.3) {
    add(decorate(chooseWordAny(), false));
  }
  // 7. Подпись стиля: удвоенная последняя буква («eliaNNNN»), CJK («猫ちゃん») или украшение.
  if (style.doubleTail >= 0.15) add(doubleTail(rng, chooseWordAny()));
  if (style.cjk >= 0.15) add(makeCjk());
  else if (cjkP > 0.2 && rng() < cjkP) add(makeCjk());
  if (style.symbols >= 0.12 || rng() < symbolP * 0.5) add(decorate(chooseWordAny(), true));
  // 8. Двухсловная комбинация из разных вайбов (контраст, характер).
  {
    const a = pick(rng, lex.adjs);
    const pool3 = lex3.words.filter((w) => !CYRILLIC_RE.test(w));
    const b = pick(rng, pool3.length ? pool3 : lex3.words);
    add(maybeLeet(rng, `${a} ${b}`, leetP * 0.45));
  }
  // 9. Кириллица, если она есть в профиле; иначе слово/фраза из лексикона.
  if (style.cyrillic >= 0.2) add(maybeLeet(rng, cyrWord(), leetP * 0.5));
  add(maybeLeet(rng, chooseWordAny(), leetP * 0.5));
  add(maybeLeet(rng, pick(rng, rng() < 0.5 ? lex.phrases : lex2.phrases).replace(/\s+/g, phraseJoiner), leetP * 0.4));

  // Уникализируем и чистим.
  const unique = [];
  for (const nic of words) {
    const clean = cleanNick(nic);
    if (!clean || unique.includes(clean)) continue;
    unique.push(clean);
  }
  return unique;
}

/**
 * Генерирует ники под аватарку.
 *
 * @param {object} stats — результат analyzePixels
 * @param {object} [options]
 * @param {string[]} [options.profileNicks] — личные ники (стиль пользователя)
 * @param {number} [options.salt] — соль для «Другой набор»
 * @param {Array<{id:string,score:number}>} [options.vibes] — заранее посчитанные вайбы
 * @param {number} [options.count] — сколько ников вернуть (по умолчанию 8)
 */
function generateNicks(stats, options = {}) {
  const s = stats || {};
  const vibes = Array.isArray(options.vibes) && options.vibes.length ? options.vibes : classifyVibes(s);
  const vibeIds = vibes.map((v) => v.id);
  const profileNicks = Array.isArray(options.profileNicks) ? options.profileNicks : DEFAULT_PROFILE_NICKS;
  const style = analyzeProfile(profileNicks);
  const salt = Number(options.salt) || 0;
  const count = clamp(Number(options.count) || 8, 3, 16);
  const seed = (((s.seed >>> 0) ^ hashString(vibeIds.join(','))) + Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  const rng = mulberry32(seed);

  let list = [];
  for (let attempt = 0; attempt < 4 && list.length < count; attempt += 1) {
    const batch = buildCandidates(mulberry32((seed + Math.imul(attempt + 1, 0x85ebca6b)) >>> 0), vibeIds, style, salt + attempt);
    for (const nic of batch) {
      if (!list.includes(nic)) list.push(nic);
    }
  }
  // Если лексиконы вдруг выдали меньше count (крайне редко) — добираем словами.
  if (list.length < count) {
    const pool = LEXICON[vibeIds[0]] || LEXICON.mono;
    for (const w of [...pool.words, ...pool.phrases]) {
      if (list.length >= count) break;
      const nic = cleanNick(w);
      if (nic && !list.includes(nic)) list.push(nic);
    }
  }
  return list.slice(0, count);
}

/** Полный результат для одной аватарки: вайбы + ники. */
function buildNickResult(stats, options = {}) {
  const vibes = classifyVibes(stats);
  const nicks = generateNicks(stats, { ...options, vibes });
  return {
    vibes: vibes.map((v) => ({ id: v.id, score: v.score })),
    nicks,
  };
}

module.exports = {
  VIBES,
  VIBE_IDS,
  DEFAULT_PROFILE_NICKS,
  MAX_NICK_CHARS,
  MAX_NICK_BYTES,
  LEXICON,
  hashString,
  mulberry32,
  analyzePixels,
  classifyVibes,
  vibeMeta,
  analyzeProfile,
  generateNicks,
  buildNickResult,
  cleanNick,
};
