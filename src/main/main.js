'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  safeStorage,
  nativeTheme,
  dialog,
  shell,
  clipboard,
  ipcMain,
  screen,
  Notification,
  protocol,
  net,
} = require('electron');
const { pathToFileURL } = require('node:url');

const { createStore, selectCodec } = require('./store');
const { detectSteam, findSteamExe } = require('./steamLocator');
const { readSteamAccounts } = require('./steamReader');
const { readSteamProcesses, readRegistryAutoLoginUser } = require('./steamSwitcher');
const { createProfileService } = require('./steamProfile');
const { createVacLiveService } = require('./vacLive');
const { createUpdater } = require('./updater');
const { createNickStudio } = require('./nickStudio');
const { registerIpc, buildDataPayload, buildTrayData } = require('./ipc');

const TRAY_WIDTH = 388;
const TRAY_DEFAULT_HEIGHT = 540;
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const ASSETS_DIR = path.join(RENDERER_DIR, 'assets');

app.setName('Steam Switcher');

// Собственная схема app:// — нужна для ES-модулей, шрифтов и строгого CSP.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host === 'avatar') {
        // Локальный кэш аватаров: app://avatar/<file>
        const name = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
        if (!avatarsDir || !/^[a-zA-Z0-9._-]+$/.test(name)) return new Response('Not found', { status: 404 });
        const filePath = path.normalize(path.join(avatarsDir, name));
        const prefix = avatarsDir.endsWith(path.sep) ? avatarsDir : avatarsDir + path.sep;
        if (!filePath.startsWith(prefix)) return new Response('Forbidden', { status: 403 });
        return await net.fetch(pathToFileURL(filePath).toString());
      }
      if (url.host === 'nicks') {
        // Миниатюры ник-генератора: app://nicks/<file>
        const name = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
        if (!nicksThumbsDir || !/^[a-zA-Z0-9._-]+$/.test(name)) return new Response('Not found', { status: 404 });
        const filePath = path.normalize(path.join(nicksThumbsDir, name));
        const prefix = nicksThumbsDir.endsWith(path.sep) ? nicksThumbsDir : nicksThumbsDir + path.sep;
        if (!filePath.startsWith(prefix)) return new Response('Forbidden', { status: 403 });
        return await net.fetch(pathToFileURL(filePath).toString());
      }
      if (url.host !== 'bundle') return new Response('Not found', { status: 404 });
      let rel = decodeURIComponent(url.pathname);
      if (!rel || rel === '/') rel = '/index.html';
      const filePath = path.normalize(path.join(RENDERER_DIR, rel));
      const rootPrefix = RENDERER_DIR.endsWith(path.sep) ? RENDERER_DIR : RENDERER_DIR + path.sep;
      if (!filePath.startsWith(rootPrefix)) return new Response('Forbidden', { status: 403 });
      return await net.fetch(pathToFileURL(filePath).toString());
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function getCliArg(name) {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : '';
}

const CLI_USER_DATA = getCliArg('user-data-dir');
const CLI_STEAM_DIR = getCliArg('steam-dir');

// Изолированная папка данных: --user-data-dir=... или переменная окружения (e2e, переносимые сборки).
const customUserDataArg = CLI_USER_DATA || process.env.STEAM_SWITCHER_USER_DATA;
if (customUserDataArg) {
  const customUserData = path.resolve(customUserDataArg);
  fs.mkdirSync(customUserData, { recursive: true });
  app.setPath('userData', customUserData);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let store = null;
let mainWindow = null;
let splashWindow = null;
let splashShownAt = 0;
let trayWindow = null;
let tray = null;
let isQuitting = false;
let detectionCache = { key: null, at: 0, value: null };
let steamStatusCache = { at: 0, value: null };
const STEAM_STATUS_TTL_MS = 4000;
let broadcastTimer = null;
let persistTimer = null;
let trayHeight = TRAY_DEFAULT_HEIGHT;
let avatarsDir = '';
let nicksThumbsDir = '';
let profileService = null;
let vacLiveService = null;
let updater = null;
let nickStudio = null;

function iconPath(name) {
  return path.join(ASSETS_DIR, name);
}

function resolvedBackground() {
  const theme = store?.settings.theme || 'light';
  const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors);
  return dark ? '#0d1014' : '#f4f6f8';
}

function applyTheme(theme) {
  try {
    nativeTheme.themeSource = ['light', 'dark', 'system'].includes(theme) ? theme : 'light';
  } catch {
    // ignore
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(resolvedBackground());
  }
}

