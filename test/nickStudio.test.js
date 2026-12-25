'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNickStudio, scanImageFolder, bgraToRgba } = require('../src/main/nickStudio.js');

/** Пишет «изображение» в формате тестового декодера: w,h (LE) + RGBA. */
function writeFakeImage(file, w, h, fn) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(w, 0);
  head.writeUInt32LE(h, 4);
  const body = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [r, g, b, a = 255] = fn(x, y);
      const p = (y * w + x) * 4;
      body[p] = r; body[p + 1] = g; body[p + 2] = b; body[p + 3] = a;
    }
  }
  fs.writeFileSync(file, Buffer.concat([head, body]));
}

/** Мини-эмуляция nativeImage поверх формата writeFakeImage. */
function createFakeNativeImage() {
  function fromRgba(w, h, rgba) {
    const pixels = Buffer.from(rgba);
    const api = {
      w, h,
      isEmpty: () => w <= 0 || h <= 0,
      getSize: () => ({ width: w, height: h }),
      crop: ({ x, y, width, height }) => {
        const out = Buffer.alloc(width * height * 4);
        for (let yy = 0; yy < height; yy += 1) {
          for (let xx = 0; xx < width; xx += 1) {
            const sx = Math.max(0, Math.min(w - 1, x + xx));
            const sy = Math.max(0, Math.min(h - 1, y + yy));
            pixels.copy(out, (yy * width + xx) * 4, (sy * w + sx) * 4, (sy * w + sx) * 4 + 4);
          }
        }
        return fromRgba(width, height, out);
      },
      resize: ({ width, height }) => {
        const tw = Math.max(1, width | 0);
        const th = Math.max(1, height | 0);
        const out = Buffer.alloc(tw * th * 4);
        for (let yy = 0; yy < th; yy += 1) {
          for (let xx = 0; xx < tw; xx += 1) {
            const sx = Math.min(w - 1, Math.floor((xx + 0.5) * w / tw));
            const sy = Math.min(h - 1, Math.floor((yy + 0.5) * h / th));
            pixels.copy(out, (yy * tw + xx) * 4, (sy * w + sx) * 4, (sy * w + sx) * 4 + 4);
          }
        }
        return fromRgba(tw, th, out);
      },
      toJPEG: () => Buffer.from(`fake-jpeg:${w}x${h}`),
      toPNG: () => Buffer.from(`fake-png:${w}x${h}`),
      toBitmap: () => {
        const out = Buffer.alloc(w * h * 4);
        for (let i = 0; i < w * h * 4; i += 4) {
          out[i] = pixels[i + 2]; out[i + 1] = pixels[i + 1]; out[i + 2] = pixels[i]; out[i + 3] = pixels[i + 3];
        }
        return out;
      },
    };
    return api;
  }
  return {
    createFromPath(file) {
      try {
        const buf = fs.readFileSync(file);
        if (buf.length < 8) return fromRgba(0, 0, Buffer.alloc(0));
        const w = buf.readUInt32LE(0);
        const h = buf.readUInt32LE(4);
        return fromRgba(w, h, buf.subarray(8));
      } catch {
        return fromRgba(0, 0, Buffer.alloc(0));
      }
    },
  };
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nick-studio-'));
  const pics = path.join(root, 'pics');
  const userData = path.join(root, 'userdata');
  fs.mkdirSync(path.join(pics, 'sub'), { recursive: true });
  writeFakeImage(path.join(pics, 'dark.png'), 32, 32, (x, y) => {
    const glow = Math.hypot(x - 16, y - 16) < 7;
    return glow ? [30, 90, 140, 255] : [8 + (x % 4), 12 + (y % 4), 34 + ((x + y) % 5), 255];
  });
  writeFakeImage(path.join(pics, 'pink.png'), 32, 24, (x, y) => {
    const center = Math.hypot(x - 16, y - 12) < 9;
    return center ? [250, 180, 205, 255] : [255, 246, 250, 255];
  });
  writeFakeImage(path.join(pics, 'sub', 'forest.jpg'), 24, 32, (x, y) => {
    const n = (x * 5 + y * 3) % 7;
    return [40 + n, 120 + n, 44 + n, 255];
  });
  writeFakeImage(path.join(pics, 'sub', 'sketch.png'), 32, 32, (x, y) => {
    const line = x === 8 || y === 9 || (x + y) % 13 === 0;
    return line ? [14, 14, 14, 255] : [245, 245, 245, 255];
  });
  fs.writeFileSync(path.join(pics, 'notes.txt'), 'not an image');
  fs.writeFileSync(path.join(pics, '.hidden.png'), 'hidden');
  fs.mkdirSync(path.join(pics, 'empty-folder'));
  return { root, pics, userData };
}

