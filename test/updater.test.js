'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const {
  createUpdater,
  parseVersion,
  compareVersions,
  normalizeRelease,
  pickAsset,
  assetNameFor,
  detectInstallKind,
  sha256File,
  normalizeDigest,
  buildPortableApplyScript,
  formatBytes,
  RELEASES_PAGE,
} = require('../src/main/updater');

function makeRelease(overrides = {}) {
  const version = overrides.version || '1.2.0';
  return {
    tag_name: `v${version}`,
    name: `Steam Switcher ${version}`,
    body: '## Что нового\n- Автообновление\n- Ник-генератор',
    html_url: `https://github.com/ymep/steam-switcher/releases/tag/v${version}`,
    published_at: '2026-12-25T10:00:00Z',
    draft: false,
    prerelease: false,
    assets: [
      { name: `Steam-Switcher-${version}-portable-x64.exe`, browser_download_url: `https://example.test/portable-${version}.exe`, size: 11, digest: '' },
      { name: `Steam-Switcher-${version}-setup-x64.exe`, browser_download_url: `https://example.test/setup-${version}.exe`, size: 13, digest: '' },
    ],
    ...overrides,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    async text() { return JSON.stringify(body); },
    headers: new Map(),
  };
}

function streamResponse(text, { chunkSize = 4, contentLength = true, status = 200 } = {}) {
  const bytes = Buffer.from(text);
  let offset = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-length' && contentLength ? String(bytes.length) : null) },
    body: {
      getReader() {
        return {
          async read() {
            if (offset >= bytes.length) return { done: true, value: undefined };
            const value = bytes.subarray(offset, offset + chunkSize);
            offset += chunkSize;
            return { done: false, value };
          },
          async cancel() {},
        };
      },
    },
  };
}

function tmpDir(prefix = 'sw-updater-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeHarness({ release = makeRelease(), assetText = 'new-portable-binary', kind = 'portable', settings = {}, fetchImpl, spawnImpl, packaged = true, feed = 'https://feed.test/latest' } = {}) {
  const userDataDir = tmpDir();
  const targetExe = path.join(userDataDir, 'Steam-Switcher-1.0.0-portable-x64.exe');
  if (kind === 'portable') fs.writeFileSync(targetExe, 'old-binary');
  const calls = { fetch: [], spawn: [], quit: 0, notify: [], external: [], states: [] };
  const defaultFetch = async (url, init) => {
    calls.fetch.push({ url: String(url), init });
    if (String(url) === feed) return jsonResponse(release);
    if (String(url).includes('portable')) return streamResponse(assetText, { chunkSize: 3 });
    if (String(url).includes('setup')) return streamResponse(assetText, { chunkSize: 3 });
    return jsonResponse({ message: 'not found' }, 404);
  };
  const defaultSpawn = (file, args, opts) => {
    const child = new EventEmitter();
    child.unref = () => {};
    calls.spawn.push({ file, args, opts });
    return child;
  };
  const install = kind === 'portable'
    ? { kind: 'portable', targetPath: targetExe }
    : kind === 'nsis'
      ? { kind: 'nsis', targetPath: targetExe }
      : { kind: kind || 'dev', targetPath: '' };
  const updater = createUpdater({
    app: { isPackaged: packaged, getVersion: () => '1.0.0' },
    userDataDir,
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    install,
    arch: 'x64',
    feed,
    fetchImpl: fetchImpl || defaultFetch,
    spawnImpl: spawnImpl || defaultSpawn,
    notify: (title, body) => { calls.notify.push({ title, body }); return true; },
    openExternal: async (url) => { calls.external.push(url); },
    quitApp: () => { calls.quit += 1; },
    onState: (state) => { calls.states.push(state); },
    logger: () => {},
    checkTimeoutMs: 2000,
  });
  updater.configure(settings);
  return { updater, calls, userDataDir, targetExe, assetText };
}

