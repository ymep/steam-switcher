'use strict';

/* Проверка упакованной сборки: запускает win-unpacked exe как обычное приложение Electron. */

const { _electron: electron } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const root = path.resolve(__dirname, '..');
  const exe = process.argv[2] || path.join(root, 'dist', 'win-unpacked', 'Steam Switcher.exe');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-packaged-'));
  const outDir = path.join(root, 'test-output');
  fs.mkdirSync(outDir, { recursive: true });
  const app = await electron.launch({
    executablePath: exe,
    args: [`--user-data-dir=${userData}`],
    env: {
      ...process.env,
      STEAM_SWITCHER_USER_DATA: userData,
      STEAM_SWITCHER_NO_RUNNING: '1',
      STEAM_SWITCHER_DISABLE_PROFILES: '1',
      STEAM_SWITCHER_E2E: '1',
    },
    timeout: 60000,
  });
  const logs = [];
  try {
    const started = Date.now();
    let page;
    while (Date.now() - started < 30000) {
      page = app.windows().find((w) => w.url().includes('index.html'));
      if (page) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!page) throw new Error('Главное окно не появилось: ' + app.windows().map((w) => w.url()).join(', '));
    page.on('console', (msg) => { if (msg.type() === 'error') logs.push(`[console] ${msg.text()}`); });
    page.on('pageerror', (err) => logs.push(`[pageerror] ${err.message}`));
    await page.waitForSelector('#accounts-card', { timeout: 20000 });
    await page.waitForTimeout(900);
    const info = await page.evaluate(() => ({
      title: document.title,
      theme: document.documentElement.dataset.theme,
      font: getComputedStyle(document.body).fontFamily,
      noBrand: !document.querySelector('.brand-mark') && !document.querySelector('#titlebar .brand-name'),
      h1: document.querySelector('.page-title')?.textContent,
      version: document.querySelector('#app-version')?.textContent,
      enc: document.querySelector('#enc-label')?.textContent,
      cssLoaded: getComputedStyle(document.querySelector('.titlebar')).height,
    }));
    console.log('PACKAGED INFO', JSON.stringify(info));
    const tray = app.windows().find((w) => w.url().includes('tray.html'));
    if (tray) {
      const trayInfo = await tray.evaluate(() => ({ rows: document.querySelectorAll('.tray-row').length, title: document.querySelector('.tray-brand-title')?.textContent, cssLoaded: getComputedStyle(document.querySelector('.tray-panel')).borderRadius }));
      console.log('PACKAGED TRAY', JSON.stringify(trayInfo));
    }
    await page.screenshot({ path: path.join(outDir, 'packaged.png'), timeout: 20000 });
    console.log('PACKAGED LOGS', logs.length ? logs.join('\n') : 'none');
    if (logs.length) throw new Error('Ошибки в упакованной сборке');
    console.log('PACKAGED OK');
  } finally {
    // Закрываем приложение штатно (close-to-tray иначе оставит процесс висеть в трее).
    try {
      const p = app.windows().find((w) => w.url().includes('index.html'));
      if (p) await p.evaluate(() => window.switcher?.app?.quit?.());
    } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, 600));
    try { await app.close(); } catch { /* ignore */ }
    setTimeout(() => { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ } }, 500);
  }
})().catch((err) => { console.error('PACKAGED FAILED', err); process.exit(1); });