/* -------------------------------------------------------------------------- */
/*  Steam: определение, статус                                                */
/* -------------------------------------------------------------------------- */

function customSteamPath() {
  return CLI_STEAM_DIR || process.env.STEAM_SWITCHER_STEAM_DIR || store?.settings.steamPath || '';
}

function detectSteamCached(force = false) {
  const custom = customSteamPath();
  const now = Date.now();
  if (!force && detectionCache.value && detectionCache.key === custom && now - detectionCache.at < 15000) {
    return detectionCache.value;
  }
  const value = detectSteam({
    customPath: custom,
    includeRunning: !process.env.STEAM_SWITCHER_NO_RUNNING,
  });
  detectionCache = { key: custom, at: now, value };
  return value;
}

function invalidateSteam() {
  detectionCache = { key: null, at: 0, value: null };
  steamStatusCache = { at: 0, value: null };
}

function computeSteamStatus() {
  const detection = detectSteamCached(false);
  const running = readSteamProcesses().length > 0;
  if (!detection.found) {
    return {
      found: false,
      running,
      path: '',
      exe: null,
      source: null,
      current: null,
      accountsCount: 0,
      meta: null,
      warnings: ['Steam не найден на этом компьютере'],
    };
  }

  let snapshot;
  try {
    snapshot = readSteamAccounts(detection.path);
  } catch (err) {
    return {
      found: true,
      running,
      path: detection.path,
      exe: detection.exe,
      source: detection.source,
      current: null,
      accountsCount: 0,
      meta: null,
      warnings: [err.message || 'Не удалось прочитать данные Steam'],
    };
  }

  const allLogins = new Set(snapshot.accounts.map((account) => String(account.login || '').toLowerCase()).filter(Boolean));
  let registryLogin = '';
  try { registryLogin = readRegistryAutoLoginUser(); } catch { registryLogin = ''; }
  const desiredLogin = (registryLogin && allLogins.has(registryLogin.toLowerCase()))
    ? registryLogin
    : snapshot.currentAutoLogin;

  let current = null;
  if (desiredLogin) {
    const loginLower = desiredLogin.toLowerCase();
    const info = snapshot.accounts.find((account) => String(account.login || '').toLowerCase() === loginLower);
    current = {
      login: info?.login || desiredLogin,
      steamId64: info?.steamId64 || info?.accountId || '',
      persona: info?.accountUsername || info?.login || desiredLogin,
    };
  }

  return {
    found: true,
    running,
    path: detection.path,
    exe: detection.exe,
    source: detection.source,
    current,
    autoLoginLogin: snapshot.currentAutoLogin || '',
    accountsCount: snapshot.accounts.length,
    meta: snapshot.meta,
    warnings: snapshot.warnings,
  };
}

/**
 * Статус Steam кэшируется на несколько секунд: чтение loginusers/config и синхронный
 * опрос процессов (tasklist/reg) слишком дорогие, чтобы повторять их на каждый broadcast
 * обновления профиля или VAC Live.
 */
function getSteamStatus(options = {}) {
  const now = Date.now();
  if (!options.fresh && steamStatusCache.value && now - steamStatusCache.at < STEAM_STATUS_TTL_MS) {
    return steamStatusCache.value;
  }
  const value = computeSteamStatus();
  steamStatusCache = { at: Date.now(), value };
  return value;
}

/* -------------------------------------------------------------------------- */
/*  Главное окно и окно запуска                                               */
/* -------------------------------------------------------------------------- */

function splashDisabled() {
  return process.env.STEAM_SWITCHER_E2E === '1' || process.env.STEAM_SWITCHER_NO_SPLASH === '1';
}