test('parseVersion / compareVersions', () => {
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseVersion('2.0.0-beta.1'), [2, 0, 0]);
  assert.equal(parseVersion('abc'), null);
  assert.equal(compareVersions('1.2.0', '1.1.9'), 1);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
});

test('normalizeRelease: валидный релиз и мусор', () => {
  const release = normalizeRelease(makeRelease());
  assert.equal(release.version, '1.2.0');
  assert.equal(release.tag, 'v1.2.0');
  assert.equal(release.assets.length, 2);
  assert.equal(normalizeRelease({ tag_name: 'nightly' }), null);
  assert.equal(normalizeRelease(null), null);
  const withDigest = normalizeRelease(makeRelease({ assets: [{ name: 'a.exe', browser_download_url: 'https://x/a.exe', size: 10, digest: 'SHA256:ABCD' }] }));
  assert.equal(withDigest.assets[0].digest, 'sha256:abcd');
  assert.equal(normalizeDigest(`sha256:${'a'.repeat(64)}`), 'a'.repeat(64));
  assert.equal(normalizeDigest('sha256:abc'), '');
  assert.equal(normalizeDigest('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(normalizeDigest('sha256:zz'), '');
});

test('pickAsset: portable и nsis находят свои файлы', () => {
  const release = normalizeRelease(makeRelease());
  assert.equal(pickAsset(release, 'portable').name, 'Steam-Switcher-1.2.0-portable-x64.exe');
  assert.equal(pickAsset(release, 'nsis').name, 'Steam-Switcher-1.2.0-setup-x64.exe');
  assert.equal(assetNameFor('1.2.0', 'portable'), 'Steam-Switcher-1.2.0-portable-x64.exe');
  const legacy = normalizeRelease(makeRelease({ assets: [{ name: 'Steam-Switcher-1.2.0-portable.exe', browser_download_url: 'https://x/p.exe' }] }));
  assert.equal(pickAsset(legacy, 'portable').name, 'Steam-Switcher-1.2.0-portable.exe');
  assert.equal(pickAsset(legacy, 'nsis'), null);
});

test('detectInstallKind: portable, nsis, unpacked, dev', () => {
  assert.deepEqual(
    detectInstallKind({ env: { PORTABLE_EXECUTABLE_FILE: 'D:\\apps\\SteamSwitcher.exe' }, isPackaged: true, execPath: 'C:\\Temp\\x\\Steam Switcher.exe' }),
    { kind: 'portable', targetPath: 'D:\\apps\\SteamSwitcher.exe' },
  );
  assert.deepEqual(
    detectInstallKind({ env: {}, isPackaged: true, execPath: 'C:\\Apps\\Steam Switcher\\Steam Switcher.exe', existsSync: (p) => p.endsWith('Uninstall Steam Switcher.exe') }),
    { kind: 'nsis', targetPath: 'C:\\Apps\\Steam Switcher\\Steam Switcher.exe' },
  );
  assert.deepEqual(
    detectInstallKind({ env: {}, isPackaged: true, execPath: 'C:\\dist\\win-unpacked\\Steam Switcher.exe', existsSync: () => false }),
    { kind: 'unpacked', targetPath: 'C:\\dist\\win-unpacked\\Steam Switcher.exe' },
  );
  assert.equal(detectInstallKind({ env: {}, isPackaged: false }).kind, 'dev');
  assert.equal(detectInstallKind({ env: {}, isPackaged: true, execPath: 'C:\\x\\a.exe', existsSync: () => true, override: 'nsis' }).kind, 'nsis');
});

test('portable apply script ждёт PID, подменяет файл и запускает цель', () => {
  const script = buildPortableApplyScript({ target: 'C:\\Apps\\Steam Switcher.exe', source: 'C:\\Data\\updates\\new.exe', pid: 4242 });
  assert.match(script, /set "TARGET=C:\\Apps\\Steam Switcher\.exe"/);
  assert.match(script, /set "SOURCE=C:\\Data\\updates\\new\.exe"/);
  assert.match(script, /set "PID=4242"/);
  assert.match(script, /tasklist \/FI "PID eq %PID%"/);
  assert.match(script, /move \/Y "%SOURCE%" "%TARGET%"/);
  assert.match(script, /start "" "%TARGET%"/);
  assert.match(script, /del "%~f0"/);
  assert.ok(script.includes('\r\n'));
  assert.match(buildPortableApplyScript({ target: 'C:\\100%\\a.exe', source: 'b.exe', pid: 1 }), /C:\\100%%\\a\.exe/);
});

test('check: находит обновление, уведомляет один раз, уважает skip и off', async () => {
  const { updater, calls } = makeHarness();
  const result = await updater.check({ manual: false });
  assert.equal(result.status, 'available');
  assert.equal(result.release.version, '1.2.0');
  assert.equal(result.release.assetName, 'Steam-Switcher-1.2.0-portable-x64.exe');
  assert.equal(result.release.size, 11);
  assert.match(result.release.notes, /Автообновление/);
  assert.equal(calls.notify.length, 1);
  assert.equal(calls.fetch.length, 1);
  assert.match(calls.fetch[0].init.headers['User-Agent'], /^Steam-Switcher\/1\.0\.0/);

  // Повторная проверка не шлёт уведомление второй раз
  await updater.check({ manual: true });
  assert.equal(calls.notify.length, 1);

  // Пропуск версии: обновление остаётся, но помечено skipped
  updater.configure({ skippedUpdateVersion: '1.2.0' });
  assert.equal(updater.state().skipped, true);

  // Ручная проверка после снятия пропуска
  updater.configure({ skippedUpdateVersion: '' });
  const again = await updater.check({ manual: true });
  assert.equal(again.skipped, false);

  // Выключенная авто-проверка не ходит в сеть, ручная — ходит
  const before = calls.fetch.length;
  updater.configure({ autoUpdateCheck: false });
  await updater.check({ manual: false });
  assert.equal(calls.fetch.length, before);
  await updater.check({ manual: true });
  assert.equal(calls.fetch.length, before + 1);

  // feed=off отключает проверку полностью
  updater.configure({ updateFeed: 'off' });
  const off = await updater.check({ manual: true });
  assert.equal(off.status, 'idle');
});

test('check: версия не новее → none/error', async () => {
  for (const release of [makeRelease({ version: '1.0.0' }), makeRelease({ version: '0.9.9' })]) {
    const { updater } = makeHarness({ release });
    const result = await updater.check({ manual: true });
    assert.equal(result.status, 'none');
    assert.equal(result.release, null);
  }
  const failing = makeHarness({ fetchImpl: async () => jsonResponse({ message: 'limit' }, 403) });
  const err = await failing.updater.check({ manual: true });
  assert.equal(err.status, 'error');
  assert.equal(err.errorCode, 'HTTP_ERROR');
  assert.match(err.error, /403/);

  const notFound = makeHarness({ fetchImpl: async () => jsonResponse({ message: 'missing' }, 404) });
  const none = await notFound.updater.check({ manual: true });
  assert.equal(none.errorCode, 'NO_RELEASE');

  const bad = makeHarness({ fetchImpl: async () => jsonResponse({ tag_name: 'not-a-version' }) });
  const badRes = await bad.updater.check({ manual: true });
  assert.equal(badRes.status, 'error');
  assert.equal(badRes.errorCode, 'BAD_RELEASE');

  const throwing = makeHarness({ fetchImpl: async () => { throw new Error('network down'); } });
  const thrown = await throwing.updater.check({ manual: true });
  assert.equal(thrown.status, 'error');
  assert.match(thrown.error, /network down/);
});

test('download: прогресс, проверка размера и sha256, файл на диске', async () => {
  const assetText = 'new-portable-binary-with-digest';
  const digest = `sha256:${crypto.createHash('sha256').update(assetText).digest('hex')}`;
  const release = makeRelease();
  release.assets[0].size = Buffer.byteLength(assetText);
  release.assets[0].digest = digest;
  const { updater, calls, userDataDir, assetText: text } = makeHarness({ release, assetText });
  await updater.check({ manual: true });
  const states = [];
  // после check состояние available
  assert.equal(updater.state().status, 'available');
  const done = await updater.download();
  assert.equal(text, assetText);
  assert.equal(done.status, 'downloaded');
  assert.equal(done.progress.percent, 100);
  const file = path.join(userDataDir, 'updates', 'Steam-Switcher-1.2.0-portable-x64.exe');
  assert.equal(fs.readFileSync(file, 'utf8'), assetText);
  assert.equal(fs.existsSync(`${file}.part`), false);
  assert.equal(done.downloadPath, file);

  // повторный download использует уже скачанный файл (без сети)
  const fetchesBefore = calls.fetch.length;
  const again = await updater.download();
  assert.equal(again.status, 'downloaded');
  assert.equal(calls.fetch.length, fetchesBefore);

  // прогресс-события приходили (received растёт)
  const progressStates = calls.states.filter((s) => s.status === 'downloading' && s.progress && s.progress.received > 0);
  assert.ok(progressStates.length >= 1, 'должны быть промежуточные события прогресса');
});

test('download: несовпадение sha256 и неполная загрузка → ошибка, .part удалён', async () => {
  const release = makeRelease();
  release.assets[0].size = 5;
  release.assets[0].digest = `sha256:${'0'.repeat(64)}`;
  const mismatch = makeHarness({ release, assetText: '12345' });
  await mismatch.updater.check({ manual: true });
  const bad = await mismatch.updater.download();
  assert.equal(bad.status, 'available');
  assert.equal(bad.errorCode, 'DIGEST_MISMATCH');
  assert.equal(fs.existsSync(path.join(mismatch.userDataDir, 'updates', 'Steam-Switcher-1.2.0-portable-x64.exe')), false);
  assert.equal(fs.readdirSync(path.join(mismatch.userDataDir, 'updates')).filter((n) => n.endsWith('.part')).length, 0);

  const truncated = makeHarness({
    assetText: '12345',
    fetchImpl: async (url) => {
      if (String(url).includes('portable')) {
        return {
          ok: true, status: 200, headers: { get: () => '100' },
          body: { getReader: () => { let sent = false; return { async read() { if (sent) return { done: true }; sent = true; return { done: false, value: Buffer.from('12345') }; } }; } },
        };
      }
      return jsonResponse(makeRelease());
    },
  });
  await truncated.updater.check({ manual: true });
  const short = await truncated.updater.download();
  assert.equal(short.status, 'available');
  assert.equal(short.errorCode, 'INCOMPLETE');
});

test('download: отмена загрузки возвращает available без ошибки', async () => {
  let readerCancelled = false;
  const { updater, calls } = makeHarness({
    fetchImpl: async (url, init) => {
      if (String(url).includes('portable')) {
        return {
          ok: true, status: 200, headers: { get: () => '1000' },
          body: { getReader: () => ({ async read() { await new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }); } }) },
        };
      }
      return jsonResponse(makeRelease());
    },
  });
  await updater.check({ manual: true });
  const promise = updater.download();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(updater.state().status, 'downloading');
  updater.cancelDownload();
  const res = await promise;
  assert.equal(res.status, 'available');
  assert.equal(res.error, '');
  assert.equal(calls.quit, 0);
});

