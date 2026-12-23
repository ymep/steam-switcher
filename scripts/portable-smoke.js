'use strict';

/**
 * Безопасная проверка portable-сборки:
 * запускает Steam-Switcher-*-portable.exe с изолированными --user-data-dir и --steam-dir,
 * подключается к renderer по CDP и проверяет интерфейс. Реальный профиль Steam не используется.
 */

const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9333;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForJson(url, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch { /* not ready */ }
    await sleep(250);
  }
  throw new Error('CDP-порт не открылся');
}

(async () => {
  const version = require('../package.json').version;
  const distDir = path.join(ROOT, 'dist');
  const portableCandidates = [
    `Steam-Switcher-${version}-portable-x64.exe`,
    `Steam-Switcher-${version}-portable.exe`,
    `Steam-Switcher-${version}-portable-ia32.exe`,
  ];
  const portableName = portableCandidates.find((name) => fs.existsSync(path.join(distDir, name)))
    || (fs.existsSync(distDir) ? fs.readdirSync(distDir).find((name) => /^Steam-Switcher-.*-portable.*\.exe$/i.test(name)) : '');
  const portable = portableName ? path.join(distDir, portableName) : path.join(distDir, `Steam-Switcher-${version}-portable-x64.exe`);
  const fakeSteam = path.join(ROOT, 'test-output', 'e2e-run', 'FakeSteam');
  if (!fs.existsSync(fakeSteam)) throw new Error('Нет тестовой папки FakeSteam — сначала запустите npm run e2e');
  const runDir = path.join(ROOT, 'test-output', 'portable-run');
  fs.rmSync(runDir, { recursive: true, force: true });
  const userData = path.join(runDir, 'userdata');
  fs.mkdirSync(userData, { recursive: true });

  const realAppData = path.join(process.env.APPDATA || '', 'Steam Switcher');
  const existedBefore = fs.existsSync(realAppData);

  const args = [
    `--user-data-dir=${userData}`,
    `--steam-dir=${fakeSteam}`,
    `--remote-debugging-port=${PORT}`,
  ];
  console.log('Запуск portable:', portable);
  const child = spawn(portable, args, {
    detached: false,
    stdio: 'ignore',
    windowsHide: false,
    env: { ...process.env, STEAM_SWITCHER_NO_PROCESS_SCAN: '1', STEAM_SWITCHER_DISABLE_PROFILES: '1', STEAM_SWITCHER_NO_SPLASH: '1' },
  });
  child.on('error', () => {});

  let browser;
  try {
    await waitForJson(`http://127.0.0.1:${PORT}/json/version`, 120000);
    // Убеждаемся, что приложение использует изолированную папку данных, а не реальный AppData.
    const vaultInIsolated = fs.existsSync(path.join(userData, 'data', 'vault.bin'));
    console.log('vault в изолированной папке:', vaultInIsolated);
    if (!vaultInIsolated) throw new Error('Portable-приложение не применило --user-data-dir: проверка остановлена');

    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    const pages = browser.contexts().flatMap((ctx) => ctx.pages());
    const page = pages.find((p) => p.url().includes('index.html'));
    if (!page) throw new Error('Главная страница не найдена: ' + pages.map((p) => p.url()).join(', '));
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.waitForSelector('#accounts-card', { timeout: 20000 });
    try {
      await page.waitForFunction(() => /Steam:\s*\S+/.test(document.querySelector('#title-steam-text')?.textContent || ''), null, { timeout: 15000 });
    } catch (err) {
      console.error('DEBUG url:', page.url());
      console.error('DEBUG title:', await page.title());
      console.error('DEBUG titlebar:', await page.locator('.titlebar').innerText().catch(() => 'n/a'));
      console.error('DEBUG logs:', errors.join(' | '));
      throw err;
    }
    await page.waitForTimeout(800);
    const info = await page.evaluate(() => ({
      title: document.title,
      h1: document.querySelector('.page-title')?.textContent,
      steam: document.querySelector('#title-steam-text')?.textContent,
      font: getComputedStyle(document.body).fontFamily.split(',')[0],
      noBrand: !document.querySelector('.brand-mark') && !document.querySelector('#titlebar .brand-name'),
      version: document.querySelector('#app-version')?.textContent,
      enc: document.querySelector('#enc-label')?.textContent,
      navCount: document.querySelector('#nav-count')?.textContent,
    }));
    console.log('PORTABLE INFO', JSON.stringify(info));
    if (info.h1 !== 'Аккаунты' || !info.noBrand || info.enc !== 'DPAPI' || !/alpha/.test(info.steam || '')) {
      throw new Error('Неожиданное состояние portable-приложения');
    }
    await page.screenshot({ path: path.join(ROOT, 'test-output', 'portable.png'), timeout: 20000 });

    // Штатный выход через preload API.
    await page.evaluate(() => window.switcher.app.quit()).catch(() => {});
    await sleep(1200);
    if (errors.length) throw new Error('Ошибки renderer: ' + errors.join(' | '));
    console.log('PORTABLE OK');
  } finally {
    try { await browser?.close(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    await sleep(500);
    // Убираем процессы, если что-то осталось (только этот тестовый запуск).
    try {
      const out = require('node:child_process').execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Steam Switcher.exe' -and $_.CommandLine -match 'portable-run' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    } catch { /* ignore */ }
    const realAppeared = !existedBefore && fs.existsSync(realAppData);
    if (realAppeared) {
      console.log('ВНИМАНИЕ: реальный AppData создан — удаляем как побочный продукт теста');
      fs.rmSync(realAppData, { recursive: true, force: true });
    }
    await sleep(500);
    fs.rmSync(runDir, { recursive: true, force: true });
  }
})().catch((err) => { console.error('PORTABLE FAILED', err); process.exit(1); });