function createSplashWindow() {
  if (splashDisabled()) return;
  splashShownAt = Date.now();
  const settings = store?.settings || {};
  const params = new URLSearchParams({
    lang: settings.language === 'en' ? 'en' : 'ru',
    theme: settings.theme || 'light',
    themeColor: settings.themeColor || '',
    accent: settings.accentColor || '#f48120',
    version: app.getVersion(),
  });
  try {
    splashWindow = new BrowserWindow({
      width: 430,
      height: 300,
      frame: false,
      resizable: false,
      movable: true,
      transparent: true,
      backgroundColor: '#00000000',
      show: true,
      center: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      title: 'Steam Switcher',
      icon: iconPath('icon.ico'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    splashWindow.on('closed', () => { splashWindow = null; });
    splashWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    splashWindow.webContents.on('will-navigate', (event, url) => {
      if (splashWindow && url !== splashWindow.webContents.getURL()) event.preventDefault();
    });
    splashWindow.loadURL(`app://bundle/splash.html?${params.toString()}`).catch(() => {});
  } catch {
    splashWindow = null;
  }
}

function closeSplashWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    try { splashWindow.close(); } catch { /* ignore */ }
  }
  splashWindow = null;
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1080,
    minHeight: 700,
    frame: false,
    show: false,
    backgroundColor: resolvedBackground(),
    title: 'Steam Switcher',
    icon: iconPath('icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.loadURL('app://bundle/index.html');

  mainWindow.once('ready-to-show', () => {
    const reveal = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      closeSplashWindow();
      mainWindow.show();
      if (process.argv.includes('--dev')) mainWindow.webContents.openDevTools({ mode: 'detach' });
    };
    const splashMinMs = Number(process.env.STEAM_SWITCHER_SPLASH_MS) > 0 ? Number(process.env.STEAM_SWITCHER_SPLASH_MS) : 1100;
    const wait = splashWindow ? Math.max(0, splashMinMs - (Date.now() - splashShownAt)) : 0;
    if (wait > 0) setTimeout(reveal, wait);
    else reveal();
  });

  mainWindow.on('maximize', () => sendToWindow(mainWindow, 'window:maximized', true));
  mainWindow.on('unmaximize', () => sendToWindow(mainWindow, 'window:maximized', false));
  mainWindow.on('restore', () => sendToWindow(mainWindow, 'window:maximized', false));

  mainWindow.on('minimize', (event) => {
    if (store?.settings.minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && store?.settings.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (mainWindow && url !== mainWindow.webContents.getURL()) event.preventDefault();
  });
  // Нажатие Win (Meta/OS) не должно запускать поиск/палитру внутри приложения.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const key = String(input.key || '');
    const code = String(input.code || '');
    const metaKey = ['Meta', 'OS', 'Super', 'Win'].includes(key)
      || ['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight'].includes(code);
    if (metaKey && !input.control && !input.alt && !input.shift) {
      event.preventDefault();
    }
  });
}

function sendToWindow(win, channel, payload) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

function sendToWindows(channel, payload) {
  sendToWindow(mainWindow, channel, payload);
  sendToWindow(trayWindow, channel, payload);
}

function showMain(route = '') {
  hideTray();
  closeSplashWindow();
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (route) {
    sendToWindow(mainWindow, 'app:navigate', route);
  }
  sendToWindow(mainWindow, 'main:shown', true);
}

function hideMain() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
}

function minimizeMain() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (store?.settings.minimizeToTray) mainWindow.hide();
  else mainWindow.minimize();
}

function toggleMaximizeMain() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
}

function closeMain() {
  if (store?.settings.closeToTray) {
    hideMain();
    return;
  }
  quitApp();
}

function quitApp() {
  isQuitting = true;
  flushVaultPersist();
  try { updater?.stopAutoCheck(); } catch { /* ignore */ }
  try { nickStudio?.destroy(); } catch { /* ignore */ }
  app.quit();
}

/* -------------------------------------------------------------------------- */
/*  Трей и кастомное всплывающее окно трея                                    */
/* -------------------------------------------------------------------------- */

function createTray() {
  let image = nativeImage.createFromPath(iconPath('tray.ico'));
  if (image.isEmpty()) {
    image = nativeImage.createFromPath(iconPath('tray.png'));
  }
  tray = new Tray(image);
  tray.setToolTip('Steam Switcher');

  let lastClickAt = 0;
  tray.on('click', () => {
    const now = Date.now();
    if (now - lastClickAt < 280) {
      lastClickAt = 0;
      hideTray();
      showMain();
      return;
    }
    lastClickAt = now;
    toggleTray();
  });
  tray.on('right-click', () => toggleTray());
  tray.on('double-click', () => {
    hideTray();
    showMain();
  });
}

function createTrayWindow() {
  trayWindow = new BrowserWindow({
    width: TRAY_WIDTH,
    height: TRAY_DEFAULT_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    title: 'Steam Switcher',
    icon: iconPath('icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  trayWindow.setAlwaysOnTop(true, 'pop-up-menu');
  trayWindow.loadURL('app://bundle/tray.html');

  trayWindow.on('blur', () => {
    if (!trayWindow || trayWindow.isDestroyed()) return;
    if (trayWindow.webContents.isDevToolsOpened()) return;
    trayWindow.hide();
  });

  trayWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      trayWindow.hide();
    }
  });

  trayWindow.on('closed', () => {
    trayWindow = null;
  });

  trayWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  trayWindow.webContents.on('will-navigate', (event, url) => {
    if (trayWindow && url !== trayWindow.webContents.getURL()) event.preventDefault();
  });
}