test('download: нет подходящего ассета или релиза → понятная ошибка', async () => {
  const release = makeRelease({ assets: [{ name: 'weird.zip', browser_download_url: 'https://x/w.zip', size: 3 }] });
  const { updater } = makeHarness({ release });
  await updater.check({ manual: true });
  assert.equal(updater.state().status, 'available');
  const res = await updater.download();
  assert.equal(res.status, 'available');
  assert.equal(res.errorCode, 'NO_ASSET');
  await assert.rejects(() => makeHarness().updater.download(), (err) => err.code === 'NO_RELEASE');
});

test('install portable: пишет cmd-скрипт, запускает его и завершает приложение', async () => {
  const { updater, calls, userDataDir, targetExe } = makeHarness({ assetText: 'binary-new' });
  await updater.check({ manual: true });
  await updater.download();
  const state = updater.install();
  assert.equal(state.status, 'installing');
  const scriptFile = path.join(userDataDir, 'updates', 'apply-update.cmd');
  assert.equal(fs.existsSync(scriptFile), true);
  const script = fs.readFileSync(scriptFile, 'utf8');
  assert.ok(script.includes(targetExe));
  assert.ok(script.includes(path.join(userDataDir, 'updates', 'Steam-Switcher-1.2.0-portable-x64.exe')));
  assert.equal(calls.spawn.length, 1);
  assert.equal(calls.spawn[0].file, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(calls.spawn[0].args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(calls.spawn[0].args[3], `"${scriptFile}"`);
  assert.equal(calls.spawn[0].opts.detached, true);
  assert.equal(calls.spawn[0].opts.windowsVerbatimArguments, true);
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.equal(calls.quit, 1);
  // installing — повторный вызов безопасен
  assert.equal(updater.install().status, 'installing');
  assert.equal(calls.spawn.length, 1);
});

test('install nsis: запускает setup с /S --updated и завершает приложение', async () => {
  const { updater, calls, userDataDir } = makeHarness({ kind: 'nsis', assetText: 'setup-exe' });
  await updater.check({ manual: true });
  const state = await updater.download();
  assert.equal(state.status, 'downloaded');
  assert.match(state.release.assetName, /setup-x64\.exe$/);
  const installer = path.join(userDataDir, 'updates', 'Steam-Switcher-1.2.0-setup-x64.exe');
  updater.install();
  assert.equal(calls.spawn.length, 1);
  assert.equal(calls.spawn[0].file, installer);
  assert.deepEqual(calls.spawn[0].args, ['/S', '--updated']);
  assert.equal(calls.spawn[0].opts.detached, true);
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.equal(calls.quit, 1);
});

test('install: dev/unpacked не поддерживает автоустановку; skip/unskip/openRelease', async () => {
  const dev = makeHarness({ kind: 'dev', targetPath: '' });
  await dev.updater.check({ manual: true });
  await dev.updater.download();
  assert.throws(() => dev.updater.install(), (err) => err.code === 'NOT_AUTO_INSTALLABLE');
  assert.equal(dev.calls.spawn.length, 0);

  assert.equal(dev.updater.state().canAutoInstall, false);
  const skipped = dev.updater.skip();
  assert.equal(skipped.skipped, true);
  assert.equal(dev.updater.state().skipped, true);
  const unskipped = dev.updater.unskip();
  assert.equal(unskipped.skipped, false);
  await dev.updater.openRelease();
  assert.equal(dev.calls.external[0], 'https://github.com/ymep/steam-switcher/releases/tag/v1.2.0');
});

test('install: нельзя установить без скачанного файла', () => {
  const { updater } = makeHarness();
  assert.throws(() => updater.install(), (err) => err.code === 'NOT_DOWNLOADED');
});

test('scheduleAutoCheck: отложенная авто-проверка по таймеру', async () => {
  const { updater, calls } = makeHarness();
  updater.configure({ autoUpdateCheck: true });
  updater.scheduleAutoCheck({ delayMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 90));
  updater.stopAutoCheck();
  assert.equal(calls.fetch.filter((c) => c.url === 'https://feed.test/latest').length, 1);
  assert.equal(updater.state().status, 'available');
});

test('sha256File и formatBytes', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'a.bin');
  fs.writeFileSync(file, 'hello');
  assert.equal(sha256File(file), crypto.createHash('sha256').update('hello').digest('hex'));
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(RELEASES_PAGE, 'https://github.com/ymep/steam-switcher/releases/latest');
  fs.rmSync(dir, { recursive: true, force: true });
});