async function waitDone(studio, timeoutMs = 4000) {
  const startedAt = Date.now();
  while (!studio.getState().done && Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return studio.getState();
}

test('scanImageFolder: рекурсивно, только картинки, без скрытых, детерминированно', () => {
  const fixture = makeFixture();
  try {
    const files = scanImageFolder(fixture.pics);
    assert.deepEqual(files.map((f) => f.rel), ['dark.png', 'pink.png', 'sub/forest.jpg', 'sub/sketch.png']);
    for (const f of files) assert.ok(f.size > 0 && f.file.endsWith(path.basename(f.file)));
    assert.deepEqual(scanImageFolder(path.join(fixture.root, 'missing')), []);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('bgraToRgba: меняет местами синий и красный', () => {
  assert.deepEqual([...bgraToRgba(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))], [3, 2, 1, 4, 7, 6, 5, 8]);
});

test('createNickStudio: индексация, страницы, фильтры, генерация и кэш', async () => {
  const fixture = makeFixture();
  try {
    const progress = [];
    const nativeImage = createFakeNativeImage();
    const studio = createNickStudio({
      userDataDir: fixture.userData,
      nativeImage,
      getProfile: () => ['2ch', 'jane air', 'gl0wrm'],
      onProgress: (p) => progress.push(p),
    });

    const state = studio.setFolder(fixture.pics);
    assert.equal(state.total, 4);
    assert.equal(state.folderError, '');
    const done = await waitDone(studio);
    assert.equal(done.done, true);
    assert.equal(done.processed, 4);
    assert.equal(done.failed, 0);
    assert.equal(done.indexing, false);
    assert.ok(progress.length >= 1, 'события прогресса');
    assert.ok(done.counts.dark >= 1, `counts=${JSON.stringify(done.counts)}`);
    assert.ok(done.counts.kawaii >= 1 || done.counts.soft >= 1);
    assert.ok(done.counts.nature >= 1);
    assert.ok(done.counts.mono >= 1);

    // Миниатюры созданы и лежат в userData/nicks/thumbs.
    const thumbs = fs.readdirSync(path.join(fixture.userData, 'nicks', 'thumbs'));
    assert.equal(thumbs.length, 4);
    assert.ok(fs.existsSync(path.join(fixture.userData, 'nicks', 'index.json')), 'кэш сохранён');

    const page = studio.getPage({ offset: 0, limit: 2 });
    assert.equal(page.total, 4);
    assert.equal(page.filtered, 4);
    assert.equal(page.items.length, 2);
    assert.equal(page.hasMore, true);
    assert.equal(page.vibesMeta.length, 15);
    for (const item of page.items) {
      assert.ok(item.thumb.startsWith('app://nicks/') && item.thumb.endsWith('.jpg'));
      assert.ok(item.nicks.length >= 8);
      assert.ok(item.nicks.every((n) => n.length > 0));
      assert.ok(item.vibes.length >= 2);
      assert.equal(new Set(item.vibes.map((v) => v.id)).size, item.vibes.length);
    }
    const page2 = studio.getPage({ offset: 2, limit: 2 });
    assert.equal(page2.items.length, 2);
    assert.equal(page2.hasMore, false);
    assert.deepEqual(
      [...page.items, ...page2.items].map((i) => i.rel).sort(),
      ['dark.png', 'pink.png', 'sub/forest.jpg', 'sub/sketch.png'],
    );

    // Фильтр по вайбу.
    const dark = studio.getPage({ vibes: ['dark'] });
    assert.ok(dark.filtered >= 1 && dark.items.every((i) => i.vibes.some((v) => v.id === 'dark')));
    const mono = studio.getPage({ vibes: ['mono'] });
    assert.ok(mono.items.some((i) => i.rel === 'sub/sketch.png'));
    assert.equal(studio.getPage({ vibes: ['nope'] }).filtered, 4, 'неизвестный вайб игнорируется');

    // Поиск по имени и по сгенерированному нику.
    const byName = studio.getPage({ query: 'FOREST' });
    assert.equal(byName.items.length, 1);
    assert.equal(byName.items[0].rel, 'sub/forest.jpg');
    const nickSample = byName.items[0].nicks[0];
    const byNick = studio.getPage({ query: nickSample });
    assert.ok(byNick.items.some((i) => i.rel === 'sub/forest.jpg'));

    // Соль меняет ники, но не состав.
    const base = studio.getPage({ salt: 0 });
    const reroll = studio.getPage({ salt: 1 });
    assert.deepEqual(base.items.map((i) => i.rel), reroll.items.map((i) => i.rel));
    assert.notDeepEqual(base.items.map((i) => i.nicks), reroll.items.map((i) => i.nicks));

    // Случайная сортировка детерминирована для одной соли и меняется с другой.
    const rand1 = studio.getPage({ sort: 'random', salt: 0 });
    const rand2 = studio.getPage({ sort: 'random', salt: 0 });
    assert.deepEqual(rand1.items.map((i) => i.rel), rand2.items.map((i) => i.rel));
    const salts = new Set();
    for (let salt = 0; salt < 8; salt += 1) salts.add(studio.getPage({ sort: 'random', salt }).items.map((i) => i.rel).join(','));
    assert.ok(salts.size > 1, 'random-сортировка зависит от соли');

    // generate() для конкретного файла.
    const generated = studio.generate('pink.png', { salt: 2 });
    assert.equal(generated.rel, 'pink.png');
    assert.ok(generated.nicks.length >= 8);
    assert.throws(() => studio.generate('nope.png'), /не найдено/i);

    studio.destroy();

    // Второй запуск: индекс загружается из кэша, файлы заново не декодируются.
    let decodes = 0;
    const countingImage = createFakeNativeImage();
    const origCreate = countingImage.createFromPath;
    countingImage.createFromPath = (file) => { decodes += 1; return origCreate(file); };
    const studio2 = createNickStudio({
      userDataDir: fixture.userData,
      nativeImage: countingImage,
      getProfile: () => ['2ch', 'jane air', 'gl0wrm'],
    });
    studio2.setFolder(fixture.pics);
    const done2 = await waitDone(studio2);
    assert.equal(done2.processed, 4);
    assert.equal(decodes, 0, 'кэш переиспользован без декодирования');
    assert.equal(studio2.getPage({ limit: 24 }).items.length, 4);
    studio2.destroy();
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('createNickStudio: пустая/отсутствующая папка, refresh и битые файлы', async () => {
  const fixture = makeFixture();
  try {
    const nativeImage = createFakeNativeImage();
    const studio = createNickStudio({ userDataDir: fixture.userData, nativeImage });
    assert.equal(studio.setFolder('').total, 0);
    assert.equal(studio.getPage({}).items.length, 0);

    const missing = studio.setFolder(path.join(fixture.root, 'nope'));
    assert.equal(missing.folderError, 'Папка не найдена');
    assert.equal(studio.getPage({}).filtered, 0);

    // Битый файл: декодер возвращает пустое изображение — попадает в failed, не ломает остальные.
    fs.writeFileSync(path.join(fixture.pics, 'broken.jpg'), 'xx');
    studio.setFolder(fixture.pics);
    const done = await waitDone(studio);
    assert.equal(done.total, 5);
    assert.equal(done.processed, 4);
    assert.equal(done.failed, 1);
    assert.equal(studio.getPage({ limit: 24 }).items.length, 4);

    // Добавили новый файл и вызвали refresh — он появляется в индексе.
    writeFakeImage(path.join(fixture.pics, 'warm.png'), 20, 20, () => [240, 150, 70, 255]);
    studio.refresh();
    const doneAfter = await waitDone(studio);
    assert.equal(doneAfter.total, 6);
    assert.equal(doneAfter.processed, 5);
    assert.ok(studio.getPage({ limit: 24 }).items.some((i) => i.rel === 'warm.png'));
    studio.destroy();
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
