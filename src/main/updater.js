'use strict';

/**
 * Автообновление Steam Switcher через GitHub Releases API.
 *
 * Поддерживаются две автоматически обновляемые сборки:
 *   - NSIS (установленная): скачивается setup-x64.exe и запускается в тихом режиме /S --updated;
 *   - portable: скачивается новый portable-x64.exe, а небольшая команда-скрипт подменяет
 *     файл после выхода процесса и перезапускает приложение.
 * Для dev/unpacked-сборок доступно только скачивание и открытие страницы релиза.
 *
 * Модуль не зависит от Electron: все внешние операции (fetch, spawn, quit, notify, shell)
 * передаются через options — это позволяет покрыть логику юнит-тестами.
 */

const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');

const DEFAULT_FEED = 'https://api.github.com/repos/ymep/steam-switcher/releases/latest';
const RELEASES_PAGE = 'https://github.com/ymep/steam-switcher/releases/latest';
const CHECK_TIMEOUT_MS = 15000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const BROADCAST_THROTTLE_MS = 120;
const MAX_NOTES_LENGTH = 8000;

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i.exec(String(value || '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

function cleanNotes(value) {
  const text = String(value || '').replace(/\r\n?/g, '\n').trim();
  if (text.length <= MAX_NOTES_LENGTH) return text;
  return `${text.slice(0, MAX_NOTES_LENGTH)}\n…`;
}

function normalizeRelease(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tag = String(raw.tag_name || raw.tag || '').trim();
  const version = tag.replace(/^v/i, '');
  const parsed = parseVersion(version);
  if (!parsed) return null;
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  return {
    version,
    tag,
    name: String(raw.name || tag || version).trim().slice(0, 120),
    notes: cleanNotes(raw.body),
    htmlUrl: String(raw.html_url || '').trim(),
    publishedAt: String(raw.published_at || raw.created_at || '').trim(),
    prerelease: raw.prerelease === true,
    draft: raw.draft === true,
    assets: assets
      .filter((asset) => asset && typeof asset === 'object' && asset.name && (asset.browser_download_url || asset.url))
      .map((asset) => ({
        name: String(asset.name).trim(),
        url: String(asset.browser_download_url || asset.url).trim(),
        size: Number(asset.size) > 0 ? Number(asset.size) : 0,
        digest: typeof asset.digest === 'string' ? asset.digest.trim().toLowerCase() : '',
      })),
  };
}

function assetNameFor(version, kind, arch = 'x64') {
  const suffix = kind === 'portable' ? `portable-${arch}` : `setup-${arch}`;
  return `Steam-Switcher-${version}-${suffix}.exe`;
}

/** Выбирает подходящий ассет релиза: portable → portable-exe, nsis → setup-exe. */
function pickAsset(release, kind, arch = 'x64') {
  if (!release || !Array.isArray(release.assets)) return null;
  const isPortable = kind === 'portable';
  const expected = assetNameFor(release.version, isPortable ? 'portable' : 'nsis', arch).toLowerCase();
  const exact = release.assets.find((asset) => asset.name.toLowerCase() === expected);
  if (exact) return exact;
  const pattern = isPortable
    ? new RegExp(`^steam[-_ ]?switcher[-_ ]?${escapeRegExp(release.version)}[-_ ]?portable.*\\.exe$`, 'i')
    : new RegExp(`^steam[-_ ]?switcher[-_ ]?${escapeRegExp(release.version)}[-_ ]?(setup|installer).*\\.exe$`, 'i');
  return release.assets.find((asset) => pattern.test(asset.name)) || null;
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Определяет тип установки:
 *   portable — запущено из portable-exe (electron-builder выставляет PORTABLE_EXECUTABLE_FILE);
 *   nsis     — установленная копия (рядом с exe лежит Uninstall Steam Switcher.exe);
 *   unpacked — распакованная сборка (win-unpacked);
 *   dev      — запуск из исходников (app.isPackaged === false).
 */
function detectInstallKind({ env = process.env, isPackaged = false, execPath = '', existsSync = fs.existsSync, override = '' } = {}) {
  if (override && ['nsis', 'portable', 'unpacked', 'dev'].includes(override)) {
    const targetPath = override === 'portable'
      ? (env.PORTABLE_EXECUTABLE_FILE || execPath || '')
      : (override === 'nsis' || override === 'unpacked' ? execPath || '' : '');
    return { kind: override, targetPath };
  }
  const portablePath = String(env.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (portablePath) return { kind: 'portable', targetPath: portablePath };
  if (!isPackaged) return { kind: 'dev', targetPath: '' };
  const dir = execPath ? path.dirname(execPath) : '';
  if (dir && existsSync(path.join(dir, 'Uninstall Steam Switcher.exe'))) {
    return { kind: 'nsis', targetPath: execPath };
  }
  return { kind: 'unpacked', targetPath: execPath };
}

function sha256File(file, fsImpl = fs) {
  const hash = nodeCrypto.createHash('sha256');
  const fd = fsImpl.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = fsImpl.readSync(fd, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fsImpl.closeSync(fd);
  }
  return hash.digest('hex');
}

function normalizeDigest(digest) {
  const value = String(digest || '').trim().toLowerCase();
  if (!value) return '';
  const hex = value.startsWith('sha256:') ? value.slice(7) : value;
  return /^[a-f0-9]{64}$/.test(hex) ? hex : '';
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Экранирование пути для .cmd-скрипта (кавычки, проценты). */
function cmdQuote(file) {
  return String(file || '').replace(/%/g, '%%').replace(/"/g, '""');
}

/**
 * Скрипт подмены portable-exe: ждёт завершения текущего процесса, заменяет файл
 * и запускает обновлённую копию. Если замена не удалась — запускает старую.
 */
function buildPortableApplyScript({ target, source, pid }) {
  return [
    '@echo off',
    'setlocal',
    `set "TARGET=${cmdQuote(target)}"`,
    `set "SOURCE=${cmdQuote(source)}"`,
    `set "PID=${Number(pid) || 0}"`,
    ':wait',
    'tasklist /FI "PID eq %PID%" /NH 2>nul | find "%PID%" >nul',
    'if errorlevel 1 goto ready',
    'ping -n 2 127.0.0.1 >nul',
    'goto wait',
    ':ready',
    'set /a TRIES=0',
    ':move',
    'move /Y "%SOURCE%" "%TARGET%" >nul 2>&1',
    'if not errorlevel 1 goto ok',
    'set /a TRIES+=1',
    'if %TRIES% GEQ 30 goto fail',
    'ping -n 2 127.0.0.1 >nul',
    'goto move',
    ':ok',
    'start "" "%TARGET%"',
    'goto end',
    ':fail',
    'start "" "%TARGET%"',
    ':end',
    'del "%~f0" >nul 2>&1',
    '',
  ].join('\r\n');
}

function createUpdater(options = {}) {
  const app = options.app || { isPackaged: false, getVersion: () => '0.0.0' };
  const userDataDir = options.userDataDir || '';
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
  const spawnImpl = options.spawnImpl || require('node:child_process').spawn;
  const fsImpl = options.fs || fs;
  const cryptoImpl = options.crypto || nodeCrypto;
  const now = options.now || (() => Date.now());
  const quitApp = options.quitApp || (() => app.quit?.());
  const notify = options.notify || (() => false);
  const openExternal = options.openExternal || (async () => {});
  const onState = options.onState || (() => {});
  const logger = options.logger || (() => {});
  const platform = options.platform || process.platform;
  const arch = options.arch || 'x64';

  const currentVersion = String(app.getVersion?.() || '0.0.0');
  const updatesDir = userDataDir ? path.join(userDataDir, 'updates') : '';
  const stateFile = updatesDir ? path.join(updatesDir, 'state.json') : '';
  const installInfo = options.install || detectInstallKind({
    env,
    isPackaged: Boolean(app.isPackaged),
    execPath: options.execPath || process.execPath,
    ...(options.existsSync ? { existsSync: options.existsSync } : {}),
    override: env.STEAM_SWITCHER_UPDATE_KIND || '',
  });

  const checkTimeoutMs = Number(options.checkTimeoutMs) > 0 ? Number(options.checkTimeoutMs) : CHECK_TIMEOUT_MS;
  const autoIntervalMs = Number(options.autoIntervalMs) > 0 ? Number(options.autoIntervalMs) : AUTO_CHECK_INTERVAL_MS;

  let autoCheck = true;
  let feed = String(options.feed || env.STEAM_SWITCHER_UPDATE_FEED || DEFAULT_FEED).trim() || DEFAULT_FEED;
  let skippedVersion = '';
  let notifiedVersion = '';
  let downloadAbort = null;
  let currentRelease = null;
  let checkSeq = 0;

  const state = {
    currentVersion,
    kind: installInfo.kind,
    targetPath: installInfo.targetPath || '',
    status: 'idle',
    release: null,
    progress: null,
    error: '',
    errorCode: '',
    skipped: false,
    lastCheckedAt: '',
    autoCheck: true,
    feed,
    canAutoInstall: installInfo.kind === 'nsis' || installInfo.kind === 'portable',
    downloadedAt: '',
    downloadPath: '',
    manual: false,
  };

  let autoTimer = null;
  let autoDelayTimer = null;
  let lastEmitAt = 0;
  let emitTimer = null;

  function snapshot() {
    return JSON.parse(JSON.stringify(state));
  }

  function emit(immediate = false) {
    const t = now();
    if (!immediate && t - lastEmitAt < BROADCAST_THROTTLE_MS) {
      if (!emitTimer) {
        emitTimer = setTimeout(() => {
          emitTimer = null;
          emit(true);
        }, BROADCAST_THROTTLE_MS - (t - lastEmitAt));
        emitTimer.unref?.();
      }
      return;
    }
    if (emitTimer) { clearTimeout(emitTimer); emitTimer = null; }
    lastEmitAt = t;
    try { onState(snapshot()); } catch (err) { logger(err); }
  }

  function readPersisted() {
    if (!stateFile) return;
    try {
      const parsed = JSON.parse(fsImpl.readFileSync(stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.lastCheckedAt === 'string') state.lastCheckedAt = parsed.lastCheckedAt;
        if (typeof parsed.notifiedVersion === 'string') notifiedVersion = parsed.notifiedVersion;
      }
    } catch { /* первый запуск или повреждённый файл — не страшно */ }
  }

  function writePersisted() {
    if (!stateFile) return;
    try {
      fsImpl.mkdirSync(updatesDir, { recursive: true });
      fsImpl.writeFileSync(stateFile, JSON.stringify({
        lastCheckedAt: state.lastCheckedAt,
        notifiedVersion,
      }, null, 2), 'utf8');
    } catch (err) { logger(err); }
  }

  /** Выбирает файл обновления для текущего (полного) релиза. */
  function downloadedFileFor(release) {
    const source = release && Array.isArray(release.assets) ? release : currentRelease;
    if (!source) return null;
    const asset = pickAsset(source, installInfo.kind === 'portable' ? 'portable' : (installInfo.kind === 'nsis' ? 'nsis' : 'portable'), arch);
    if (!asset || !updatesDir) return null;
    return { asset, file: path.join(updatesDir, path.basename(asset.name)) };
  }

  function verifyDownloaded(release) {
    const info = downloadedFileFor(release);
    if (!info) return false;
    try {
      const stat = fsImpl.statSync(info.file);
      if (!stat.isFile() || stat.size <= 0) return false;
      if (info.asset.size && stat.size !== info.asset.size) return false;
      const expected = normalizeDigest(info.asset.digest);
      if (expected && sha256File(info.file, fsImpl) !== expected) return false;
      return true;
    } catch {
      return false;
    }
  }

  function setError(error, code = '') {
    state.error = error ? String(error.message || error) : '';
    state.errorCode = code || '';
  }

  function configure(settings = {}) {
    if (typeof settings.autoUpdateCheck === 'boolean') autoCheck = settings.autoUpdateCheck;
    state.autoCheck = autoCheck;
    if (Object.prototype.hasOwnProperty.call(settings, 'skippedUpdateVersion')) {
      skippedVersion = String(settings.skippedUpdateVersion || '').trim();
    }
    if (state.release) state.skipped = Boolean(skippedVersion && skippedVersion === state.release.version);
    if (Object.prototype.hasOwnProperty.call(settings, 'updateFeed')) {
      const next = String(settings.updateFeed || '').trim();
      // Пустое значение возвращает ленту по умолчанию (или STEAM_SWITCHER_UPDATE_FEED).
      const desired = next || String(env.STEAM_SWITCHER_UPDATE_FEED || DEFAULT_FEED).trim() || DEFAULT_FEED;
      if (desired !== feed) {
        feed = desired;
        state.feed = feed;
        // Ответ незавершённой проверки старой ленты больше не применяем.
        checkSeq += 1;
        if (state.status !== 'downloading' && state.status !== 'installing' && state.status !== 'downloaded') {
          state.release = null;
          currentRelease = null;
          state.skipped = false;
          state.progress = null;
          state.downloadedAt = '';
          state.downloadPath = '';
          setError('');
          state.status = 'idle';
        }
      }
    }
    emit(true);
  }

  async function check({ manual = false } = {}) {
    if (!fetchImpl) throw new Error('Сетевой запрос недоступен');
    if (state.status === 'checking' || state.status === 'downloading' || state.status === 'installing') {
      return snapshot();
    }
    if (String(feed).toLowerCase() === 'off') {
      state.status = 'idle';
      state.error = '';
      state.errorCode = '';
      return snapshot();
    }
    if (!manual && !autoCheck) return snapshot();
    if (!manual && state.release && state.status === 'available') {
      // авто-проверка не должна сбрасывать уже показанное обновление
      return snapshot();
    }

    const previousStatus = state.status === 'downloaded' ? 'downloaded' : '';
    state.status = 'checking';
    state.manual = Boolean(manual);
    setError('');
    checkSeq += 1;
    const seq = checkSeq;
    emit(true);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), checkTimeoutMs);
    try {
      const res = await fetchImpl(feed, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Steam-Switcher/${currentVersion}`,
        },
        signal: controller.signal,
        redirect: 'follow',
      });
      if (!res || !res.ok) {
        const status = res ? res.status : 0;
        const error = new Error(status === 404
          ? 'Релизы не найдены на GitHub'
          : `Сервер обновлений ответил ошибкой${status ? ` ${status}` : ''}`);
        error.code = status === 404 ? 'NO_RELEASE' : 'HTTP_ERROR';
        throw error;
      }
      const raw = await res.json();
      if (seq !== checkSeq) return snapshot();
      const release = normalizeRelease(raw);
      if (!release) {
        const error = new Error('Некорректный ответ сервера обновлений');
        error.code = 'BAD_RELEASE';
        throw error;
      }
      if (release.draft) {
        const error = new Error('Релиз ещё не опубликован');
        error.code = 'DRAFT';
        throw error;
      }
      state.lastCheckedAt = new Date(now()).toISOString();
      writePersisted();

      if (compareVersions(release.version, currentVersion) > 0) {
        const asset = pickAsset(release, installInfo.kind === 'portable' ? 'portable' : (installInfo.kind === 'nsis' ? 'nsis' : 'portable'), arch);
        currentRelease = release;
        state.release = {
          version: release.version,
          tag: release.tag,
          name: release.name,
          notes: release.notes,
          htmlUrl: release.htmlUrl || RELEASES_PAGE,
          publishedAt: release.publishedAt,
          size: asset ? asset.size : 0,
          assetName: asset ? asset.name : '',
          arch,
        };
        state.skipped = Boolean(skippedVersion && skippedVersion === release.version);
        setError('');
        if (previousStatus === 'downloaded' && verifyDownloaded(release)) {
          state.status = 'downloaded';
        } else {
          state.status = 'available';
          state.progress = null;
          state.downloadedAt = '';
          state.downloadPath = '';
        }
        if (!manual && !state.skipped && notifiedVersion !== release.version && (installInfo.kind === 'nsis' || installInfo.kind === 'portable')) {
          notifiedVersion = release.version;
          writePersisted();
          try { notify('Steam Switcher', `Доступно обновление v${release.version}`); } catch { /* ignore */ }
        }
      } else {
        currentRelease = null;
        state.release = null;
        state.skipped = false;
        state.status = 'none';
        state.progress = null;
        state.downloadedAt = '';
        state.downloadPath = '';
        setError('');
      }
      emit(true);
      return snapshot();
    } catch (err) {
      if (seq !== checkSeq) return snapshot();
      const aborted = err?.name === 'AbortError';
      if (previousStatus === 'downloaded' && state.release) {
        // Уже скачанное обновление не теряем из-за сетевой ошибки проверки.
        state.status = 'downloaded';
      } else {
        state.status = 'error';
        if (state.release) state.skipped = Boolean(skippedVersion && skippedVersion === state.release.version);
      }
      setError(aborted ? 'Сервер обновлений не ответил вовремя' : (err?.message || 'Не удалось проверить обновления'), aborted ? 'TIMEOUT' : (err?.code || 'CHECK_FAILED'));
      emit(true);
      return snapshot();
    } finally {
      clearTimeout(timer);
    }
  }

  async function download() {
    if (state.status === 'downloading') return snapshot();
    if (state.status === 'installing') return snapshot();
    if (!state.release) {
      const error = new Error('Нет доступного обновления');
      error.code = 'NO_RELEASE';
      throw error;
    }
    if (!updatesDir) {
      const error = new Error('Не задана папка данных для загрузки обновления');
      error.code = 'NO_DIR';
      throw error;
    }
    const info = downloadedFileFor(state.release);
    if (!info) {
      setError('В релизе не найден подходящий файл обновления', 'NO_ASSET');
      emit(true);
      return snapshot();
    }
    if (verifyDownloaded(state.release)) {
      state.status = 'downloaded';
      state.downloadPath = info.file;
      state.downloadedAt = new Date(now()).toISOString();
      state.progress = { received: info.asset.size || fsImpl.statSync(info.file).size, total: info.asset.size || fsImpl.statSync(info.file).size, percent: 100, bytesPerSec: 0 };
      setError('');
      emit(true);
      return snapshot();
    }

    fsImpl.mkdirSync(updatesDir, { recursive: true });
    const partFile = `${info.file}.part`;
    try { fsImpl.rmSync(partFile, { force: true }); } catch { /* ignore */ }

    const controller = new AbortController();
    downloadAbort = controller;
    state.status = 'downloading';
    state.manual = false;
    setError('');
    state.progress = { received: 0, total: info.asset.size || 0, percent: 0, bytesPerSec: 0 };
    emit(true);

    let fd = null;
    let received = 0;
    let startedAt = now();
    let lastSampleAt = startedAt;
    let lastSampleBytes = 0;
    let speed = 0;
    try {
      const res = await fetchImpl(info.asset.url, {
        headers: { 'User-Agent': `Steam-Switcher/${currentVersion}`, Accept: 'application/octet-stream' },
        signal: controller.signal,
        redirect: 'follow',
      });
      if (!res || !res.ok || !res.body) {
        const error = new Error(`Не удалось скачать обновление${res?.status ? ` (${res.status})` : ''}`);
        error.code = 'DOWNLOAD_FAILED';
        throw error;
      }
      const total = Number(res.headers?.get?.('content-length')) || info.asset.size || 0;
      state.progress.total = total;
      fd = fsImpl.openSync(partFile, 'w');
      const reader = res.body.getReader ? res.body.getReader() : null;
      let firstChunk = true;
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          fsImpl.writeSync(fd, chunk);
          received += chunk.length;
          const t = now();
          if (t - lastSampleAt >= 250) {
            speed = Math.round(((received - lastSampleBytes) * 1000) / Math.max(1, t - lastSampleAt));
            lastSampleAt = t;
            lastSampleBytes = received;
          }
          state.progress.received = received;
          state.progress.percent = total > 0 ? Math.min(99.9, Math.round((received / total) * 1000) / 10) : 0;
          state.progress.bytesPerSec = speed;
          if (firstChunk) { firstChunk = false; emit(true); } else emit(false);
        }
      } else {
        // Фолбэк для response-объектов без getReader (например, в тестах).
        const buffer = Buffer.from(await res.arrayBuffer());
        fsImpl.writeSync(fd, buffer);
        received = buffer.length;
      }
      fsImpl.closeSync(fd);
      fd = null;
      if (total > 0 && received !== total) {
        const error = new Error(`Загрузка прервана: получено ${formatBytes(received)} из ${formatBytes(total)}`);
        error.code = 'INCOMPLETE';
        throw error;
      }
      const expected = normalizeDigest(info.asset.digest);
      if (expected) {
        const actual = sha256File(partFile, fsImpl);
        if (actual !== expected) {
          const error = new Error('Файл обновления повреждён (не совпала контрольная сумма)');
          error.code = 'DIGEST_MISMATCH';
          throw error;
        }
      }
      try { fsImpl.rmSync(info.file, { force: true }); } catch { /* ignore */ }
      fsImpl.renameSync(partFile, info.file);
      state.downloadPath = info.file;
      state.downloadedAt = new Date(now()).toISOString();
      state.progress = { received, total: total || received, percent: 100, bytesPerSec: speed };
      state.status = 'downloaded';
      setError('');
      emit(true);
      return snapshot();
    } catch (err) {
      if (fd !== null) { try { fsImpl.closeSync(fd); } catch { /* ignore */ } }
      try { fsImpl.rmSync(partFile, { force: true }); } catch { /* ignore */ }
      const cancelled = err?.name === 'AbortError' || err?.code === 'ABORTED';
      if (cancelled) {
        state.status = 'available';
        state.progress = null;
        setError('');
        emit(true);
        return snapshot();
      }
      state.status = 'available';
      state.progress = null;
      setError(err?.message || 'Не удалось скачать обновление', err?.code || 'DOWNLOAD_FAILED');
      emit(true);
      return snapshot();
    } finally {
      downloadAbort = null;
    }
  }

  function cancelDownload() {
    if (downloadAbort) {
      try { downloadAbort.abort(); } catch { /* ignore */ }
    }
    return snapshot();
  }

  function install() {
    if (state.status === 'installing') return snapshot();
    if (state.status !== 'downloaded' || !state.downloadPath || !fsImpl.existsSync(state.downloadPath)) {
      const error = new Error('Обновление ещё не скачано');
      error.code = 'NOT_DOWNLOADED';
      throw error;
    }
    if (installInfo.kind === 'nsis') {
      const child = spawnImpl(state.downloadPath, ['/S', '--updated'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on?.('error', (err) => logger(err));
      child.unref?.();
      state.status = 'installing';
      emit(true);
      setTimeout(() => { try { quitApp(); } catch (err) { logger(err); } }, 180);
      return snapshot();
    }
    if (installInfo.kind === 'portable') {
      const target = installInfo.targetPath;
      if (!target) {
        const error = new Error('Не удалось определить путь к portable-файлу');
        error.code = 'NO_TARGET';
        throw error;
      }
      const scriptPath = path.join(updatesDir, 'apply-update.cmd');
      const script = buildPortableApplyScript({ target, source: state.downloadPath, pid: process.pid });
      fsImpl.writeFileSync(scriptPath, script, 'utf8');
      const cmd = env.ComSpec || 'cmd.exe';
      const child = spawnImpl(cmd, ['/d', '/s', '/c', `"${scriptPath}"`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      child.on?.('error', (err) => logger(err));
      child.unref?.();
      state.status = 'installing';
      emit(true);
      setTimeout(() => { try { quitApp(); } catch (err) { logger(err); } }, 180);
      return snapshot();
    }
    const error = new Error('Автоустановка недоступна для этой сборки — скачайте новую версию со страницы релиза');
    error.code = 'NOT_AUTO_INSTALLABLE';
    throw error;
  }

  function skip() {
    if (!state.release) return snapshot();
    skippedVersion = state.release.version;
    state.skipped = true;
    emit(true);
    return snapshot();
  }

  function unskip() {
    skippedVersion = '';
    if (state.release) state.skipped = false;
    emit(true);
    return snapshot();
  }

  async function openRelease() {
    const url = state.release?.htmlUrl || RELEASES_PAGE;
    try { await openExternal(url); } catch (err) { logger(err); }
    return true;
  }

  function scheduleAutoCheck({ delayMs } = {}) {
    if (autoDelayTimer) { clearTimeout(autoDelayTimer); autoDelayTimer = null; }
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    if (!autoCheck) return;
    const wait = Number.isFinite(delayMs) ? Math.max(0, delayMs) : (Number(env.STEAM_SWITCHER_UPDATE_CHECK_DELAY_MS) >= 0 ? Number(env.STEAM_SWITCHER_UPDATE_CHECK_DELAY_MS) : 2800);
    autoDelayTimer = setTimeout(() => {
      autoDelayTimer = null;
      check({ manual: false }).catch((err) => logger(err));
      autoTimer = setInterval(() => {
        check({ manual: false }).catch((err) => logger(err));
      }, autoIntervalMs);
      autoTimer.unref?.();
    }, wait);
    autoDelayTimer.unref?.();
  }

  function stopAutoCheck() {
    if (autoDelayTimer) { clearTimeout(autoDelayTimer); autoDelayTimer = null; }
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  }

  readPersisted();

  return {
    state: snapshot,
    configure,
    check,
    download,
    cancelDownload,
    install,
    skip,
    unskip,
    openRelease,
    scheduleAutoCheck,
    stopAutoCheck,
    get updatesDir() { return updatesDir; },
    constants: { DEFAULT_FEED, RELEASES_PAGE, CHECK_TIMEOUT_MS },
  };
}

module.exports = {
  DEFAULT_FEED,
  RELEASES_PAGE,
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
};
