'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/main/nickEngine.js');

/** Собирает RGBA-картинку w×h из функции (x, y) → [r, g, b] или [r, g, b, a]. */
function makeImage(w, h, fn) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [r, g, b, a = 255] = fn(x, y);
      const p = (y * w + x) * 4;
      out[p] = r;
      out[p + 1] = g;
      out[p + 2] = b;
      out[p + 3] = a;
    }
  }
  return out;
}

function noise(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function flat(color) {
  return makeImage(32, 32, () => color);
}

/** Тёмная картинка с синим/фиолетовым акцентом и лёгким шумом. */
function darkBlue() {
  const rnd = noise(7);
  return makeImage(48, 48, (x, y) => {
    const base = 14 + Math.floor(rnd() * 10);
    const accent = x > 28 && x < 36 ? 90 : 0;
    return [base, base + 8, base + 34 + accent * 0.4, 255];
  });
}

/** Нежно-розовая пастель с белым фоном. */
function pastelPink() {
  const rnd = noise(11);
  return makeImage(48, 48, (x, y) => {
    const center = Math.hypot(x - 24, y - 28) < 15;
    const n = Math.floor(rnd() * 6);
    if (center) return [252 - n, 182 + n, 205 + n, 255];
    return [255, 244 - n, 249, 255];
  });
}

/** Чёрно-белый рисунок: белый фон, чёрные контуры. */
function monoSketch() {
  return makeImage(48, 48, (x, y) => {
    const line = x === 10 || x === 37 || y === 12 || (x + y) % 17 === 0;
    return line ? [12, 12, 12, 255] : [246, 246, 246, 255];
  });
}

/** Зелёный лес с пятнами мха. */
function greenForest() {
  const rnd = noise(19);
  return makeImage(48, 48, (x, y) => {
    const n = Math.floor(rnd() * 20);
    const dark = Math.hypot(x - 30, y - 20) < 12;
    return dark ? [28 + n, 74 + n, 30 + n, 255] : [58 + n, 132 + n, 48 + n, 255];
  });
}

/** Тёплый закат: оранжево-жёлто-красный градиент. */
function warmSunset() {
  return makeImage(48, 48, (x, y) => {
    const t = y / 47;
    return [250 - Math.floor(t * 20), 130 + Math.floor(t * 70), 60 + Math.floor(t * 30), 255];
  });
}

/** Неон: тёмный фон, кислотно-розовые и циановые полосы. */
function neonRave() {
  return makeImage(48, 48, (x, y) => {
    if ((x + y) % 9 < 2) return [255, 40, 180, 255];
    if ((x - y + 48) % 11 < 2) return [30, 230, 255, 255];
    if (y > 30) return [130, 40, 255, 255];
    return [8, 6, 18, 255];
  });
}

/** Фото-подобная сцена: тёплые землистые тона + шум. */
function photoStreet() {
  const rnd = noise(23);
  return makeImage(48, 48, (x, y) => {
    const n = rnd() * 36 - 18;
    const skin = Math.hypot(x - 18, y - 20) < 8;
    if (skin) return [196 + n * 0.5, 150 + n * 0.5, 122 + n * 0.5, 255];
    if (y > 34) return [92 + n, 70 + n * 0.7, 54 + n * 0.6, 255];
    return [120 + n, 96 + n, 74 + n, 255];
  });
}

test('analyzePixels: пустой буфер и прозрачные пиксели не падают', () => {
  const empty = engine.analyzePixels(new Uint8ClampedArray(0), 10, 10);
  assert.equal(empty.width, 10);
  assert.equal(empty.hueHist.length, 12);
  assert.ok(Array.isArray(empty.topColors));
  const transparent = engine.analyzePixels(makeImage(8, 8, () => [0, 0, 0, 0]), 8, 8);
  assert.ok(transparent.lum > 0.9, 'полностью прозрачное смешивается с белым');
});

test('analyzePixels: статистика тёмной и светлой картинки', () => {
  const dark = engine.analyzePixels(darkBlue(), 48, 48);
  assert.ok(dark.lum < 0.28, `lum=${dark.lum}`);
  assert.ok(dark.darkRatio > 0.6, `darkRatio=${dark.darkRatio}`);
  assert.ok(dark.hueHist[7] + dark.hueHist[8] > 0.1, 'синие оттенки');
  assert.equal(dark.width, 48);

  const light = engine.analyzePixels(pastelPink(), 48, 48);
  assert.ok(light.lum > 0.78, `lum=${light.lum}`);
  assert.ok(light.lightRatio > 0.3, `lightRatio=${light.lightRatio}`);
  assert.ok(light.hueHist[10] + light.hueHist[11] + light.hueHist[0] > 0.15, 'розовые/красные оттенки');

  const neon = engine.analyzePixels(neonRave(), 48, 48);
  assert.ok(neon.colorfulness > 0.3, `colorfulness=${neon.colorfulness}`);
  assert.ok(neon.sat > 0.45, `sat=${neon.sat}`);
});

test('analyzePixels: цветность, серость, кожа и «плоскость» различаются', () => {
  const mono = engine.analyzePixels(monoSketch(), 48, 48);
  const pink = engine.analyzePixels(pastelPink(), 48, 48);
  const photo = engine.analyzePixels(photoStreet(), 48, 48);
  const forest = engine.analyzePixels(greenForest(), 48, 48);
  assert.ok(mono.grayRatio > 0.9, `gray=${mono.grayRatio}`);
  assert.ok(mono.colorfulness < 0.08, `colorfulness=${mono.colorfulness}`);
  assert.ok(pink.colorfulness > mono.colorfulness + 0.1);
  assert.ok(forest.hueHist[3] + forest.hueHist[4] > 0.5, 'зелёные оттенки');
  assert.ok(photo.skinRatio > 0.04, `skin=${photo.skinRatio}`);
  assert.ok(mono.flatness > 0.8, `flatness=${mono.flatness}`);
  assert.ok(photo.flatness < mono.flatness, `photo flatness=${photo.flatness}`);
  assert.ok(photo.flatness < 0.5, `photo flatness=${photo.flatness}`);
  assert.ok(photo.edge > 0.03, `photo edge=${photo.edge}`);
});

test('analyzePixels: seed детерминирован и различается у разных картинок', () => {
  const a = engine.analyzePixels(darkBlue(), 48, 48);
  const b = engine.analyzePixels(darkBlue(), 48, 48);
  const c = engine.analyzePixels(pastelPink(), 48, 48);
  assert.equal(a.seed, b.seed);
  assert.notEqual(a.seed, c.seed);
  assert.ok(a.topColors.length >= 1 && a.topColors[0].startsWith('#'));
});

test('classifyVibes: характерные картинки дают ожидаемые вайбы', () => {
  const top = (img, w = 48, h = 48) => {
    const vibes = engine.classifyVibes(engine.analyzePixels(img, w, h));
    assert.ok(vibes.length >= 2 && vibes.length <= 4, 'от 2 до 4 вайбов');
    for (const v of vibes) assert.ok(engine.VIBE_IDS.includes(v.id), `неизвестный вайб ${v.id}`);
    assert.ok(vibes[0].score >= vibes[1].score, 'отсортированы по убыванию');
    return vibes.map((v) => v.id);
  };
  assert.ok(top(darkBlue()).includes('dark'));
  assert.ok(top(pastelPink()).includes('soft') || top(pastelPink()).includes('kawaii'));
  assert.ok(top(monoSketch()).includes('mono'));
  assert.ok(top(greenForest()).includes('nature'), `forest: ${top(greenForest())}`);
  assert.ok(top(warmSunset()).includes('warm'), `sunset: ${top(warmSunset())}`);
  assert.ok(top(neonRave()).includes('neon') || top(neonRave()).includes('cyber'), `neon: ${top(neonRave())}`);
  assert.ok(top(photoStreet()).includes('photo') || top(photoStreet()).includes('street'), `photo: ${top(photoStreet())}`);
  // Нейтральный серый тоже даёт вайбы (минимум 2).
  assert.ok(top(flat([128, 128, 128])).length >= 2);
  // Мусор на входе не ломает.
  assert.ok(engine.classifyVibes(null).length >= 2);
});

test('analyzeProfile: распознаёт стиль личных ников', () => {
  const style = engine.analyzeProfile([
    '2ch', 'jane air', 'gl0wrm', 'Remembered Fragrance', 'my mates are died in gates', 'eliaNNNN',
    '†dead inside†', 'котик', '猫ちゃん', 'nobody_home',
  ]);
  assert.equal(style.count, 10);
  assert.ok(style.spaces > 0.35, `spaces=${style.spaces}`);
  assert.ok(style.lowercase > 0.4, `lowercase=${style.lowercase}`);
  assert.ok(style.leet > 0, 'leet');
  assert.ok(style.digits > 0, 'digits');
  assert.ok(style.symbols > 0, 'symbols');
  assert.ok(style.cjk > 0, 'cjk');
  assert.ok(style.cyrillic > 0, 'cyrillic');
  assert.ok(style.doubleTail > 0, 'doubleTail');
  assert.equal(style.has2ch, true);
  assert.ok(style.avgLength > 3);

  const empty = engine.analyzeProfile([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.has2ch, false);
  const fallback = engine.analyzeProfile(null);
  assert.equal(fallback.count, engine.DEFAULT_PROFILE_NICKS.length);
});

test('generateNicks: детерминизм, соль меняет набор, ограничения длины', () => {
  const stats = engine.analyzePixels(darkBlue(), 48, 48);
  const a = engine.generateNicks(stats, { salt: 0 });
  const b = engine.generateNicks(stats, { salt: 0 });
  const c = engine.generateNicks(stats, { salt: 1 });
  assert.deepEqual(a, b, 'одинаковые входы → одинаковый набор');
  assert.notDeepEqual(a, c, 'соль меняет набор');
  assert.ok(a.length >= 8 && a.length <= 16, `len=${a.length}`);
  assert.equal(new Set(a).size, a.length, 'без дублей');
  for (const nic of a) {
    assert.ok(nic.length > 0);
    assert.ok(Array.from(nic).length <= engine.MAX_NICK_CHARS, `длина ${nic}`);
    assert.ok(Buffer.byteLength(nic, 'utf8') <= engine.MAX_NICK_BYTES, `байты ${nic}`);
    assert.equal(nic, nic.trim());
    assert.ok(!/[\u0000-\u001f]/.test(nic));
  }
});

test('generateNicks: разные вайбы дают разные ники и все вайбы генерируют', () => {
  for (const id of engine.VIBE_IDS) {
    const stats = { seed: 123456, lum: 0.5, sat: 0.3, contrast: 0.2, hueHist: new Array(12).fill(1 / 12) };
    const nicks = engine.generateNicks(stats, { vibes: [{ id, score: 1 }], count: 10 });
    assert.ok(nicks.length >= 8, `${id}: ${nicks.length}`);
    assert.ok(nicks.every((n) => typeof n === 'string' && n.length > 0));
    assert.ok(engine.LEXICON[id].words.length >= 20, `${id}: лексикон`);
  }
  const dark = engine.generateNicks(engine.analyzePixels(darkBlue(), 48, 48), { count: 12 });
  const soft = engine.generateNicks(engine.analyzePixels(pastelPink(), 48, 48), { count: 12 });
  const overlap = dark.filter((n) => soft.includes(n));
  assert.ok(overlap.length < 6, `пересечение слишком большое: ${overlap}`);
});

test('generateNicks: профиль влияет на стиль (пробелы/2ch)', () => {
  const stats = engine.analyzePixels(monoSketch(), 48, 48);
  const plain = engine.generateNicks(stats, { profileNicks: ['hello', 'world'], salt: 3, count: 12 });
  const twoch = engine.generateNicks(stats, { profileNicks: ['2ch anon', '2ch', 'anon 2ch'], salt: 3, count: 12 });
  assert.ok(plain.length >= 8 && twoch.length >= 8);
  const hasTwoCh = (list) => list.some((n) => /2ch|anon/i.test(n));
  // При 2ch-профиле шанс 2ch-ников выше; проверяем на наборе солей.
  let plainHits = 0;
  let twochHits = 0;
  for (let salt = 0; salt < 12; salt += 1) {
    if (hasTwoCh(engine.generateNicks(stats, { profileNicks: ['hello', 'world'], salt, count: 14 }))) plainHits += 1;
    if (hasTwoCh(engine.generateNicks(stats, { profileNicks: ['2ch anon', '2ch', 'anon 2ch'], salt, count: 14 }))) twochHits += 1;
  }
  assert.ok(twochHits > plainHits, `2ch=${twochHits} plain=${plainHits}`);
  assert.notDeepEqual(plain, twoch);
});

test('buildNickResult: полный результат с вайбами и никами', () => {
  const stats = engine.analyzePixels(warmSunset(), 48, 48);
  const result = engine.buildNickResult(stats, { salt: 5, profileNicks: engine.DEFAULT_PROFILE_NICKS });
  assert.ok(Array.isArray(result.vibes) && result.vibes.length >= 2);
  for (const v of result.vibes) {
    assert.ok(engine.VIBE_IDS.includes(v.id));
    assert.equal(typeof v.score, 'number');
  }
  assert.ok(result.nicks.length >= 8);
  assert.equal(result.vibes[0].id, engine.classifyVibes(stats)[0].id);
});

test('cleanNick: обрезает до 24 символов и 32 байт, чистит управляющие', () => {
  assert.equal(engine.cleanNick('  hello   world  '), 'hello world');
  assert.equal(engine.cleanNick('a\u0000b\nc'), 'a b c');
  assert.equal(engine.cleanNick(''), '');
  assert.equal(engine.cleanNick(null), '');
  const long = engine.cleanNick('abcdefghijklmnopqrstuvwxyz0123456789');
  assert.ok(long.length <= engine.MAX_NICK_CHARS);
  const cjk = engine.cleanNick('猫'.repeat(20));
  assert.ok(Buffer.byteLength(cjk, 'utf8') <= engine.MAX_NICK_BYTES);
  assert.equal(Array.from(cjk).length, 10);
});

test('vibeMeta: метаданные для всех вайбов', () => {
  for (const id of engine.VIBE_IDS) {
    const meta = engine.vibeMeta(id);
    assert.equal(meta.id, id);
    assert.ok(meta.label && meta.labelEn && meta.emoji);
  }
  assert.equal(engine.vibeMeta('nope').id, 'nope');
});