function getTrayPosition(height) {
  let anchor;
  try {
    anchor = tray.getBounds();
  } catch {
    anchor = null;
  }
  const cursor = screen.getCursorScreenPoint();
  if (!anchor || !anchor.width || !anchor.height) {
    anchor = { x: cursor.x - 12, y: cursor.y - 12, width: 24, height: 24 };
  }

  const display = screen.getDisplayNearestPoint({ x: anchor.x, y: anchor.y });
  const area = display.workArea;
  const trayCenterX = anchor.x + anchor.width / 2;
  const trayCenterY = anchor.y + anchor.height / 2;

  let x = Math.round(trayCenterX - TRAY_WIDTH / 2);
  let y;
  const taskbarAtBottom = trayCenterY > area.y + area.height / 2;
  const taskbarAtTop = trayCenterY < area.y + area.height / 2 && anchor.y <= area.y + 8;
  if (taskbarAtBottom) y = Math.round(anchor.y - height - 8);
  else if (taskbarAtTop) y = Math.round(anchor.y + anchor.height + 8);
  else y = Math.round(trayCenterY - height / 2);

  x = Math.max(area.x + 8, Math.min(x, area.x + area.width - TRAY_WIDTH - 8));
  y = Math.max(area.y + 8, Math.min(y, area.y + area.height - height - 8));
  return { x, y, width: TRAY_WIDTH, height };
}

function showTray() {
  if (!trayWindow || trayWindow.isDestroyed()) createTrayWindow();
  const bounds = getTrayPosition(trayHeight);
  trayWindow.setBounds(bounds, false);
  trayWindow.show();
  trayWindow.focus();
  sendToWindow(trayWindow, 'tray:refresh', true);
}

function hideTray() {
  if (trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) trayWindow.hide();
}

function toggleTray() {
  if (trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) hideTray();
  else showTray();
}

function resizeTray(height) {
  const nextHeight = Math.max(280, Math.min(760, Math.round(Number(height) || TRAY_DEFAULT_HEIGHT)));
  trayHeight = nextHeight;
  if (!trayWindow || trayWindow.isDestroyed()) return;
  const bounds = getTrayPosition(nextHeight);
  trayWindow.setBounds(bounds, false);
}

function updateTrayTooltip(steam) {
  if (!tray || tray.isDestroyed()) return;
  if (steam?.current?.login) {
    tray.setToolTip(`Steam Switcher — ${steam.running ? 'активен' : 'последний вход'}: ${steam.current.login}`);
  } else {
    tray.setToolTip('Steam Switcher');
  }
}

/* -------------------------------------------------------------------------- */
/*  Уведомления и синхронизация                                               */
/* -------------------------------------------------------------------------- */

function notify(title, body) {
  try {
    if (!Notification.isSupported()) return false;
    const notification = new Notification({ title, body, icon: iconPath('icon.png'), silent: false });
    notification.on('click', () => showMain());
    notification.show();
    return true;
  } catch {
    return false;
  }
}

function trayData() {
  return {
    ...buildTrayData({ store, getSteamStatus }),
    themeResolved: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
  };
}

function broadcastData(options = {}) {
  if (!store) return;
  try {
    const payload = {
      ...buildDataPayload({ store, getSteamStatus }),
      themeResolved: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    };
    if (!options.skipMain) sendToWindow(mainWindow, 'data:changed', payload);
    // Скрытое окно трея не тратит ресурсы на перерисовку: при показе оно само запрашивает свежие данные.
    if (!options.skipTray && trayWindow && !trayWindow.isDestroyed() && trayWindow.isVisible()) {
      sendToWindow(trayWindow, 'data:changed', payload);
    }
    updateTrayTooltip(payload.steam);
  } catch (err) {
    console.error('broadcastData failed:', err);
  }
}

/** Склеивает серию фоновых обновлений (профили/VAC Live) в один broadcast. */
function scheduleBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    broadcastData();
  }, 70);
}

/** Пачки обновлений профилей/VAC Live сохраняются в vault одним файлом, а не на каждый аккаунт. */
function scheduleVaultPersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try { store?.persist?.(); } catch (err) { console.error('vault persist failed:', err?.message || err); }
  }, 600);
}

