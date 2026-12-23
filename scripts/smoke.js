'use strict';
const { _electron: electron } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const root = path.resolve(__dirname, '..');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-smoke-'));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [root],
    cwd: root,
    env: { ...process.env, STEAM_SWITCHER_USER_DATA: userData, STEAM_SWITCHER_NO_RUNNING: '1', STEAM_SWITCHER_NO_REGISTRY: '1', STEAM_SWITCHER_DISABLE_PROFILES: '1' },
    timeout: 60000,
  });
  const logs = [];
  try {
    let page;
    for (let i = 0; i < 100; i++) {
      page = app.windows().find((w) => w.url().includes('index.html'));
      if (page) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    page.on('console', (m) => { if (m.type() === 'error') logs.push('[console] ' + m.text()); });
    page.on('pageerror', (e) => logs.push('[pageerror] ' + (e.stack || e.message)));
    await page.waitForSelector('#accounts-card', { timeout: 15000 });
    await page.waitForTimeout(900);
    fs.mkdirSync(path.join(root, 'test-output'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'test-output', 'smoke.png'), timeout: 20000 });
    console.log('TEXT', (await page.locator('#view').innerText()).replace(/\n+/g, ' | ').slice(0, 300));
    const tray = app.windows().find((w) => w.url().includes('tray.html'));
    if (tray) { await app.evaluate(() => global.__steamSwitcherTest?.showTray?.()); await tray.waitForTimeout(600); await tray.screenshot({ path: path.join(root, 'test-output', 'smoke-tray.png'), timeout: 20000 }).catch((e) => logs.push('tray shot: ' + e.message.split('\n')[0])); }
    try { await page.evaluate(() => window.switcher?.app?.quit?.()); } catch { /* ignore */ }
    await page.waitForTimeout(500);
  } finally {
    try { await app.close(); } catch { /* ignore */ }
    console.log('LOGS', logs.length ? '\n' + logs.join('\n') : 'none');
    setTimeout(() => { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ } }, 800);
  }
})().catch((e) => { console.error('SMOKE ERR', e); process.exit(1); });