function flushVaultPersist() {
  if (!persistTimer) return;
  clearTimeout(persistTimer);
  persistTimer = null;
  try { store?.persist?.(); } catch (err) { console.error('vault persist failed:', err?.message || err); }
}

/* -------------------------------------------------------------------------- */
/*  Запуск                                                                    */
/* -------------------------------------------------------------------------- */

async function bootstrapApp() {
  Menu.setApplicationMenu(null);
  nicksThumbsDir = path.join(app.getPath('userData'), 'nicks', 'thumbs');
  registerAppProtocol();

  const userData = app.getPath('userData');
  const dataDir = path.join(userData, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const vaultFile = path.join(dataDir, 'vault.bin');
  const backupRoot = path.join(userData, 'backups');
  avatarsDir = path.join(userData, 'avatars');
  fs.mkdirSync(avatarsDir, { recursive: true });
  const fallbackSeed = `${require('node:os').userInfo().username}|${require('node:os').hostname()}|SteamSwitcherVault`;
  const codec = selectCodec(safeStorage, fallbackSeed);

  store = createStore({ file: vaultFile, backupRoot, codec, safeStorage, fallbackSeed });
  try {
    store.load();
  } catch (err) {
    dialog.showErrorBox(
      'Steam Switcher — ошибка хранилища',
      `${err.message || 'Не удалось открыть хранилище'}\n\nФайл: ${vaultFile}\n\nЕсли вы перенесли данные с другого компьютера или учётной записи Windows, восстановите доступ под исходным пользователем либо удалите файл хранилища (данные будут потеряны).`,
    );
    app.quit();
    return;
  }

  applyTheme(store.settings.theme);

  // Фоновая загрузка аватаров, VAC Ban / VAC Live и ников из публичных профилей Steam.
  const profilesDisabled = process.env.STEAM_SWITCHER_DISABLE_PROFILES === '1';
  profileService = createProfileService({
    getAccount: (id) => store.getAccount(id),
    getAccounts: () => store.accounts,
    updateAccount: (id, patch) => {
      try {
        const updated = store.updateAccount(id, patch, { deferPersist: true });
        scheduleVaultPersist();
        return updated;
      } catch {
        return null;
      }
    },
    avatarsDir,
    isEnabled: () => !profilesDisabled && store.settings.loadSteamAvatars !== false,
    onChanged: () => { scheduleBroadcast(); },
    logger: (err) => console.error('profile service:', err?.message || err),
  });

  // Фоновая проверка VAC Live: вход в Steam по логину/паролю/Steam Guard, CS2 GC и GCPD (730, matchmaking).
  vacLiveService = createVacLiveService({
    getAccount: (id) => store.getAccount(id),
    getAccounts: () => store.accounts,
    updateAccount: (id, patch) => {
      try {
        const updated = store.updateAccount(id, patch, { deferPersist: true });
        scheduleVaultPersist();
        return updated;
      } catch {
        return null;
      }
    },
    isEnabled: () => !profilesDisabled && store.settings.loadSteamAvatars !== false,
    onChanged: () => { scheduleBroadcast(); },
    logger: (err) => console.error('vac live:', err?.message || err),
  });

  // Автообновление через GitHub Releases: собственная проверка, загрузка и установка.
  updater = createUpdater({
    app,
    userDataDir: userData,
    env: process.env,
    arch: process.arch === 'ia32' ? 'ia32' : 'x64',
    quitApp: () => quitApp(),
    notify: (title, body) => notify(title, body),
    openExternal: (url) => shell.openExternal(url),
    onState: (state) => { sendToWindow(mainWindow, 'updates:state', state); },
    logger: (err) => console.error('updater:', err?.message || err),
  });
  updater.configure({
    autoUpdateCheck: store.settings.autoUpdateCheck !== false,
    updateFeed: store.settings.updateFeed || '',
    skippedUpdateVersion: store.settings.skippedUpdateVersion || '',
  });

  // Ник-генератор под аватарку: фоновая индексация выбранной папки с картинками.
  nickStudio = createNickStudio({
    userDataDir: userData,
    nativeImage,
    getProfile: () => store.settings.nickProfile,
    onProgress: (progress) => sendToWindow(mainWindow, 'nicks:index-progress', progress),
    logger: (err) => console.error('nick studio:', err?.message || err),
  });
  if (store.settings.nickFolder) {
    try { nickStudio.setFolder(store.settings.nickFolder); } catch (err) { console.error('nick studio folder:', err?.message || err); }
  }

  const ctx = {
    app,
    ipcMain,
    dialog,
    shell,
    clipboard,
    store,
    getMainWindow: () => mainWindow,
    closeSplash: closeSplashWindow,
    getSteamStatus,
    invalidateSteam,
    broadcastData,
    scheduleBroadcast,
    sendToWindows,
    sendToWindow,
    buildDataPayload: () => ({
      ...buildDataPayload({ store, getSteamStatus }),
      themeResolved: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    }),
    buildTrayData: trayData,
    applyTheme,
    profileService,
    updater,
    nickStudio,
    configureUpdater: (settings) => {
      if (!updater) return;
      const patch = settings && typeof settings === 'object' ? settings : {};
      updater.configure(patch);
      if (Object.prototype.hasOwnProperty.call(patch, 'autoUpdateCheck')) {
        if (patch.autoUpdateCheck) updater.scheduleAutoCheck();
        else updater.stopAutoCheck();
      }
    },
    requestProfiles: (accountIds, options) => {
      if (Array.isArray(accountIds)) {
        profileService?.requestRefresh(accountIds, options);
        vacLiveService?.requestRefresh(accountIds, options);
      } else {
        profileService?.requestAll(options);
        vacLiveService?.requestAll(options);
      }
    },
    showMain,
    hideTray,
    resizeTray,
    notify,
    quitApp,
    minimizeMain,
    toggleMaximizeMain,
    closeMain,
  };

  registerIpc(ctx);
  app.on('before-quit', () => {
    closeSplashWindow();
    flushVaultPersist();
    try { updater?.stopAutoCheck(); } catch { /* ignore */ }
    try { nickStudio?.destroy(); } catch { /* ignore */ }
  });

  createSplashWindow();
  createMainWindow();
  createTray();
  createTrayWindow();

  // Отложенная авто-проверка обновлений (2800 мс по умолчанию, затем каждые 6 часов).
  try { updater.scheduleAutoCheck(); } catch (err) { console.error('updater schedule:', err?.message || err); }

  // После старта подтягиваем профили для уже сохранённых аккаунтов, затем VAC Live по учётным данным.
  setTimeout(() => {
    try { profileService?.requestAll(); } catch { /* ignore */ }
    setTimeout(() => { try { vacLiveService?.requestAll(); } catch { /* ignore */ } }, 4000);
  }, 900);

  if (process.env.STEAM_SWITCHER_E2E === '1') {
    // Тестовый хук для e2e: позволяет показать кастомный трей без клика по области уведомлений.
    global.__steamSwitcherTest = {
      showTray,
      hideTray,
      showMain,
      getSteamStatus,
      getTrayWindow: () => trayWindow,
      getUpdaterState: () => (updater ? updater.state() : null),
      getNickState: () => (nickStudio ? nickStudio.getState() : null),
      flushNickStudio: () => { try { nickStudio?.flushSave(); return true; } catch { return false; } },
      setMockProfile: (login, profile, avatarBase64) => {
        const account = store.accounts.find((item) => item.login === login);
        if (!account) return false;
        const patch = { profile };
        if (avatarBase64) {
          const file = `mock-${String(account.steamId64 || account.id).replace(/[^a-zA-Z0-9_-]/g, '')}.png`;
          fs.mkdirSync(avatarsDir, { recursive: true });
          fs.writeFileSync(path.join(avatarsDir, file), Buffer.from(avatarBase64, 'base64'));
          patch.avatar = { file, hash: 'mock', fetchedAt: new Date().toISOString(), contentType: 'image/png' };
        }
        store.updateAccount(account.id, patch);
        broadcastData();
        return true;
      },
    };
  }

  nativeTheme.on('updated', () => {
    if ((store?.settings.theme || 'light') === 'system') {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(resolvedBackground());
      broadcastData();
    }
  });
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (app.isReady()) showMain();
  });

  app.whenReady().then(bootstrapApp).catch((err) => {
    try {
      dialog.showErrorBox('Steam Switcher — ошибка запуска', String(err?.stack || err));
    } catch {
      // ignore
    }
    app.quit();
  });
}

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  try { tray?.destroy(); } catch { /* ignore */ }
});

app.on('window-all-closed', () => {
  // Приложение живёт в трее; выход только через явный quit.
});

app.on('activate', () => {
  if (app.isReady()) showMain();
});

// Экспорт для отладки/тестов (не используется рендерером).
module.exports = { getSteamStatus, showMain, hideTray };
