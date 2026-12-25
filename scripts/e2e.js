'use strict';

/**
 * E2E-прогон Steam Switcher (новая версия интерфейса).
 * Изолированный userData, поддельная папка Steam, без реального реестра/процессов/сети.
 */

const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const { connectCacheKey } = require('../src/main/steamLogin');
const OUT = path.join(ROOT, 'test-output');
const SHOTS = path.join(OUT, 'shots');
const RUN = path.join(OUT, 'e2e-run');

const SHARED_A = Buffer.from('alpha-shared-secret-0123456789ab').toString('base64');
const SHARED_C = Buffer.from('canada-shared-secret-0123456789').toString('base64');
const ID_C = Buffer.from('canada-identity-secret-01234567').toString('base64');
const SHARED_F = Buffer.from('foxtrot-shared-secret-01234567').toString('base64');
const ID_F = Buffer.from('foxtrot-identity-secret-012345').toString('base64');
const SHARED_E = Buffer.from('epsilon-shared-secret-012345678').toString('base64');
const ID_E = Buffer.from('epsilon-identity-secret-0123456').toString('base64');

const ALPHA_ID = '76561198000000001';
const BETA_ID = '76561198000000002';
const GAMMA_ID = '76561198000000003';
const CANADA_ID = '76561198000000042';
const FOXTROT_ID = '76561198000000006';
const EPSILON_ID = '76561198000000005';
const MOCK_AVATAR_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function makeLoginUsers() {
  return `"users"
{
\t"${ALPHA_ID}"
\t{
\t\t"AccountName"\t\t"alpha"
\t\t"PersonaName"\t\t"AlphaRider"
\t\t"RememberPassword"\t\t"1"
\t\t"WantsOfflineMode"\t\t"0"
\t\t"SkipOfflineModeWarning"\t\t"0"
\t\t"AutoLogin"\t\t"1"
\t\t"timestamp"\t\t"1797700000"
\t}
\t"${BETA_ID}"
\t{
\t\t"AccountName"\t\t"beta"
\t\t"PersonaName"\t\t"BetaTester"
\t\t"RememberPassword"\t\t"1"
\t\t"WantsOfflineMode"\t\t"0"
\t\t"SkipOfflineModeWarning"\t\t"0"
\t\t"AutoLogin"\t\t"0"
\t\t"timestamp"\t\t"1797600000"
\t}
\t"${GAMMA_ID}"
\t{
\t\t"AccountName"\t\t"gamma"
\t\t"PersonaName"\t\t"GammaFox"
\t\t"RememberPassword"\t\t"0"
\t\t"WantsOfflineMode"\t\t"0"
\t\t"SkipOfflineModeWarning"\t\t"0"
\t\t"AutoLogin"\t\t"0"
\t\t"timestamp"\t\t"1797500000"
\t}
}
`;
}

function makeConfigVdf() {
  return `"InstallConfigStore"
{
\t"Software"
\t{
\t\t"Valve"
\t\t{
\t\t\t"Steam"
\t\t\t{
\t\t\t\t"Accounts"
\t\t\t\t{
\t\t\t\t\t"alpha" { "SteamID" "${ALPHA_ID}" }
\t\t\t\t\t"beta" { "SteamID" "${BETA_ID}" }
\t\t\t\t\t"gamma" { "SteamID" "${GAMMA_ID}" }
\t\t\t\t}
\t\t\t}
\t\t}
\t}
}
`;
}

function makeLocalVdf() {
  return `"MachineUserConfigStore"
{
\t"Software" { "Valve" { "Steam" { "ConnectCache" { "aaaa1111" "token-one" "bbbb2222" "token-two" "${connectCacheKey('gamma')}" "token-gamma" } } } }
}
`;
}

function folderAccountsText() {
  const alphaFields = [
    'alpha', 'AlphaPass1', 'alpha@example.com', 'AlphaMailPass', 'AlphaOldMail', 'Fluffy', 'recovery@example.com', 'RecoveryMailPass',
    '1234567890', 'https://market.example/item/1234567890',
    `https://steamcommunity.com/profiles/${ALPHA_ID}`, `https://steamcommunity.com/profiles/${ALPHA_ID}`,
    ALPHA_ID, 'AlphaRider', '', '', SHARED_A, 'alpha.maFile', '',
  ];
  const maFile = {
    shared_secret: SHARED_C,
    revocation_code: 'R55080',
    uri: 'otpauth://totp/Steam:canada_shop?secret=FAKE&issuer=Steam',
    account_name: 'canada_shop',
    token_gid: '1925fa5a2edbc88',
    identity_secret: ID_C,
    status: 1,
    device_id: 'android:11d3a244-2adc-4d46-a5b8-5241da2c0571',
    fully_enrolled: true,
    Session: { SteamID: CANADA_ID },
  };
  const links = `https://steamcommunity.com/profiles/${CANADA_ID} https://lzt.market/244947952/steam-preview?type=profiles`;
  const canadaFields = [
    'canada_shop', 'MaplePass1', '', '', '', '', '', '',
    `https://steamcommunity.com/profiles/${CANADA_ID}`, links, '', 'Canada',
    'canada.shop@outlook.com', 'MapleMail9', SHARED_C, JSON.stringify(maFile), ID_C, '',
  ];
  const foxtrotFields = ['foxtrot', 'FoxtrotPass', 'foxtrot@example.com', 'FoxMailPass', '', '', '', '', '', '', `https://steamcommunity.com/profiles/${FOXTROT_ID}`, '', '', '', '', '', SHARED_F, 'foxtrot.maFile', ''];
  return [
    '# Резервная копия аккаунтов',
    alphaFields.join(':'),
    canadaFields.join(':'),
    'beta;BetaPass1;beta@example.com;BetaMailPass',
    'gamma|GammaPass1|gamma@example.com|GammaMailPass',
    'eliannnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn:EliaPass1:elia@example.com:EliaMailPass',
    'epsilon:epsilonPass1:epsilon@example.com',
    'lonely::',
    foxtrotFields.join(':'),
    'golf|GolfPass|golf@example.com|GolfMailPass',
    '',
  ].join('\n');
}

function makeFixtures() {
  fs.rmSync(RUN, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const userData = path.join(RUN, 'userdata');
  const steamDir = path.join(RUN, 'FakeSteam');
  const steamDataDir = path.join(RUN, 'SteamData backup');

  write(path.join(steamDir, 'config', 'loginusers.vdf'), makeLoginUsers());
  write(path.join(steamDir, 'config', 'config.vdf'), makeConfigVdf());
  write(path.join(steamDir, 'local.vdf'), makeLocalVdf());
  const fakeExeSource = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'hostname.exe');
  if (fs.existsSync(fakeExeSource)) fs.copyFileSync(fakeExeSource, path.join(steamDir, 'steam.exe'));
  else write(path.join(steamDir, 'steam.exe'), 'placeholder');
  write(path.join(steamDir, 'ssfn1111111111'), 'ssfn');
  write(path.join(steamDir, 'ssfn2222222222'), 'ssfn');
  fs.mkdirSync(path.join(steamDir, 'userdata', '58473269'), { recursive: true });
  fs.mkdirSync(path.join(steamDir, 'steamui'), { recursive: true });

  write(path.join(steamDataDir, 'config', 'loginusers.vdf'), makeLoginUsers());
  write(path.join(steamDataDir, 'config', 'config.vdf'), makeConfigVdf());
  write(path.join(steamDataDir, 'accounts.txt'), folderAccountsText());
  write(path.join(steamDataDir, 'maFiles', 'foxtrot.maFile'), JSON.stringify({
    shared_secret: SHARED_F,
    account_name: 'foxtrot',
    identity_secret: ID_F,
    device_id: 'android:foxtrot-device',
    revocation_code: 'R77777',
    fully_enrolled: true,
    Session: { SteamID: FOXTROT_ID },
  }, null, 2));
  write(path.join(steamDataDir, 'maFiles', 'manifest.json'), JSON.stringify({ maFiles: ['foxtrot.maFile'] }));
  write(path.join(steamDataDir, 'ssfn9999999999'), 'ssfn');

  const epsilonMaFile = path.join(RUN, 'epsilon.maFile');
  write(epsilonMaFile, JSON.stringify({
    shared_secret: SHARED_E,
    account_name: 'epsilon',
    identity_secret: ID_E,
    device_id: 'android:epsilon-device',
    revocation_code: 'R88888',
    fully_enrolled: true,
    Session: { SteamID: EPSILON_ID },
  }, null, 2));

  return { userData, steamDir, steamDataDir, epsilonMaFile };
}

function profileMock({ vacBanned, vacLive, vacUntil = '', name }) {
  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    personaName: name,
    avatarUrl: 'https://avatars.fastly.steamstatic.com/mock_full.jpg',
    vacBanned,
    vacLive,
    vacUntil,
    tradeBanState: 'None',
    isLimitedAccount: false,
    privacyState: 'public',
    error: '',
  };
}

/* -------------------------------------------------------------------------- */
/*  Mock-сервер GitHub Releases для проверки автообновления                   */
/* -------------------------------------------------------------------------- */

function startMockUpdateServer() {
  return new Promise((resolve, reject) => {
    const payload = Buffer.alloc(512 * 1024);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + (i >> 8) * 17) & 0xff;
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
    const slowMs = 55;
    const chunk = 16384;
    const stats = { checks: 0, assetRequests: 0, completedAssets: 0, abortedAssets: 0 };

    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const port = server.address().port;
      const base = `http://127.0.0.1:${port}`;
      if (url.pathname === '/latest' || url.pathname === '/latest-bad') {
        stats.checks += 1;
        const bad = url.pathname === '/latest-bad';
        const release = {
          tag_name: 'v9.9.9',
          name: 'Steam Switcher 9.9.9 · mock',
          draft: false,
          prerelease: false,
          body: '## Что нового\n- **Автообновление** через GitHub Releases\n- Генератор ников `nicks` под вайб аватарки\n\n### Исправления\n1. Мелкие правки интерфейса\n\n[Страница релиза](https://example.com/release)',
          html_url: 'https://github.com/ymep/steam-switcher/releases/tag/v9.9.9',
          published_at: '2026-12-20T10:00:00Z',
          assets: [
            {
              name: 'Steam-Switcher-9.9.9-portable-x64.exe',
              size: payload.length,
              digest: `sha256:${bad ? '0'.repeat(64) : sha256}`,
              browser_download_url: `${base}/asset`,
            },
            {
              name: 'Steam-Switcher-9.9.9-setup-x64.exe',
              size: 1024,
              digest: '',
              browser_download_url: `${base}/asset-setup`,
            },
          ],
        };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(release));
        return;
      }
      if (url.pathname === '/asset') {
        stats.assetRequests += 1;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.length), 'Cache-Control': 'no-store' });
        let offset = 0;
        let timer = null;
        let closed = false;
        const stop = () => {
          if (closed) return;
          closed = true;
          if (timer) clearTimeout(timer);
          if (offset < payload.length) stats.abortedAssets += 1;
        };
        const send = () => {
          if (closed) return;
          if (offset >= payload.length) {
            stats.completedAssets += 1;
            res.end();
            return;
          }
          const end = Math.min(payload.length, offset + chunk);
          res.write(payload.subarray(offset, end));
          offset = end;
          timer = setTimeout(send, slowMs);
        };
        req.on('close', stop);
        res.on('close', stop);
        send();
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, base: `http://127.0.0.1:${port}`, payload, sha256, stats });
    });
  });
}

/* -------------------------------------------------------------------------- */
/*  Генерация PNG-аватарок для ник-генератора                                 */
/* -------------------------------------------------------------------------- */

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function clamp255(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function makePng(width, height, paint) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const color = paint(x, y, width, height);
      const off = rowStart + 1 + x * 4;
      raw[off] = clamp255(color[0]);
      raw[off + 1] = clamp255(color[1]);
      raw[off + 2] = clamp255(color[2]);
      raw[off + 3] = clamp255(color[3] ?? 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360 / 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  if (sat === 0) { const v = lig * 255; return [v, v, v]; }
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const channel = (t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [channel(hue + 1 / 3) * 255, channel(hue) * 255, channel(hue - 1 / 3) * 255];
}

function writeAvatarFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const writePng = (name, png) => fs.writeFileSync(path.join(dir, name), png);

  // Тёмная готика: почти чёрный фиолетовый фон, бледное лицо, неоново-розовое кольцо.
  writePng('gothic-princess.png', makePng(96, 96, (x, y, w, h) => {
    const dx = (x - w * 0.5) / (w * 0.5);
    const dy = (y - h * 0.55) / (h * 0.5);
    const d = Math.sqrt(dx * dx + dy * dy);
    const wave = 0.5 + 0.5 * Math.sin((x * 0.9 + y * 0.5) / 7);
    if (d < 0.24) return [226 + wave * 20, 206 + wave * 16, 224 + wave * 18, 255];
    if (d < 0.32) return [244, 58, 168, 255];
    if (d < 0.5) return [42 + wave * 32, 14 + wave * 12, 78 + wave * 52, 255];
    return [16 + wave * 16, 6 + wave * 6, 34 + wave * 28, 255];
  }));

  // Тёплый закат: оранжево-розовый градиент и солнце.
  writePng('warm-sunset.png', makePng(96, 96, (x, y, w, h) => {
    const t = y / h;
    const sun = Math.hypot(x - w * 0.5, y - h * 0.42) < w * 0.2;
    if (sun) return [255, 236, 158, 255];
    const r = 255 - t * 18;
    const g = 150 + (1 - t) * 82;
    const b = 76 + Math.sin(t * Math.PI) * 60;
    return [r, g, b, 255];
  }));

  // Неон-кибер: тёмно-синий фон, бирюзовые и маджентовые полосы.
  writePng('neon-cyber.png', makePng(96, 96, (x, y) => {
    const stripe = Math.floor((x + y * 0.6) / 9) % 3;
    if (stripe === 0) return [14, 232, 255, 255];
    if (stripe === 1) return [255, 38, 214, 255];
    return [10, 14, 46, 255];
  }));

  // Лес/природа: зелёные оттенки, рыжие пятна лисы, светлые блики.
  writePng('forest-fox.png', makePng(96, 96, (x, y, w, h) => {
    const dx = (x - w * 0.5) / w;
    const dy = (y - h * 0.52) / h;
    const d = Math.hypot(dx, dy);
    if (d < 0.22) return [224, 128, 58, 255];
    if (d < 0.3) return [246, 236, 214, 255];
    const wave = 0.5 + 0.5 * Math.sin(x / 6 + y / 8);
    return [34 + wave * 46, 118 + wave * 72, 46 + wave * 34, 255];
  }));

  // Уникальное имя для проверки поиска.
  writePng('zzz-special.png', makePng(64, 64, (x, y, w, h) => {
    const wave = 0.5 + 0.5 * Math.sin((x + y) / 5);
    return [22 + wave * 30, 168 + wave * 48, 190 + wave * 46, 255];
  }));

  // 25 разноцветных аватарок, чтобы проверить пагинацию (24 на странице).
  for (let i = 0; i < 25; i += 1) {
    const hue = (i * 47 + 13) % 360;
    const sat = 0.42 + (i % 5) * 0.12;
    const lig = 0.3 + (i % 4) * 0.11;
    const png = makePng(48, 48, (x, y, w, h) => {
      const ring = Math.hypot(x - w / 2, y - h / 2) / (w / 2);
      const band = Math.sin(ring * Math.PI * 3 + i);
      const [r, g, b] = hslToRgb(hue + band * 26 + (y / h) * 20, sat, Math.min(0.92, Math.max(0.08, lig + band * 0.09)));
      return [r, g, b, 255];
    });
    writePng(`misc-${String(i + 6).padStart(2, '0')}.png`, png);
  }
}

async function main() {
  const fixtures = makeFixtures();
  const logs = [];
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [ROOT],
    cwd: ROOT,
    env: {
      ...process.env,
      STEAM_SWITCHER_USER_DATA: fixtures.userData,
      STEAM_SWITCHER_STEAM_DIR: fixtures.steamDir,
      STEAM_SWITCHER_NO_RUNNING: '1',
      STEAM_SWITCHER_NO_REGISTRY: '1',
      STEAM_SWITCHER_NO_PROCESS_SCAN: '1',
      STEAM_SWITCHER_DISABLE_PROFILES: '1',
      STEAM_SWITCHER_E2E: '1',
      STEAM_SWITCHER_LOCAL_VDF: path.join(fixtures.steamDir, 'local.vdf'),
      STEAM_SWITCHER_NO_TOKEN_FETCH: '1',
      STEAM_SWITCHER_UPDATE_FEED: 'off',
    },
    timeout: 60000,
  });

  let mainPage;
  const attachLogs = (page, label) => {
    page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') logs.push(`[${label}:${msg.type()}] ${msg.text()}`); });
    page.on('pageerror', (err) => logs.push(`[${label}:pageerror] ${err.stack || err.message}`));
    page.on('crash', () => logs.push(`[${label}:crash]`));
  };
  const pageWithUrl = async (part, timeout = 30000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const found = app.windows().find((w) => w.url().includes(part));
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`Окно ${part} не появилось`);
  };
  const shot = async (page, name) => {
    await page.waitForTimeout(180);
    await page.screenshot({ path: path.join(SHOTS, name), timeout: 25000 });
    console.log('  shot', name);
  };
  const waitNoToasts = async (page, timeout = 12000) => {
    await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0, null, { timeout });
  };
  const switchModalTitle = (page) => page.locator('#switch-title').innerText();
  let mockUpdateServer = null;

  try {
    await app.firstWindow({ timeout: 30000 });
    mainPage = await pageWithUrl('index.html');
    attachLogs(mainPage, 'main');
    await mainPage.waitForLoadState('domcontentloaded');
    await mainPage.waitForSelector('#accounts-card', { timeout: 20000 });
    await mainPage.waitForTimeout(600);

    console.log('1. Пустой экран и оболочка');
    const shellText = await mainPage.locator('body').innerText();
    for (const forbidden of ['CONSOLE', 'Личный кабинет', 'Открыть Steam', 'Сессия Steam', 'Всего аккаунтов', 'Cloudflare']) {
      assert.equal(shellText.includes(forbidden), false, `не должно быть «${forbidden}»`);
    }
    assert.equal(await mainPage.locator('.nav-item[data-route="guard"]').count(), 0, 'вкладка Steam Guard удалена');
    assert.equal(await mainPage.locator('.sidebar [data-action="launch-steam"]').count(), 0);
    assert.equal(await mainPage.locator('.sidebar-card-close').count(), 1);
    assert.equal(await mainPage.locator('.empty-state svg.empty-illustration').count(), 0, 'иллюстрация пустого состояния убрана');
    assert.equal(await mainPage.locator('.empty-state .empty-actions .btn').count(), 2);
    // Брендинг в заголовке и подписи секций убраны/изменены.
    assert.equal(await mainPage.locator('#titlebar .brand-mark').count(), 0, 'иконка в заголовке убрана');
    assert.equal(await mainPage.locator('#titlebar .brand-name').count(), 0, 'текст Steam Switcher в заголовке убран');
    assert.equal((await mainPage.locator('.sidebar-foot').innerText()).includes('Steam Switcher'), false, 'подпись Steam Switcher в сайдбаре убрана');
    const navLabelStyle = await mainPage.locator('.nav-label').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { transform: cs.textTransform, size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) };
    });
    assert.equal(navLabelStyle.transform, 'none', 'заголовки разделов без CAPS');
    assert.ok(navLabelStyle.size >= 11.5, 'шрифт заголовков разделов увеличен');
    assert.equal(await mainPage.locator('#filter-row').count(), 0, 'отдельной строки фильтров нет');
    const chipTexts = await mainPage.locator('#filter-chips-host .seg-btn').allInnerTexts();
    assert.deepEqual(chipTexts.map((s) => s.replace(/\s+/g, ' ').trim()), ['Все 0', 'Избранные 0', 'С Steam Guard 0', 'Steam 0', '']);
    assert.equal(await mainPage.locator('#filter-chips-host .seg-add').count(), 1, 'кнопка «+» для фильтров');
    assert.equal(await mainPage.locator('[data-filter-remove]').count(), 0, 'крестиков у фильтров нет');
    // Шрифт и размер поиска: Inter, увеличенный кегль.
    const searchTypography = await mainPage.evaluate(() => {
      const cmd = getComputedStyle(document.querySelector('#command-trigger'));
      const field = getComputedStyle(document.querySelector('#account-search'));
      return {
        cmdFamily: cmd.fontFamily, cmdSize: parseFloat(cmd.fontSize),
        fieldFamily: field.fontFamily, fieldSize: parseFloat(field.fontSize),
      };
    });
    assert.match(searchTypography.cmdFamily, /Inter/, 'шрифт верхнего поиска — Inter');
    assert.ok(searchTypography.cmdSize >= 13.2, `кегль верхнего поиска увеличен: ${searchTypography.cmdSize}`);
    assert.match(searchTypography.fieldFamily, /Inter/, 'шрифт поиска аккаунтов — Inter');
    assert.ok(searchTypography.fieldSize >= 12.8, `кегль поиска аккаунтов увеличен: ${searchTypography.fieldSize}`);
    // Win/Meta не открывает поиск приложения.
    await mainPage.keyboard.press('Meta');
    await mainPage.keyboard.press('Meta+k');
    await mainPage.waitForTimeout(120);
    assert.equal(await mainPage.locator('.palette').count(), 0, 'Win/Meta не открывает палитру поиска');
    await shot(mainPage, '01-accounts-empty-light.png');

    console.log('2. Импорт: одна панель с вкладками «Из Steam» и «Файлы»');
    await mainPage.click('.nav-item[data-route="import"]');
    await mainPage.waitForSelector('#import-panel', { timeout: 6000 });
    await mainPage.waitForFunction(() => document.querySelectorAll('#import-panel .import-tab').length === 2, null, { timeout: 6000 });
    await mainPage.waitForFunction(() => /3\s+аккаунта/.test(document.querySelector('#import-steam-section .import-count')?.textContent || ''), null, { timeout: 10000 });
    const importText = await mainPage.locator('#import-panel').innerText();
    assert.equal(importText.includes('Вставить строки'), false);
    assert.equal(importText.includes('Формат аккаунта'), false);
    assert.equal(await mainPage.locator('#import-textarea').count(), 0);
    assert.deepEqual((await mainPage.locator('#import-panel .import-tab').allInnerTexts()).map((s) => s.trim()), ['Из Steam', 'Файлы']);
    // Вкладки импорта квадратные, в стиле остального интерфейса (без скруглённой «браузерной» подложки).
    const importTabStyle = await mainPage.locator('#import-panel .import-tab.active').evaluate((el) => {
      const cs = getComputedStyle(el);
      const after = getComputedStyle(el, '::after');
      return { radius: cs.borderTopLeftRadius, shadow: cs.boxShadow, bg: cs.backgroundColor, afterBg: after.backgroundColor, afterH: after.height };
    });
    assert.equal(importTabStyle.radius, '0px', 'вкладки импорта квадратные');
    assert.equal(importTabStyle.shadow, 'none', 'без скруглённой подложки-таба');
    assert.equal(importTabStyle.bg, 'rgba(0, 0, 0, 0)', 'фон активной вкладки прозрачный');
    assert.equal(importTabStyle.afterH, '2px', 'активная вкладка подчёркнута акцентом');
    assert.notEqual(importTabStyle.afterBg, 'rgba(0, 0, 0, 0)', 'линия подчёркивания видна');
    assert.equal(await mainPage.locator('#import-steam-section .preview-row').count(), 0, 'список аккаунтов в Steam-вкладке не выводится');
    assert.equal(await mainPage.locator('#import-files-section').count(), 0, 'вкладка «Файлы» скрыта');
    await shot(mainPage, '02-import-light.png');

    // Импорт из Steam.
    await mainPage.click('[data-import-action="steam-import"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 3, null, { timeout: 15000 });
    assert.match(await mainPage.locator('#title-steam-text').innerText(), /Steam:\s*alpha/);
    await waitNoToasts(mainPage);

    // Импорт из папки SteamData.
    await mainPage.click('.nav-item[data-route="import"]');
    await mainPage.waitForSelector('#import-panel', { timeout: 6000 });
    await mainPage.waitForFunction(() => /3\s+аккаунта/.test(document.querySelector('#import-steam-section .import-count')?.textContent || ''), null, { timeout: 10000 });
    await mainPage.click('[data-import-tab="files"]');
    await mainPage.waitForSelector('#import-files-section', { timeout: 4000 });
    assert.equal(await mainPage.locator('#import-steam-section').count(), 0, 'вкладка «Из Steam» скрыта');
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, fixtures.steamDataDir);
    await mainPage.click('[data-import-action="pick-folder-steamdata"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#file-preview-host .preview-row').length === 9, null, { timeout: 10000 });
    const filePreviewText = await mainPage.locator('#file-preview-host').innerText();
    assert.match(filePreviewText, /Найдено: 9/);
    assert.match(filePreviewText, /maFile:\s*1/);
    assert.match(filePreviewText, /ssfn:\s*1/);
    assert.match(filePreviewText, /canada_shop/);
    assert.match(filePreviewText, /foxtrot/);
    assert.equal(await mainPage.locator('#file-preview-host .error-item').count(), 0);
    await shot(mainPage, '03-import-folder-preview.png');
    await mainPage.click('[data-import-action="commit-file-preview"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 9, null, { timeout: 15000 });
    assert.equal(await mainPage.locator('#nav-count').innerText(), '9');
    await waitNoToasts(mainPage);

    console.log('3. Аватарки и статусы VAC из профиля Steam (мок)');
    await app.evaluate((_electron, payload) => {
      global.__steamSwitcherTest.setMockProfile('alpha', payload.clean, payload.avatar);
      global.__steamSwitcherTest.setMockProfile('canada_shop', payload.banned, payload.avatar);
      global.__steamSwitcherTest.setMockProfile('beta', payload.cleanNoAvatar, null);
      global.__steamSwitcherTest.setMockProfile('foxtrot', payload.liveUntil, payload.avatar);
      global.__steamSwitcherTest.setMockProfile('epsilon', payload.liveChecked, null);
    }, {
      clean: profileMock({ vacBanned: false, vacLive: false, name: 'AlphaRider' }),
      cleanNoAvatar: profileMock({ vacBanned: false, vacLive: false, name: 'BetaTester' }),
      banned: profileMock({ vacBanned: true, vacLive: null, name: 'canada_shop' }),
      liveUntil: profileMock({ vacBanned: true, vacLive: true, vacUntil: '2027-06-30T12:00:00.000Z', name: 'foxtrot' }),
      liveChecked: profileMock({ vacBanned: false, vacLive: true, name: 'epsilon' }),
      avatar: MOCK_AVATAR_PNG,
    });
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region .avatar-img').length >= 2, null, { timeout: 8000 });
    await mainPage.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('#accounts-region .avatar-img')];
      return imgs.length >= 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    }, null, { timeout: 8000 });
    const alphaRow = mainPage.locator('tr.account-row', { hasText: 'AlphaRider' }).first();
    const betaRow = mainPage.locator('tr.account-row', { hasText: 'BetaTester' }).first();
    const canadaRow = mainPage.locator('tr.account-row', { hasText: 'canada_shop' }).first();
    const foxtrotRow = mainPage.locator('tr.account-row', { hasText: 'foxtrot' }).first();
    const epsilonRow = mainPage.locator('tr.account-row', { hasText: 'epsilon' }).first();
    assert.equal(await alphaRow.locator('.col-vac .badge').count(), 0, 'alpha: чистый профиль — плашек VAC нет');
    assert.equal(await betaRow.locator('.col-vac .badge').count(), 0, 'beta: чистый профиль — плашек VAC нет');
    assert.equal(await canadaRow.locator('.col-vac .badge-danger').count(), 1, 'canada_shop: VAC Ban красный в режиме по умолчанию');
    assert.equal((await canadaRow.locator('.col-vac .badge-danger').innerText()).replace(/\s+/g, ' ').trim(), 'VAC Ban', 'canada_shop: VAC Ban без VAC Live');
    assert.equal(await canadaRow.locator('.col-vac .badge-muted').count(), 0, 'canada_shop: серых плашек нет');
    assert.equal(await foxtrotRow.locator('.col-vac .badge-danger').count(), 1, 'foxtrot: VAC Live красный');
    assert.equal((await foxtrotRow.locator('.col-vac .badge-danger').innerText()).replace(/\s+/g, ' ').trim(), 'VAC Live до 30.06.2027', 'foxtrot: VAC Live с окончанием бана');
    assert.match(await foxtrotRow.locator('.col-vac .badge-danger').getAttribute('title'), /окончание бана .* · проверено /);
    assert.equal(await foxtrotRow.locator('.col-vac .badge-success-soft').count(), 0, 'foxtrot: зелёных плашек нет');
    assert.equal(await epsilonRow.locator('.col-vac .badge-danger').count(), 1, 'epsilon: VAC Live красный');
    assert.match((await epsilonRow.locator('.col-vac .badge-danger').innerText()).replace(/\s+/g, ' ').trim(), /^VAC Live \d{2}\.\d{2}\.\d{4}$/, 'epsilon: дата проверки, если окончание неизвестно');
    assert.equal(await mainPage.locator('#accounts-region .badge-success-soft').count(), 0, 'зелёных VAC Live плашек в таблице нет');
    // Типографика плашки VAC Live: тот же шрифт, что у остальных меток, дата — в одну строку.
    const vacBadgeStyle = await foxtrotRow.locator('.col-vac .badge-vac').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      const date = el.querySelector('.badge-date');
      const label = el.querySelector('.badge-label');
      return {
        display: cs.display,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        whiteSpace: cs.whiteSpace,
        dateFontSize: date ? getComputedStyle(date).fontSize : '',
        labelWeight: label ? getComputedStyle(label).fontWeight : '',
        height: Math.round(el.getBoundingClientRect().height),
      };
    });
    assert.ok(['inline-flex', 'flex'].includes(vacBadgeStyle.display), 'плашка VAC Live — flex-метка');
    assert.equal(vacBadgeStyle.fontSize, '11px', 'шрифт VAC Live ровный, 11px');
    assert.equal(vacBadgeStyle.fontWeight, '600');
    assert.equal(vacBadgeStyle.dateFontSize, '11px', 'дата VAC Live тем же шрифтом');
    assert.equal(vacBadgeStyle.whiteSpace, 'nowrap', 'плашка VAC Live не переносится');
    assert.ok(vacBadgeStyle.height >= 21 && vacBadgeStyle.height <= 24, `высота плашки VAC Live: ${vacBadgeStyle.height}`);
    assert.equal(await mainPage.locator('#accounts-region').innerText().then((text) => text.includes('@alpha') || text.includes('@canada_shop')), false, 'без @ в логинах');
    assert.equal(await mainPage.locator('#accounts-region [data-action="row-menu"]').count(), 0, 'три точки убраны');
    assert.equal(await mainPage.locator('.account-row .acc-login', { hasText: 'alpha' }).count() > 0, true);
    // Длинный логин не растягивает колонку «Аккаунт»: текст обрезается многоточием.
    const longLoginLayout = await mainPage.evaluate(() => {
      const login = [...document.querySelectorAll('.account-row .acc-login')].find((el) => el.textContent.startsWith('eliannn'));
      if (!login) return null;
      const col = login.closest('td');
      return { clientWidth: login.clientWidth, scrollWidth: login.scrollWidth, colWidth: col.getBoundingClientRect().width };
    });
    assert.ok(longLoginLayout, 'аккаунт с длинным логином найден');
    assert.ok(longLoginLayout.scrollWidth > longLoginLayout.clientWidth, 'длинный логин обрезается многоточием');
    assert.ok(longLoginLayout.colWidth <= 240, `колонка аккаунта компактная: ${longLoginLayout.colWidth}`);
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region .badge-success-soft').length === 0, null, { timeout: 3000 });
    assert.equal(await alphaRow.locator('.col-security .security-tag.guard').count(), 1, 'Guard — компактная метка');
    assert.equal(await alphaRow.locator('.col-security .badge').count(), 0, 'в ячейке безопасности нет тяжёлых плашек');
    assert.equal(await canadaRow.locator('.col-security .security-tag').count(), 2, 'Guard и SDA компактными метками');
    const secLayout = await canadaRow.locator('.col-security .security-tags').evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      top0: el.children[0].getBoundingClientRect().top,
      top1: el.children[1].getBoundingClientRect().top,
    }));
    assert.ok(secLayout.height <= 22, `метки безопасности в одну строку: ${secLayout.height}`);
    assert.ok(Math.abs(secLayout.top0 - secLayout.top1) <= 2, 'Guard и SDA на одной линии');
    await shot(mainPage, '04-accounts-light.png');

    console.log('4. Кастомизация интерфейса: вкладки, строки, колонки, цвета, иконки');
    // Без ручных ширин таблица помещается в карточку: кнопка входа видна, горизонтальной полосы нет.
    const tableFit = await mainPage.evaluate(() => {
      const wrap = document.querySelector('.table-wrap');
      const actions = document.querySelector('.accounts-table thead th[data-col="actions"]');
      const card = document.querySelector('#accounts-card');
      return {
        scrollX: wrap.classList.contains('is-scroll-x'),
        scrollWidth: wrap.scrollWidth,
        clientWidth: wrap.clientWidth,
        actionsRight: actions.getBoundingClientRect().right,
        cardRight: card.getBoundingClientRect().right,
      };
    });
    assert.equal(tableFit.scrollX, false, 'без ручных ширин горизонтальной прокрутки нет');
    assert.ok(tableFit.scrollWidth <= tableFit.clientWidth + 1, 'таблица помещается в карточку');
    assert.ok(tableFit.actionsRight <= tableFit.cardRight + 1, 'столбец «Действия» с кнопкой входа виден в окне');
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    assert.deepEqual((await mainPage.locator('.customize-tab').allInnerTexts()).map((s) => s.trim()), ['Общие', 'VAC', 'Безопасность', 'Страна', 'Действия', 'Колонки']);
    assert.equal(await mainPage.locator('.customize-tab.active').innerText(), 'Общие');
    assert.equal(await mainPage.locator('[data-display-toggle="showAvatars"]').count(), 1);
    assert.equal(await mainPage.locator('[data-display-toggle="showLogin"]').count(), 1);
    assert.equal(await mainPage.locator('[data-display-toggle="compactRows"]').count(), 1);
    // Заголовки и панель закреплены по умолчанию.
    const stickyStates = await mainPage.evaluate(() => ({
      toolbar: getComputedStyle(document.querySelector('.accounts-toolbar')).position,
      header: getComputedStyle(document.querySelector('.accounts-table thead th')).position,
      cardSticky: document.querySelector('#accounts-card').classList.contains('sticky-toolbar') && document.querySelector('#accounts-card').classList.contains('sticky-header'),
    }));
    assert.equal(stickyStates.cardSticky, true, 'панель и шапка закреплены');
    assert.equal(stickyStates.toolbar, 'sticky', 'панель аккаунтов sticky');
    assert.equal(stickyStates.header, 'sticky', 'шапка таблицы sticky');
    // Предпросмотр есть на каждой вкладке окна кастомизации.
    const previews = {};
    for (const tab of ['general', 'vac', 'security', 'country', 'actions', 'columns']) {
      await mainPage.click(`[data-customize-tab="${tab}"]`);
      await mainPage.waitForSelector('[data-customize-preview]', { timeout: 3000 });
      previews[tab] = (await mainPage.locator('[data-customize-preview]').innerText()).replace(/\s+/g, ' ').trim();
      assert.ok(previews[tab].length > 12, `предпросмотр заполнен на вкладке ${tab}`);
    }
    assert.notEqual(previews.general, previews.vac, 'предпросмотр меняется при смене вкладки');
    assert.notEqual(previews.actions, previews.country, 'предпросмотр вкладки «Действия» отличается от «Страны»');
    assert.match(previews.columns, /Аккаунт/i, 'на вкладке «Колонки» предпросмотр показывает порядок столбцов');
    assert.equal(await mainPage.locator('.customize-foot').evaluate((el) => parseFloat(getComputedStyle(el).paddingTop)), 14, 'у футера окна есть отступы');
    await mainPage.click('[data-customize-tab="general"]');
    await shot(mainPage, '05-columns-modal.png');
    // Вкладка «Колонки»: скрыть/показать столбцы.
    await mainPage.click('[data-customize-tab="columns"]');
    await mainPage.waitForSelector('[data-column-toggle="email"]', { timeout: 3000 });
    assert.equal(await mainPage.locator('[data-column-toggle]').count(), 6, 'тумблеры всех колонок');
    await mainPage.click('[data-column-toggle="email"]');
    await mainPage.waitForFunction(() => ![...document.querySelectorAll('.accounts-table thead th')].some((th) => th.textContent.trim() === 'Email'), null, { timeout: 5000 });
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.waitForFunction(() => [...document.querySelectorAll('.accounts-table thead th')].some((th) => th.textContent.trim() === 'Страна'), null, { timeout: 5000 });
    assert.equal((await canadaRow.locator('.col-country .country-code').innerText()).trim(), 'CA', 'страна показывается буквенным кодом');
    assert.equal(await canadaRow.locator('.col-country .flag-img').count(), 1, 'флаг страны в ячейке');
    assert.equal(await canadaRow.locator('.col-country .flag-img').getAttribute('src'), 'assets/flags/ca.svg');
    assert.match(await canadaRow.locator('.col-country .country-cell').getAttribute('title'), /Канада · CA/);
    // Даже со страной таблица помещается в окно, «Действия» видны без горизонтальной прокрутки.
    const fitWithCountry = await mainPage.evaluate(() => {
      const wrap = document.querySelector('.table-wrap');
      const actions = document.querySelector('.accounts-table thead th[data-col="actions"]');
      const card = document.querySelector('#accounts-card');
      return { scrollX: wrap.classList.contains('is-scroll-x'), actionsRight: actions.getBoundingClientRect().right, cardRight: card.getBoundingClientRect().right };
    });
    assert.equal(fitWithCountry.scrollX, false, 'со страной нет лишней горизонтальной полосы');
    assert.ok(fitWithCountry.actionsRight <= fitWithCountry.cardRight + 1, 'кнопка входа видна и со страной');
    // Вкладка «Общие»: показ логина под ником переключается прямо из модалки.
    await mainPage.click('[data-customize-tab="general"]');
    await mainPage.waitForSelector('[data-display-toggle="showLogin"]', { timeout: 3000 });
    await mainPage.click('[data-display-toggle="showLogin"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region .account-row .acc-login').length === 0, null, { timeout: 5000 });
    assert.equal(await mainPage.locator('[data-display-toggle="showLogin"]').getAttribute('aria-checked'), 'false');
    await mainPage.click('[data-display-toggle="showLogin"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region .account-row .acc-login').length === 9, null, { timeout: 5000 });
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    // При прокрутке панель аккаунтов и шапка таблицы остаются на виду.
    const stickyScroll = await mainPage.evaluate(async () => {
      const main = document.getElementById('main');
      const prev = main.style.cssText;
      main.style.height = '430px';
      main.style.maxHeight = '430px';
      main.style.flex = 'none';
      main.style.scrollBehavior = 'auto';
      main.scrollTop = 320;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const mainRect = main.getBoundingClientRect();
      const toolbarRect = document.querySelector('.accounts-toolbar').getBoundingClientRect();
      const thRect = document.querySelector('.accounts-table thead th').getBoundingClientRect();
      const result = {
        scrollTop: main.scrollTop,
        mainTop: mainRect.top,
        toolbarTop: toolbarRect.top,
        toolbarBottom: toolbarRect.bottom,
        thTop: thRect.top,
      };
      main.style.cssText = prev;
      main.scrollTop = 0;
      return result;
    });
    assert.ok(stickyScroll.scrollTop > 100, 'список прокручен вниз');
    assert.ok(Math.abs(stickyScroll.toolbarTop - stickyScroll.mainTop) <= 2, 'панель аккаунтов остаётся сверху при прокрутке');
    assert.ok(stickyScroll.thTop >= stickyScroll.toolbarBottom - 2 && stickyScroll.thTop <= stickyScroll.toolbarBottom + 3, 'шапка таблицы прилипает под панелью');
    // Возвращаем столбцы по умолчанию.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="columns"]');
    await mainPage.waitForSelector('[data-column-toggle="email"]', { timeout: 3000 });
    await mainPage.click('[data-column-toggle="email"]');
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForFunction(() => [...document.querySelectorAll('.accounts-table thead th')].some((th) => th.textContent.trim() === 'Email') && ![...document.querySelectorAll('.accounts-table thead th')].some((th) => th.textContent.trim() === 'Страна'), null, { timeout: 6000 });

    // Разделители столбцов: скрыты без наведения, появляются при наведении, тянутся мышью, двойной клик — автоширина.
    const accountResizer = mainPage.locator('.accounts-table thead th[data-col="account"] .col-resizer');
    assert.equal(await accountResizer.count(), 1, 'разделитель у столбца «Аккаунт»');
    assert.equal(await mainPage.locator('.accounts-table thead th[data-col="actions"] .col-resizer').count(), 1, 'разделитель у столбца «Действия» есть');
    assert.equal(await accountResizer.evaluate((el) => getComputedStyle(el, '::after').opacity), '0', 'разделитель скрыт без наведения');
    await mainPage.locator('.accounts-table thead th[data-col="account"]').hover();
    await mainPage.waitForFunction(() => {
      const el = document.querySelector('.accounts-table thead th[data-col="account"] .col-resizer');
      return el && getComputedStyle(el, '::after').opacity === '1';
    }, null, { timeout: 3000 });
    const widthOf = (col) => mainPage.evaluate((c) => Math.round(document.querySelector(`.accounts-table thead th[data-col="${c}"]`).getBoundingClientRect().width), col);
    const dragHandle = async (col, delta) => {
      await mainPage.locator(`.accounts-table thead th[data-col="${col}"]`).hover();
      const box = await mainPage.locator(`.accounts-table thead th[data-col="${col}"] .col-resizer`).boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await mainPage.mouse.move(x, y);
      await mainPage.mouse.down();
      await mainPage.mouse.move(x + delta, y, { steps: 5 });
      await mainPage.mouse.up();
      await mainPage.waitForTimeout(400);
    };
    const accBefore = await widthOf('account');
    const steamBefore = await widthOf('steamId');
    const actionsBefore = await widthOf('actions');
    await dragHandle('account', 48);
    const accAfter = await widthOf('account');
    const steamAfter = await widthOf('steamId');
    assert.ok(accAfter >= accBefore + 40, `столбец «Аккаунт» расширен перетаскиванием: ${accBefore} → ${accAfter}`);
    assert.ok(steamAfter <= steamBefore - 40, `соседний столбец сужен: ${steamBefore} → ${steamAfter}`);
    assert.ok(Math.abs((accAfter + steamAfter) - (accBefore + steamBefore)) <= 2, 'сумма ширин пары сохраняется');
    // Столбец «Действия» тоже тянется: таблица расширяется и получает горизонтальную прокрутку.
    await dragHandle('actions', 44);
    const actionsAfter = await widthOf('actions');
    assert.ok(actionsAfter >= actionsBefore + 36, `столбец «Действия» расширен перетаскиванием: ${actionsBefore} → ${actionsAfter}`);
    const wrapAfterActions = await mainPage.evaluate(() => {
      const wrap = document.querySelector('.table-wrap');
      return { scrollWidth: wrap.scrollWidth, clientWidth: wrap.clientWidth };
    });
    assert.ok(wrapAfterActions.scrollWidth > wrapAfterActions.clientWidth + 20, 'таблица расширилась и прокручивается по горизонтали');
    // В модалке кастомизации кнопка сброса ширин становится активной.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    assert.equal(await mainPage.locator('[data-modal-action="reset-column-widths"]').isDisabled(), false, 'кнопка сброса ширин активна');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    // Двойной клик по разделителю возвращает автоматическую ширину всем столбцам.
    await mainPage.locator('.accounts-table thead th[data-col="account"]').hover();
    const resetBox = await mainPage.locator('.accounts-table thead th[data-col="account"] .col-resizer').boundingBox();
    await mainPage.mouse.dblclick(resetBox.x + resetBox.width / 2, resetBox.y + resetBox.height / 2);
    await mainPage.waitForFunction(() => !document.querySelector('.accounts-table thead th[data-col="account"]')?.style.width, null, { timeout: 5000 });
    await mainPage.waitForTimeout(250);
    const accReset = await widthOf('account');
    assert.ok(Math.abs(accReset - accBefore) <= 2, `двойной клик вернул автоширину: ${accAfter} → ${accReset}`);
    assert.ok(Math.abs((await widthOf('actions')) - actionsBefore) <= 2, 'ширина «Действия» тоже сброшена');
    assert.equal(await mainPage.evaluate(() => document.querySelector('.accounts-table thead th[data-col="account"]').style.width), '', 'инлайновая ширина сброшена');
    assert.equal(await mainPage.evaluate(() => { const wrap = document.querySelector('.table-wrap'); return wrap.scrollWidth <= wrap.clientWidth + 1; }), true, 'после сброса таблица снова помещается в карточку');

    // Кнопка обновления: принудительный запуск парсеров профилей и VAC Live.
    await mainPage.click('[data-action="refresh-all"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-action="refresh-all"]')?.classList.contains('refreshing'), null, { timeout: 3000 });
    await mainPage.waitForSelector('.toast.show', { timeout: 3000 });
    assert.match(await mainPage.locator('.toasts').innerText(), /Обновление данных из Steam запущено/);
    await waitNoToasts(mainPage);

    // Полная кастомизация по вкладкам: VAC (иконка, дата, дни, цвет), безопасность, страна, действия, таблица.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="vac"]');
    await mainPage.waitForSelector('[data-customize-toggle="vacIcon"]', { timeout: 3000 });
    assert.equal(await mainPage.locator('[data-customize-toggle="vacShowDate"]').count(), 1, 'тумблер даты VAC');
    assert.equal(await mainPage.locator('[data-customize-toggle="vacShowDays"]').count(), 1, 'тумблер дней VAC');
    assert.equal(await mainPage.locator('[data-color-trigger="vacColor"]').count(), 1, 'смена цвета VAC');
    assert.equal(await mainPage.locator('input[type="color"]').count(), 0, 'нативных color input нет');
    await mainPage.click('[data-customize-toggle="vacShowDays"]');
    await mainPage.click('[data-customize-toggle="vacIcon"]');
    await shot(mainPage, '05f-customize-vac.png');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    const foxtrotVariant = () => mainPage.locator('tr.account-row', { hasText: 'foxtrot' }).first().locator('.col-vac .badge-danger').first();
    assert.match(await foxtrotVariant().innerText(), /VAC Live/);
    assert.match(await foxtrotVariant().innerText(), /осталось \d+ дн\./, 'VAC показывает сколько дней осталось');
    assert.equal(await foxtrotVariant().locator('svg').count(), 0, 'иконка VAC скрыта');
    // Свой color picker вместо нативного диалога.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="vac"]');
    await mainPage.click('[data-color-trigger="vacColor"]');
    await mainPage.waitForSelector('.cp-pop', { timeout: 3000 });
    assert.equal(await mainPage.locator('.cp-pop .cp-sv').count(), 1, 'в color picker есть поле насыщенности');
    assert.equal(await mainPage.locator('.cp-pop .cp-hue').count(), 1, 'в color picker есть слайдер оттенка');
    assert.equal(await mainPage.locator('.cp-pop [data-cp-rgb]').count(), 3, 'в color picker есть R/G/B');
    await mainPage.fill('.cp-pop [data-cp-hex]', '00AAFF');
    await mainPage.dispatchEvent('.cp-pop [data-cp-hex]', 'change');
    await mainPage.click('.cp-pop [data-cp-close]');
    await mainPage.waitForSelector('.cp-pop', { state: 'detached', timeout: 3000 });
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    assert.equal(await foxtrotVariant().evaluate((el) => el.classList.contains('has-custom')), true, 'кастомный цвет VAC применён');
    assert.equal(await foxtrotVariant().evaluate((el) => getComputedStyle(el).getPropertyValue('--vac-color').trim()), '#00aaff');

    // VAC: убрать текст, перетащить дату в начало, добавить перенос строки и свою подпись.
    const dragSortItem = async (hostSel, itemSel, targetSel, where = 'before') => {
      const handle = mainPage.locator(`${hostSel} [data-sort-id="${itemSel}"] .customize-sort-label`).first();
      const target = mainPage.locator(`${hostSel} [data-sort-id="${targetSel}"]`).first();
      await handle.scrollIntoViewIfNeeded();
      await target.scrollIntoViewIfNeeded();
      const hb = await handle.boundingBox();
      const tb = await target.boundingBox();
      const x = hb.x + hb.width / 2;
      const y = hb.y + hb.height / 2;
      const ty = where === 'before' ? tb.y + 2 : tb.y + tb.height - 2;
      await mainPage.mouse.move(x, y);
      await mainPage.mouse.down();
      await mainPage.mouse.move(x, ty, { steps: 6 });
      await mainPage.mouse.up();
      await mainPage.waitForTimeout(250);
    };
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="vac"]');
    await mainPage.waitForSelector('[data-sortable="vac-parts"]', { timeout: 3000 });
    // Фоновое обновление данных не должно пересоздавать окно/вкладки кастомизации.
    await mainPage.evaluate(() => { window.__customizeBefore = document.querySelector('.customize-modal'); });
    await app.evaluate(() => {
      global.__steamSwitcherTest.setMockProfile('alpha', {
        ok: true, checkedAt: new Date().toISOString(), personaName: 'AlphaRider', avatarUrl: '',
        vacBanned: false, vacLive: false, vacUntil: '', tradeBanState: 'None', isLimitedAccount: false, privacyState: 'public', error: '',
      });
    });
    await mainPage.waitForTimeout(240);
    const customStable = await mainPage.evaluate(() => ({
      same: window.__customizeBefore === document.querySelector('.customize-modal'),
      tab: document.querySelector('.customize-tab.active')?.dataset.customizeTab,
    }));
    assert.equal(customStable.same, true, 'фоновая рассылка не пересоздаёт окно кастомизации');
    assert.equal(customStable.tab, 'vac', 'активная вкладка не сбрасывается');
    await mainPage.click('[data-customize-toggle="vacShowLabel"]');
    assert.equal(await mainPage.locator('[data-sortable="vac-parts"] [data-sort-id]').count(), 4, 'четыре части плашки VAC');
    await dragSortItem('[data-sortable="vac-parts"]', 'date', 'icon', 'before');
    const vacOrder1 = await mainPage.evaluate(() => [...document.querySelectorAll('[data-sortable="vac-parts"] [data-sort-id]')].map((el) => el.dataset.sortId));
    assert.equal(vacOrder1[0], 'date', 'дату можно перетащить в начало плашки');
    await mainPage.click('[data-vac-break-add]');
    const vacOrder2 = await mainPage.evaluate(() => [...document.querySelectorAll('[data-sortable="vac-parts"] [data-sort-id]')].map((el) => el.dataset.sortId));
    assert.equal(vacOrder2.filter((token) => token === 'break').length, 1, 'перенос строки добавлен');
    await dragSortItem('[data-sortable="vac-parts"]', 'break', 'days', 'before');
    const vacOrder3 = await mainPage.evaluate(() => [...document.querySelectorAll('[data-sortable="vac-parts"] [data-sort-id]')].map((el) => el.dataset.sortId));
    assert.ok(vacOrder3.indexOf('break') > 0 && vacOrder3.indexOf('break') < vacOrder3.indexOf('days'), 'перенос строки стоит между частями');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    const badgeParts = await foxtrotVariant().evaluate((el) => ({ text: el.innerText.replace(/\s+/g, ' ').trim(), hasBreak: el.classList.contains('has-break') }));
    assert.match(badgeParts.text, /^до \d{2}\.\d{2}\.\d{4}/, 'дата перенесена в начало плашки');
    assert.equal(await foxtrotVariant().locator('.badge-label').count(), 0, 'текст VAC Live скрыт');
    assert.equal(badgeParts.hasBreak, true, 'перенос строки применён');
    assert.equal(await foxtrotVariant().locator('.badge-break').count(), 1, 'в плашке есть перенос строки');
    // Своя подпись VAC Live.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="vac"]');
    await mainPage.click('[data-customize-toggle="vacShowLabel"]');
    await mainPage.fill('[data-customize-text="vacLiveText"]', 'LIVE BAN');
    await mainPage.dispatchEvent('[data-customize-text="vacLiveText"]', 'change');
    await mainPage.waitForSelector('[data-customize-text="vacLiveText"]', { timeout: 3000 });
    assert.equal(await mainPage.locator('[data-customize-text="vacLiveText"]').inputValue(), 'LIVE BAN');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    assert.equal((await foxtrotVariant().locator('.badge-label').innerText()).trim(), 'LIVE BAN', 'своя подпись VAC Live');

    // Формат даты (порядок/разделитель) и дней (компактно/полностью), предпросмотр обновляется.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="vac"]');
    await mainPage.click('[data-date-order="mdy"]');
    await mainPage.click('[data-date-separator="/"]');
    await mainPage.click('[data-days-style="full"]');
    const previewFullDays = (await mainPage.locator('[data-customize-preview]').innerText()).replace(/\s+/g, ' ');
    assert.match(previewFullDays, /(day|days|дн|дня|дней)/, 'предпросмотр показывает полный формат дней');
    await mainPage.click('[data-days-style="compact"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    const dateDaysText = (await foxtrotVariant().innerText()).replace(/\s+/g, ' ').trim();
    assert.match(dateDaysText, /до \d{2}\/\d{2}\/\d{4}/, 'порядок и разделитель даты применены');
    assert.match(dateDaysText, /\d+[дd]/, 'компактный формат дней применён');
    // Свой разделитель (дефис) и полный формат дней.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="vac"]');
    await mainPage.fill('[data-customize-text="vacDateSeparator"]', '-');
    await mainPage.dispatchEvent('[data-customize-text="vacDateSeparator"]', 'change');
    await mainPage.click('[data-days-style="full"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    const fullText = (await foxtrotVariant().innerText()).replace(/\s+/g, ' ').trim();
    assert.match(fullText, /\d{2}-\d{2}-\d{4}/, 'свой разделитель даты применён');
    assert.match(fullText, /(day|days|дн|дня|дней)/, 'полный формат дней применён');
    // Возвращаем формат даты/дней по умолчанию.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="vac"]');
    await mainPage.click('[data-date-order="dmy"]');
    await mainPage.click('[data-date-separator="."]');
    await mainPage.click('[data-days-style="left"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });

    // Флаг под аватаром и перетаскивание порядка столбцов.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="columns"]');
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.click('[data-customize-tab="country"]');
    await mainPage.waitForSelector('[data-flag-placement="under-avatar"]', { timeout: 3000 });
    await mainPage.click('[data-flag-placement="under-avatar"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    // Порядок столбцов меняется перетаскиванием заголовка за текст прямо в таблице.
    const sourceHeader = mainPage.locator('.accounts-table thead th[data-col="source"]');
    const steamHeader = mainPage.locator('.accounts-table thead th[data-col="steamId"]');
    const sourceBox = await sourceHeader.boundingBox();
    const steamBox = await steamHeader.boundingBox();
    await mainPage.mouse.move(sourceBox.x + 26, sourceBox.y + sourceBox.height / 2);
    await mainPage.mouse.down();
    await mainPage.mouse.move(steamBox.x + 6, steamBox.y + steamBox.height / 2, { steps: 8 });
    await mainPage.mouse.up();
    await mainPage.waitForFunction(() => document.querySelector('.accounts-table thead th[data-col]')?.dataset.col === 'account' && document.querySelectorAll('.accounts-table thead th[data-col]')[1]?.dataset.col === 'source', null, { timeout: 5000 });
    const headersOrder = await mainPage.evaluate(() => [...document.querySelectorAll('.accounts-table thead th[data-col]')].map((th) => th.dataset.col));
    assert.equal(headersOrder[0], 'account');
    assert.equal(headersOrder[1], 'source', 'столбец «Источник» перетащен за заголовок первым');
    assert.equal(headersOrder.includes('country'), false, 'флаг под аватаром убирает столбец страны');
    const canadaAvatarFlag = canadaRow.locator('.col-account .acc-avatar-col .avatar-flag .flag-btn');
    assert.equal(await canadaAvatarFlag.count(), 1, 'флаг страны показан под аватаром');
    assert.equal(await canadaAvatarFlag.locator('.flag-img').getAttribute('src'), 'assets/flags/ca.svg');
    // Возвращаем флаг в столбец и выключаем страну, чтобы не мешать следующим проверкам.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="columns"]');
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.click('[data-customize-tab="country"]');
    await mainPage.click('[data-flag-placement="column"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });

    // Действия: только иконка и свой цвет кнопки входа.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="actions"]');
    await mainPage.waitForSelector('[data-actions-style="icon"]', { timeout: 3000 });
    await mainPage.click('[data-actions-style="icon"]');
    await mainPage.click('[data-color-trigger="actionsColor"]');
    await mainPage.waitForSelector('.cp-pop', { timeout: 3000 });
    await mainPage.fill('.cp-pop [data-cp-hex]', '336699');
    await mainPage.dispatchEvent('.cp-pop [data-cp-hex]', 'change');
    await mainPage.click('.cp-pop [data-cp-close]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    const switchBtn = mainPage.locator('tr.account-row .btn-switch:not(.current)').first();
    assert.equal(await switchBtn.evaluate((el) => el.classList.contains('style-icon')), true, 'кнопка входа только с иконкой');
    assert.equal((await switchBtn.innerText()).trim(), '', 'текста на кнопке входа нет');
    assert.equal(await switchBtn.evaluate((el) => getComputedStyle(el).getPropertyValue('--act-color').trim()), '#336699');
    assert.equal(await switchBtn.getAttribute('aria-label'), 'Войти', 'подпись доступности сохранена');

    // Страна и безопасность: глянец флага, цвет кода, иконки и цвет Guard.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="columns"]');
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.click('[data-customize-tab="country"]');
    await mainPage.click('[data-customize-toggle="flagGloss"]');
    await mainPage.click('[data-color-trigger="countryCodeColor"]');
    await mainPage.waitForSelector('.cp-pop', { timeout: 3000 });
    await mainPage.fill('.cp-pop [data-cp-hex]', 'FF8800');
    await mainPage.dispatchEvent('.cp-pop [data-cp-hex]', 'change');
    await mainPage.click('.cp-pop [data-cp-close]');
    await mainPage.click('[data-customize-tab="security"]');
    await mainPage.click('[data-customize-toggle="securityIcons"]');
    await mainPage.click('[data-color-trigger="securityGuardColor"]');
    await mainPage.waitForSelector('.cp-pop', { timeout: 3000 });
    await mainPage.fill('.cp-pop [data-cp-hex]', '00FF00');
    await mainPage.dispatchEvent('.cp-pop [data-cp-hex]', 'change');
    await mainPage.click('.cp-pop [data-cp-close]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    assert.ok(await mainPage.locator('.col-country .flag-btn.no-gloss').count() >= 1, 'глянец флага выключен');
    assert.equal(await canadaRow.locator('.country-code').evaluate((el) => getComputedStyle(el).color), 'rgb(255, 136, 0)', 'цвет кода страны применён');
    assert.equal(await mainPage.locator('.col-security .security-tag svg').count(), 0, 'иконки Guard скрыты');
    assert.equal(await mainPage.locator('.col-security .security-tag.guard').first().evaluate((el) => getComputedStyle(el).color), 'rgb(0, 255, 0)', 'цвет Guard применён');

    // Таблица: полосатые строки, без линий, без закрепления.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-customize-tab="general"]');
    await mainPage.click('[data-customize-toggle="tableStriped"]');
    await mainPage.click('[data-customize-toggle="tableRowLines"]');
    await mainPage.click('[data-customize-toggle="tableStickyHeader"]');
    await mainPage.click('[data-customize-toggle="tableStickyToolbar"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    const tableState = await mainPage.evaluate(() => ({
      striped: document.querySelector('.accounts-table').classList.contains('striped'),
      noLines: document.querySelector('.accounts-table').classList.contains('no-row-lines'),
      sticky: document.querySelector('#accounts-card').classList.contains('sticky-toolbar') || document.querySelector('#accounts-card').classList.contains('sticky-header'),
    }));
    assert.equal(tableState.striped, true, 'полосатые строки включены');
    assert.equal(tableState.noLines, true, 'разделители строк выключены');
    assert.equal(tableState.sticky, false, 'закрепление панели и шапки выключено');

    // Сброс оформления возвращает вид по умолчанию; страну выключаем обратно.
    await mainPage.click('[data-action="open-columns"]');
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    await mainPage.click('[data-modal-action="reset-customize"]');
    await mainPage.click('[data-customize-tab="columns"]');
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    const resetState = await mainPage.evaluate(() => ({
      striped: document.querySelector('.accounts-table').classList.contains('striped'),
      noLines: document.querySelector('.accounts-table').classList.contains('no-row-lines'),
      sticky: document.querySelector('#accounts-card').classList.contains('sticky-toolbar') && document.querySelector('#accounts-card').classList.contains('sticky-header'),
      vacCustom: document.querySelectorAll('.col-vac .badge-vac.has-custom').length,
      days: document.querySelectorAll('.col-vac .badge-days').length,
      iconOnly: document.querySelectorAll('.accounts-table .btn-switch.style-icon').length,
    }));
    assert.deepEqual(resetState, { striped: false, noLines: false, sticky: true, vacCustom: 0, days: 0, iconOnly: 0 });

    console.log('5. Кастомные фильтры, ПКМ-удаление и контекстное меню аккаунта');
    // Удаляем предустановленный фильтр Steam через ПКМ.
    const steamChip = mainPage.locator('#filter-chips-host [data-filter-id="steam"]');
    await steamChip.click({ button: 'right' });
    await mainPage.waitForSelector('#filter-menu', { timeout: 3000 });
    assert.match(await mainPage.locator('#filter-menu').innerText(), /Удалить фильтр/);
    await shot(mainPage, '05b-filter-menu.png');
    await mainPage.click('#filter-menu [data-filter-menu-action="delete"]');
    await mainPage.waitForFunction(() => !document.querySelector('#filter-chips-host [data-filter-id="steam"]'), null, { timeout: 5000 });
    // Добавляем кастомный фильтр типа VAC Ban.
    await mainPage.click('#filter-chips-host .seg-add');
    await mainPage.waitForSelector('#filter-name', { timeout: 4000 });
    // Тип фильтра — собственное выпадающее меню, а не нативный <select>.
    assert.equal(await mainPage.locator('select').count(), 0, 'нативных select в приложении нет');
    await mainPage.click('#filter-type');
    await mainPage.waitForSelector('#select-menu', { timeout: 3000 });
    await mainPage.click('#select-menu [data-select-value="vacBan"]');
    await mainPage.waitForSelector('#select-menu', { state: 'detached', timeout: 3000 });
    await mainPage.click('[data-modal-action="save-filter"]');
    await mainPage.waitForSelector('#filter-name', { state: 'detached', timeout: 4000 });
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 2 && /canada_shop/.test(document.querySelector('#accounts-region').innerText) && /foxtrot/.test(document.querySelector('#accounts-region').innerText), null, { timeout: 5000 });
    assert.equal(await mainPage.locator('#filter-chips-host .seg-btn.active').innerText().then((s) => s.replace(/\s+/g, ' ').trim()), 'VAC Ban 2');
    // Все → ПКМ по alpha → В избранное.
    await mainPage.click('#filter-chips-host [data-filter-id="all"]');
    const alphaRow2 = mainPage.locator('tr.account-row', { hasText: 'AlphaRider' }).first();
    await alphaRow2.click({ button: 'right' });
    await mainPage.waitForSelector('#row-menu', { timeout: 3000 });
    assert.equal(await mainPage.locator('#row-menu .menu-item').count() >= 6, true);
    await mainPage.click('#row-menu [data-menu-action="favorite"]');
    await mainPage.waitForFunction(() => /Избранные 1/.test(document.querySelector('#filter-chips-host').textContent.replace(/\s+/g, ' ')), null, { timeout: 5000 });
    // Фильтр «Избранные» показывает alpha.
    await mainPage.click('#filter-chips-host [data-filter-id="favorite"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 1 && /AlphaRider/.test(document.querySelector('#accounts-region').innerText), null, { timeout: 5000 });
    await mainPage.click('#filter-chips-host [data-filter-id="all"]');
    // Свой список: ПКМ по alpha → «Добавить в фильтр» → подменю → «Новый фильтр…».
    await alphaRow2.click({ button: 'right' });
    await mainPage.waitForSelector('#row-menu', { timeout: 3000 });
    assert.match(await mainPage.locator('#row-menu [data-menu-action="filters"]').innerText(), /Добавить в фильтр/);
    await mainPage.click('#row-menu [data-menu-action="filters"]');
    await mainPage.waitForSelector('#row-submenu', { timeout: 3000 });
    assert.match(await mainPage.locator('#row-submenu').innerText(), /Нет своих фильтров/);
    await shot(mainPage, '05c-row-filter-submenu.png');
    await mainPage.click('#row-submenu [data-filter-new]');
    await mainPage.waitForSelector('#filter-name', { timeout: 4000 });
    assert.equal(await mainPage.locator('#filter-type').getAttribute('data-value'), 'custom', 'новый фильтр из подменю — свой список');
    assert.match(await mainPage.locator('#filter-type').innerText(), /Свой список/);
    assert.equal(await mainPage.locator('#filter-name').getAttribute('placeholder'), 'Название списка');
    await mainPage.fill('#filter-name', 'Мои');
    await mainPage.click('[data-modal-action="save-filter"]');
    await mainPage.waitForSelector('#filter-name', { state: 'detached', timeout: 4000 });
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 1 && /AlphaRider/.test(document.querySelector('#accounts-region').innerText), null, { timeout: 5000 });
    assert.equal(await mainPage.locator('#filter-chips-host .seg-btn.active').innerText().then((s) => s.replace(/\s+/g, ' ').trim()), 'Мои 1');
    await shot(mainPage, '05d-custom-filter.png');
    // Добавляем в список canada_shop и убираем alpha через подменю.
    await mainPage.click('#filter-chips-host [data-filter-id="all"]');
    await canadaRow.click({ button: 'right' });
    await mainPage.waitForSelector('#row-menu', { timeout: 3000 });
    await mainPage.click('#row-menu [data-menu-action="filters"]');
    await mainPage.waitForSelector('#row-submenu', { timeout: 3000 });
    let myFilterItem = mainPage.locator('#row-submenu [data-filter-toggle]', { hasText: 'Мои' });
    assert.equal(await myFilterItem.getAttribute('aria-checked'), 'false');
    await myFilterItem.click();
    await mainPage.waitForFunction(() => /Мои\s+2/.test(document.querySelector('#filter-chips-host').textContent.replace(/\s+/g, ' ')), null, { timeout: 5000 });
    await alphaRow2.click({ button: 'right' });
    await mainPage.waitForSelector('#row-menu', { timeout: 3000 });
    await mainPage.click('#row-menu [data-menu-action="filters"]');
    await mainPage.waitForSelector('#row-submenu', { timeout: 3000 });
    myFilterItem = mainPage.locator('#row-submenu [data-filter-toggle]', { hasText: 'Мои' });
    assert.equal(await myFilterItem.getAttribute('aria-checked'), 'true');
    await myFilterItem.click();
    await mainPage.waitForFunction(() => /Мои\s+1/.test(document.querySelector('#filter-chips-host').textContent.replace(/\s+/g, ' ')), null, { timeout: 5000 });
    const myChip = mainPage.locator('#filter-chips-host .seg-btn', { hasText: 'Мои' });
    await myChip.click();
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 1 && /canada_shop/.test(document.querySelector('#accounts-region').innerText), null, { timeout: 5000 });
    await myChip.click({ button: 'right' });
    await mainPage.waitForSelector('#filter-menu', { timeout: 3000 });
    await mainPage.click('#filter-menu [data-filter-menu-action="delete"]');
    await mainPage.waitForFunction(() => !/Мои\s+\d/.test(document.querySelector('#filter-chips-host').textContent), null, { timeout: 5000 });
    await mainPage.click('#filter-chips-host [data-filter-id="all"]');
    // ПКМ по кастомному фильтру → удалить.
    const vacChip = mainPage.locator('#filter-chips-host .seg-btn', { hasText: 'VAC Ban' });
    await vacChip.click({ button: 'right' });
    await mainPage.waitForSelector('#filter-menu', { timeout: 3000 });
    await mainPage.click('#filter-menu [data-filter-menu-action="delete"]');
    await mainPage.waitForFunction(() => !/VAC Ban\s+\d/.test(document.querySelector('#filter-chips-host').textContent), null, { timeout: 5000 });
    assert.equal(await mainPage.locator('#accounts-region tr.account-row').count(), 9);

    // ПКМ по аккаунту → «Открыть аккаунт» → подменю «В браузере» / «Войти в Steam».
    await app.evaluate(({ shell }) => {
      global.__openedTargets = [];
      shell.openExternal = async (target) => { global.__openedTargets.push(String(target)); return true; };
    });
    await canadaRow.click({ button: 'right' });
    await mainPage.waitForSelector('#row-menu', { timeout: 3000 });
    assert.match(await mainPage.locator('#row-menu [data-menu-action="open-account"]').innerText(), /Открыть аккаунт/);
    await mainPage.click('#row-menu [data-menu-action="open-account"]');
    await mainPage.waitForSelector('#row-submenu', { timeout: 3000 });
    assert.deepEqual((await mainPage.locator('#row-submenu .menu-item').allInnerTexts()).map((s) => s.trim()), ['В браузере', 'Войти в Steam']);
    assert.equal(await mainPage.locator('#row-submenu [data-open-account="steam"]').count(), 1, 'пункт входа в Steam в подменю есть');
    await shot(mainPage, '05e-open-account-menu.png');
    await mainPage.click('#row-submenu [data-open-account="browser"]');
    await mainPage.waitForTimeout(350);
    const openedBrowser = await app.evaluate(() => global.__openedTargets.slice());
    assert.equal(openedBrowser.length, 1, 'ссылка открыта в браузере');
    assert.match(openedBrowser[0], /^https:\/\/steamcommunity\.com\/profiles\/76561198000000042\/?$/, 'открыт профиль Steam в браузере');
    await canadaRow.click({ button: 'right' });
    await mainPage.waitForSelector('#row-menu', { timeout: 3000 });
    await mainPage.click('#row-menu [data-menu-action="open-account"]');
    await mainPage.waitForSelector('#row-submenu', { timeout: 3000 });
    assert.match(await mainPage.locator('#row-submenu [data-open-account="steam"]').innerText(), /Войти в Steam/);
    await mainPage.keyboard.press('Escape');
    await mainPage.waitForSelector('#row-submenu', { state: 'detached', timeout: 3000 });

    // Оптимизация кликов: выбор строки обновляет только выделение, не пересобирая таблицу.
    await mainPage.evaluate(() => { window.__rowNodeBefore = document.querySelector('#accounts-region tr.account-row'); });
    await mainPage.locator('#accounts-region tr.account-row .checkbox').first().click();
    await mainPage.waitForFunction(() => !document.querySelector('#bulk-bar')?.classList.contains('hidden'), null, { timeout: 4000 });
    const selectState = await mainPage.evaluate(() => ({
      sameNode: window.__rowNodeBefore === document.querySelector('#accounts-region tr.account-row'),
      connected: window.__rowNodeBefore.isConnected,
      selectedCount: document.querySelectorAll('#accounts-region tr.account-row.selected').length,
      checked: Boolean(document.querySelector('#accounts-region tr.account-row [data-action="select-row"]')?.checked),
    }));
    assert.equal(selectState.sameNode, true, 'выбор строки не пересобирает таблицу');
    assert.equal(selectState.connected, true);
    assert.equal(selectState.selectedCount, 1);
    assert.equal(selectState.checked, true);
    await mainPage.click('#bulk-bar [data-action="bulk-clear"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row.selected').length === 0 && document.querySelector('#bulk-bar')?.classList.contains('hidden'), null, { timeout: 4000 });
    assert.equal(await mainPage.evaluate(() => window.__rowNodeBefore === document.querySelector('#accounts-region tr.account-row') && window.__rowNodeBefore.isConnected), true, 'снятие выбора тоже без пересборки');
    // Backdrop-blur возвращён: размытие фона у модалок, карточки, меню и color picker.
    const blurRules = await mainPage.evaluate(() => [...document.styleSheets].flatMap((sheet) => {
      try { return [...sheet.cssRules]; } catch { return []; }
    }).filter((rule) => /backdrop-filter\s*:\s*blur/i.test(rule.cssText || '')).length);
    assert.ok(blurRules >= 3, `правила backdrop-filter: blur есть в стилях (${blurRules})`);

    console.log('6. Карточка аккаунта: минимальный Guard, без пустых полей и лишних ссылок');
    await canadaRow.locator('.acc-name').click();
    await mainPage.waitForSelector('.drawer .drawer-hero', { timeout: 8000 });
    const drawerBlur = await mainPage.locator('.drawer-backdrop').evaluate((el) => getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter || '');
    assert.match(drawerBlur, /blur\(/, 'фон карточки аккаунта размывается');
    await mainPage.waitForFunction(() => {
      const el = document.querySelector('.drawer .guard-code');
      return el && /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/.test(el.textContent.trim());
    }, null, { timeout: 6000 });
    const drawerText = await mainPage.locator('.drawer').innerText();
    assert.equal(drawerText.includes('@canada_shop'), false, 'в карточке логин без @');
    assert.equal(drawerText.includes('Ссылка на маркет'), false);
    assert.equal(drawerText.includes('Доп. ссылки аккаунта'), false);
    assert.equal(drawerText.includes('Код генерируется локально'), false, 'лишние подсказки убраны');
    assert.equal(await mainPage.locator('.drawer .info-value.empty').count(), 0, 'пустые поля не отображаются');
    assert.equal(await mainPage.locator('.drawer .guard-timer, .drawer .guard-panel').count(), 0, 'старая визуализация Guard убрана');
    assert.equal(await mainPage.locator('.drawer .guard-copy-icon').count(), 1);
    const barWidth = await mainPage.locator('.drawer .guard-progress span').evaluate((el) => parseFloat(el.style.width));
    assert.ok(barWidth > 0, 'полоса времени Guard заполнена');
    assert.equal(await mainPage.locator('.drawer .drawer-badges .badge-danger').count() >= 1, true, 'VAC Ban виден в карточке');
    await shot(mainPage, '06-account-detail-light.png');
    // Показ секрета и копирование.
    await mainPage.click('.drawer [data-reveal-field="password"]');
    const pwdRow = mainPage.locator('.drawer .info-row', { hasText: 'Пароль Steam' });
    assert.equal(await pwdRow.locator('.info-value').innerText(), 'MaplePass1');
    await mainPage.click('.drawer [data-copy-field="login"]');
    await mainPage.waitForSelector('.toast.show', { timeout: 3000 });
    await mainPage.click('.drawer [data-drawer-close]');
    await mainPage.waitForSelector('.drawer', { state: 'detached', timeout: 5000 });
    await waitNoToasts(mainPage);

    // Длинный логин в карточке аккаунта обрезается многоточием и не растягивает строку.
    await mainPage.locator('tr.account-row', { hasText: 'eliannn' }).first().locator('.acc-name').click();
    await mainPage.waitForSelector('.drawer .drawer-hero', { timeout: 8000 });
    const longDrawer = await mainPage.evaluate(() => {
      const textEl = document.querySelector('.drawer .drawer-login-text');
      const line = document.querySelector('.drawer .drawer-login');
      const body = document.querySelector('.drawer .drawer-body');
      return {
        exists: Boolean(textEl),
        textClient: textEl?.clientWidth || 0,
        textScroll: textEl?.scrollWidth || 0,
        lineRight: line?.getBoundingClientRect().right || 0,
        bodyRight: body?.getBoundingClientRect().right || 0,
      };
    });
    assert.ok(longDrawer.exists, 'логин в карточке выводится отдельным элементом');
    assert.ok(longDrawer.textScroll > longDrawer.textClient, 'длинный логин в карточке обрезается многоточием');
    assert.ok(longDrawer.lineRight <= longDrawer.bodyRight + 1, 'строка логина не выходит за пределы карточки');
    await shot(mainPage, '06b-account-detail-long-login.png');
    await mainPage.click('.drawer [data-drawer-close]');
    await mainPage.waitForSelector('.drawer', { state: 'detached', timeout: 5000 });

    console.log('7. Переключение аккаунтов: защита от входа в последний аккаунт');
    const loginUsersFile = path.join(fixtures.steamDir, 'config', 'loginusers.vdf');
    const loginUsersBefore = fs.readFileSync(loginUsersFile, 'utf8');
    const backupRoot = path.join(fixtures.userData, 'backups');
    // lonely: нет пароля и сохранённой сессии → ошибка, Steam не запускаем.
    await mainPage.locator('tr.account-row', { hasText: 'lonely' }).first().locator('[data-action="switch"]').click();
    await mainPage.waitForSelector('.switch-modal-body', { timeout: 5000 });
    await mainPage.waitForFunction(() => /Не удалось переключить аккаунт/.test(document.querySelector('#switch-title')?.textContent || ''), null, { timeout: 15000 });
    assert.match(await mainPage.locator('.switch-message').innerText(), /нет сохранённой сессии Steam и не указан пароль/);
    assert.equal(fs.readFileSync(loginUsersFile, 'utf8'), loginUsersBefore, 'loginusers.vdf не изменён при ошибке');
    assert.equal(fs.existsSync(backupRoot) && fs.readdirSync(backupRoot).length > 0, false, 'резервная копия не создавалась');
    await mainPage.click('[data-switch-action="close"]');
    await mainPage.waitForSelector('.switch-modal-body', { state: 'detached', timeout: 4000 });
    // beta: сохранённая сессия + пароль → всё равно -login, чтобы Steam не открыл форму входа; AutoLogin переключён.
    await mainPage.locator('tr.account-row', { hasText: 'BetaTester' }).first().locator('[data-action="switch"]').click();
    await mainPage.waitForSelector('.switch-modal-body', { timeout: 5000 });
    await mainPage.waitForFunction(() => /Аккаунт переключён/.test(document.querySelector('#switch-title')?.textContent || ''), null, { timeout: 20000 });
    assert.equal(await mainPage.locator('.switch-message').innerText(), 'Steam запущен. Если появится запрос Steam Guard — введите код из приложения.');
    await mainPage.click('[data-switch-action="close"]');
    await mainPage.waitForSelector('.switch-modal-body', { state: 'detached', timeout: 4000 });
    let usersText = fs.readFileSync(loginUsersFile, 'utf8');
    const blocks = usersText.split(/\n\t"/).slice(1);
    assert.match(blocks.find((b) => b.includes('"AccountName"\t\t"beta"')), /"AutoLogin"\s+"1"/);
    assert.match(blocks.find((b) => b.includes('"AccountName"\t\t"alpha"')), /"AutoLogin"\s+"0"/);
    await mainPage.waitForFunction(() => /Steam:\s*beta/.test(document.querySelector('#title-steam-text')?.textContent || ''), null, { timeout: 8000 });
    // gamma: токен уже лежит в local.vdf (ConnectCache), пароль/Guard не нужны → вход по токену без -login.
    const localVdfFile = path.join(fixtures.steamDir, 'local.vdf');
    const localVdfBefore = fs.readFileSync(localVdfFile, 'utf8');
    await mainPage.locator('tr.account-row', { hasText: 'gamma' }).first().locator('[data-action="switch"]').click();
    await mainPage.waitForSelector('.switch-modal-body', { timeout: 5000 });
    await mainPage.waitForFunction(() => /Аккаунт переключён/.test(document.querySelector('#switch-title')?.textContent || ''), null, { timeout: 20000 });
    assert.equal(await mainPage.locator('.switch-message').innerText(), 'Steam запущен с выбранным аккаунтом.');
    await mainPage.click('[data-switch-action="close"]');
    await mainPage.waitForSelector('.switch-modal-body', { state: 'detached', timeout: 4000 });
    usersText = fs.readFileSync(loginUsersFile, 'utf8');
    const gammaBlock = usersText.split(/\n\t"/).find((b) => b.includes('"AccountName"\t\t"gamma"'));
    assert.match(gammaBlock, /"AutoLogin"\s+"1"/);
    assert.match(gammaBlock, /"RememberPassword"\s+"1"/, 'для входа по токену RememberPassword становится 1');
    await mainPage.waitForFunction(() => /Steam:\s*gamma/.test(document.querySelector('#title-steam-text')?.textContent || ''), null, { timeout: 8000 });
    assert.equal(fs.readFileSync(localVdfFile, 'utf8'), localVdfBefore, 'local.vdf не меняется, токен уже на месте');
    // canada_shop: новый аккаунт, пароль + Guard → запасной путь -login, код показан и скопирован.
    await canadaRow.locator('[data-action="switch"]').click();
    await mainPage.waitForSelector('.switch-modal-body', { timeout: 5000 });
    await mainPage.waitForFunction(() => /Аккаунт переключён/.test(document.querySelector('#switch-title')?.textContent || ''), null, { timeout: 20000 });
    assert.match(await mainPage.locator('.switch-guard-code').innerText(), /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/);
    assert.match(await mainPage.locator('.switch-guard-hint').innerText(), /скопирован/);
    const clipboardText = await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.equal(clipboardText, await mainPage.locator('.switch-guard-code').innerText());
    usersText = fs.readFileSync(loginUsersFile, 'utf8');
    assert.match(usersText, new RegExp(`"${CANADA_ID}"`));
    assert.match(usersText.split(/\n\t"/).find((b) => b.includes('"AccountName"\t\t"canada_shop"')), /"AutoLogin"\s+"1"/);
    await shot(mainPage, '07-switch-guard-light.png');
    await mainPage.click('[data-switch-action="close"]');
    await mainPage.waitForSelector('.switch-modal-body', { state: 'detached', timeout: 4000 });
    assert.equal(fs.readdirSync(backupRoot).filter((name) => name.startsWith('switch-')).length >= 2, true, 'резервные копии созданы');
    await mainPage.waitForFunction(() => /Steam:\s*canada_shop/.test(document.querySelector('#title-steam-text')?.textContent || ''), null, { timeout: 8000 });
    await mainPage.waitForTimeout(400);

    console.log('8. Форма аккаунта: единый шрифт, без лишних полей и подсказок');
    await mainPage.click('[data-action="add-account"]');
    await mainPage.waitForSelector('#account-form', { timeout: 4000 });
    const modalText = await mainPage.locator('#modal-root .modal').innerText();
    assert.equal(modalText.includes('market_link'), false);
    assert.equal(modalText.includes('account_links'), false);
    assert.equal(modalText.includes('Ссылка на маркет'), false);
    assert.equal(modalText.includes('Доп. ссылки аккаунта'), false);
    const fonts = await mainPage.evaluate(() => {
      const get = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily;
      return {
        body: get('body'),
        login: get('[data-field="login"]'),
        password: get('[data-field="password"]'),
        email: get('[data-field="email"]'),
        shared: get('[data-field="sharedSecret"]'),
        note: get('[data-field="note"]'),
      };
    });
    for (const key of ['login', 'password', 'email', 'shared', 'note']) assert.equal(fonts[key], fonts.body, `шрифт поля ${key} должен совпадать`);
    assert.equal(/mono|consolas|cascadia|jetbrains/i.test(fonts.login), false);
    await mainPage.fill('[data-field="login"]', 'new_manual');
    await mainPage.fill('[data-field="password"]', 'ManualPass1');
    await mainPage.fill('[data-field="email"]', 'manual@example.com');
    await shot(mainPage, '08-account-modal-light.png');
    await mainPage.fill('[data-field="note"]', 'Заметка');
    await mainPage.click('[data-modal-action="save"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 10, null, { timeout: 10000 });
    await mainPage.waitForSelector('.drawer .drawer-hero', { timeout: 6000 });
    assert.match(await mainPage.locator('.drawer-name').innerText(), /new_manual/);
    assert.equal(await mainPage.locator('.drawer .guard-none').count(), 1);
    // Редактирование.
    await mainPage.click('.drawer [data-drawer-action="edit"]');
    await mainPage.waitForSelector('#account-form', { timeout: 4000 });
    assert.equal(await mainPage.inputValue('[data-field="login"]'), 'new_manual');
    await mainPage.fill('[data-field="accountUsername"]', 'Manual Persona');
    await mainPage.click('[data-modal-action="save"]');
    await mainPage.waitForSelector('#account-form', { state: 'detached', timeout: 6000 });
    await mainPage.waitForFunction(() => /Manual Persona/.test(document.querySelector('.drawer')?.textContent || ''), null, { timeout: 8000 });
    await waitNoToasts(mainPage);
    // Удаление.
    await mainPage.click('.drawer [data-drawer-action="delete"]');
    await mainPage.waitForSelector('.confirm-body', { timeout: 4000 });
    assert.match(await mainPage.locator('.confirm-title').innerText(), /Удалить аккаунт\?/);
    await shot(mainPage, '09-delete-confirm-light.png');
    await mainPage.click('[data-confirm-action="ok"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 9, null, { timeout: 10000 });
    await mainPage.waitForSelector('.drawer', { state: 'detached', timeout: 5000 });
    await waitNoToasts(mainPage);

    console.log('9. Настройки: Steam, тема, акцент, язык');
    await mainPage.click('.nav-item[data-route="settings"]');
    await mainPage.waitForSelector('#settings-steam-card', { timeout: 6000 });
    const steamCard = mainPage.locator('#settings-steam-card');
    const steamCardText = await steamCard.innerText();
    for (const forbidden of ['Определить автоматически', 'Открыть папку', 'Записей в loginusers', 'Аккаунтов в config', 'ssfn', 'userdata', 'Steam найден', 'выбрана вручную', 'запущен']) {
      assert.equal(steamCardText.includes(forbidden), false, `в карточке Steam не должно быть «${forbidden}»`);
    }
    assert.equal(await steamCard.locator('button').count(), 1, 'в карточке Steam только кнопка выбора папки');
    assert.equal((await mainPage.locator('#settings-content').innerText()).toLowerCase().includes('cloudflare'), false);
    await shot(mainPage, '10-settings-light.png');

    // Карточка «Аккаунты» в настройках компактная: только вход в окно кастомизации.
    const accountsCard = mainPage.locator('#settings-accounts-card');
    assert.equal(await accountsCard.locator('[data-settings-action="open-customize"]').count(), 1, 'кнопка «Настроить»');
    assert.equal(await accountsCard.locator('[data-setting]').count(), 0, 'быстрых тумблеров в настройках больше нет');
    assert.equal(await accountsCard.locator('[data-column-toggle]').count(), 0, 'тумблеров колонок в настройках больше нет');
    assert.equal(await accountsCard.locator('[data-vac-display]').count(), 0, 'переключателя VAC в настройках больше нет');
    assert.equal(await accountsCard.locator('[data-country-display]').count(), 0, 'переключателя страны в настройках больше нет');
    // Кнопка «Настроить» открывает окно кастомизации с вкладками.
    await accountsCard.locator('[data-settings-action="open-customize"]').click();
    await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
    assert.equal(await mainPage.locator('.customize-tab').count(), 6, 'в окне кастомизации шесть вкладок');
    await mainPage.click('[data-modal-action="close-columns"]');
    await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    // Аккаунты в трее: собственное выпадающее меню вместо нативного select.
    const traySelect = mainPage.locator('[data-select-trigger="trayRecentLimit"]');
    assert.equal(await traySelect.count(), 1, 'свой выпадающий список для аккаунтов в трее');
    await traySelect.click();
    await mainPage.waitForSelector('#select-menu', { timeout: 3000 });
    assert.equal(await mainPage.locator('#select-menu .select-option').count(), 6, 'варианты 3–8');
    await mainPage.click('#select-menu [data-select-value="6"]');
    await mainPage.waitForSelector('#select-menu', { state: 'detached', timeout: 3000 });
    await mainPage.waitForFunction(() => document.querySelector('[data-select-trigger="trayRecentLimit"]')?.textContent.trim() === '6', null, { timeout: 4000 });
    await traySelect.click();
    await mainPage.waitForSelector('#select-menu', { timeout: 3000 });
    await mainPage.click('#select-menu [data-select-value="5"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-select-trigger="trayRecentLimit"]')?.textContent.trim() === '5', null, { timeout: 4000 });
    // Фоновое обновление профилей не пересобирает страницу настроек.
    await mainPage.evaluate(() => { window.__settingsCardBefore = document.querySelector('#settings-accounts-card'); });
    await app.evaluate(() => {
      global.__steamSwitcherTest.setMockProfile('alpha', {
        ok: true, checkedAt: new Date().toISOString(), personaName: 'AlphaRider', avatarUrl: '',
        vacBanned: false, vacLive: false, vacUntil: '', tradeBanState: 'None', isLimitedAccount: false, privacyState: 'public', error: '',
      });
    });
    await mainPage.waitForTimeout(240);
    assert.equal(await mainPage.evaluate(() => window.__settingsCardBefore === document.querySelector('#settings-accounts-card') && window.__settingsCardBefore.isConnected), true, 'фоновая рассылка не пересобирает вкладку настроек');
    const gotoAccounts = async () => {
      await mainPage.click('.nav-item[data-route="accounts"]');
      await mainPage.waitForSelector('#accounts-region tr.account-row', { timeout: 6000 });
      await mainPage.waitForTimeout(150);
    };
    const gotoSettings = async () => {
      await mainPage.click('.nav-item[data-route="settings"]');
      await mainPage.waitForSelector('#settings-accounts-card', { timeout: 6000 });
    };
    const openCustomize = async (tab) => {
      if (await mainPage.locator('.accounts-card').count()) await mainPage.click('[data-action="open-columns"]');
      else await mainPage.click('[data-settings-action="open-customize"]');
      await mainPage.waitForSelector('.customize-modal', { timeout: 4000 });
      if (tab) {
        await mainPage.click(`[data-customize-tab="${tab}"]`);
        await mainPage.waitForFunction((t) => document.querySelector('.customize-tab.active')?.dataset.customizeTab === t, tab, { timeout: 3000 });
      }
    };
    const closeCustomize = async () => {
      await mainPage.click('[data-modal-action="close-columns"]');
      await mainPage.waitForSelector('.customize-modal', { state: 'detached', timeout: 4000 });
    };
    await gotoAccounts();

    // VAC: «Все статусы» показывает чистые и забаненные профили.
    await openCustomize('vac');
    await mainPage.click('[data-vac-display="all"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-vac-display="all"]')?.classList.contains('active'), null, { timeout: 5000 });
    await closeCustomize();
    const alphaRow3 = mainPage.locator('tr.account-row', { hasText: 'AlphaRider' }).first();
    const canadaRow3 = mainPage.locator('tr.account-row', { hasText: 'canada_shop' }).first();
    const foxtrotRow3 = mainPage.locator('tr.account-row', { hasText: 'foxtrot' }).first();
    assert.equal(await alphaRow3.locator('.col-vac .badge-success-soft').count(), 2, 'alpha: VAC Live и VAC Ban чисто (режим «Все статусы»)');
    assert.equal((await alphaRow3.locator('.col-vac .badge-success-soft').first().innerText()).replace(/\s+/g, ' ').trim(), 'VAC Live');
    assert.equal(await canadaRow3.locator('.col-vac .badge-danger').count(), 1, 'canada_shop: VAC Ban красный');
    assert.match(await canadaRow3.locator('.col-vac .badge-danger').innerText(), /VAC Ban/);
    assert.equal(await canadaRow3.locator('.col-vac .badge-muted').count(), 1, 'canada_shop: VAC Live неизвестен');
    assert.equal(await foxtrotRow3.locator('.col-vac .badge-danger').count(), 2, 'foxtrot: VAC Live и VAC Ban красные');
    assert.match((await foxtrotRow3.locator('.col-vac .badge-danger').first().innerText()).replace(/\s+/g, ' ').trim(), /VAC Live до 30\.06\.2027/);
    await shot(mainPage, '04b-accounts-vac-all.png');
    // VAC: «Скрыть» убирает колонку целиком.
    await openCustomize('vac');
    await mainPage.click('[data-vac-display="off"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-vac-display="off"]')?.classList.contains('active'), null, { timeout: 5000 });
    await closeCustomize();
    assert.equal(await mainPage.locator('.accounts-table .col-vac').count(), 0, 'колонка VAC скрыта');
    assert.equal((await mainPage.locator('.accounts-table thead').innerText()).includes('VAC'), false, 'заголовок VAC скрыт');
    await openCustomize('vac');
    await mainPage.click('[data-vac-display="live"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-vac-display="live"]')?.classList.contains('active'), null, { timeout: 5000 });
    await closeCustomize();
    // Аватары.
    await openCustomize('general');
    await mainPage.click('[data-display-toggle="showAvatars"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-display-toggle="showAvatars"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 5000 });
    await closeCustomize();
    assert.equal(await mainPage.locator('#accounts-region .acc-cell.no-avatar').count(), 9, 'аватары скрыты');
    assert.equal(await mainPage.locator('#accounts-region .acc-cell .avatar').count(), 0, 'аватарок в строках нет');
    await shot(mainPage, '04c-accounts-no-avatars.png');
    await openCustomize('general');
    await mainPage.click('[data-display-toggle="showAvatars"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-display-toggle="showAvatars"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 5000 });
    await closeCustomize();
    // Логин под ником.
    await openCustomize('general');
    await mainPage.click('[data-display-toggle="showLogin"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-display-toggle="showLogin"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 5000 });
    await closeCustomize();
    assert.equal(await mainPage.locator('#accounts-region .account-row .acc-login').count(), 0, 'логины под ником скрыты');
    await openCustomize('general');
    await mainPage.click('[data-display-toggle="showLogin"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-display-toggle="showLogin"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 5000 });
    await closeCustomize();
    // Компактные строки.
    await openCustomize('general');
    await mainPage.click('[data-display-toggle="compactRows"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-display-toggle="compactRows"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 5000 });
    await closeCustomize();
    assert.equal(await mainPage.locator('#accounts-region .accounts-table.compact').count(), 1, 'компактные строки включены');
    await shot(mainPage, '04d-accounts-compact.png');
    await openCustomize('general');
    await mainPage.click('[data-display-toggle="compactRows"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-display-toggle="compactRows"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 5000 });
    await closeCustomize();
    assert.equal(await mainPage.locator('#accounts-region .accounts-table.compact').count(), 0, 'компактные строки выключены');
    assert.equal(await mainPage.locator('#accounts-region .acc-cell .avatar').count() > 0, true, 'аватары возвращены');

    // Страна в списке: флаг + буквенный код и переключение режимов.
    await openCustomize('columns');
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-column-toggle="country"]')?.classList.contains('on'), null, { timeout: 5000 });
    await closeCustomize();
    const canadaRow4 = mainPage.locator('tr.account-row', { hasText: 'canada_shop' }).first();
    assert.equal(await canadaRow4.locator('.col-country .flag-img').count(), 1, 'флаг страны в списке');
    assert.equal(await canadaRow4.locator('.col-country .flag-img').getAttribute('src'), 'assets/flags/ca.svg');
    assert.equal((await canadaRow4.locator('.col-country .country-code').innerText()).trim(), 'CA', 'буквенный код страны');
    assert.equal(await canadaRow4.locator('.col-country .flag-img').evaluate((img) => img.complete && img.naturalWidth > 0), true, 'SVG-флаг загрузился');
    const flagBtn = canadaRow4.locator('.col-country .flag-btn');
    assert.equal(await flagBtn.count(), 1, 'флаг оформлен как кнопка');
    assert.equal(await flagBtn.evaluate((el) => el.tagName), 'BUTTON');
    assert.match(await flagBtn.getAttribute('title'), /Скопировать код страны: CA/);
    await flagBtn.click();
    await mainPage.waitForSelector('.toast.show', { timeout: 3000 });
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'CA', 'клик по флагу копирует код страны');
    await waitNoToasts(mainPage);
    await shot(mainPage, '04e-accounts-country-flags.png');
    await openCustomize('country');
    await mainPage.click('[data-country-display="code"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-country-display="code"]')?.classList.contains('active'), null, { timeout: 5000 });
    await closeCustomize();
    assert.equal(await canadaRow4.locator('.col-country .flag-img').count(), 0, 'режим «Код»: без флага');
    assert.equal((await canadaRow4.locator('.col-country .country-code').innerText()).trim(), 'CA');
    await openCustomize('country');
    await mainPage.click('[data-country-display="flag"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-country-display="flag"]')?.classList.contains('active'), null, { timeout: 5000 });
    await closeCustomize();
    assert.equal(await canadaRow4.locator('.col-country .flag-img').count(), 1, 'режим «Флаг»: только флаг');
    assert.equal(await canadaRow4.locator('.col-country .country-code').count(), 0);
    await openCustomize('country');
    await mainPage.click('[data-country-display="name"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-country-display="name"]')?.classList.contains('active'), null, { timeout: 5000 });
    await closeCustomize();
    assert.equal((await canadaRow4.locator('.col-country').innerText()).trim(), 'Canada', 'режим «Название»: полное название');
    await openCustomize('country');
    await mainPage.click('[data-country-display="flag-code"]');
    await mainPage.waitForFunction(() => document.querySelector('[data-country-display="flag-code"]')?.classList.contains('active'), null, { timeout: 5000 });
    await closeCustomize();
    await openCustomize('columns');
    await mainPage.click('[data-column-toggle="country"]');
    await mainPage.waitForFunction(() => !document.querySelector('[data-column-toggle="country"]')?.classList.contains('on'), null, { timeout: 5000 });
    await closeCustomize();
    await gotoSettings();

    // Цвет темы скрыт, пока не включена тема Custom.
    const bgBeforeCustom = await mainPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    assert.equal(bgBeforeCustom, '#f2f4f7');
    assert.equal(await mainPage.locator('#theme-color-picker').count(), 0, 'палитра цвета темы скрыта вне Custom');
    assert.equal(await mainPage.locator('[data-theme-color]').count(), 0, 'пресеты цвета темы скрыты вне Custom');
    assert.equal(await mainPage.locator('[data-theme-color-row]').count(), 0, 'строки «Цвет темы» нет в светлой теме');

    // Тема Custom: четвёртый вариант в выборе темы; при включении появляется цвет темы.
    assert.equal(await mainPage.locator('[data-theme-option]').count(), 4, 'в выборе темы четыре варианта');
    assert.deepEqual((await mainPage.locator('.theme-option-name').allInnerTexts()).map((s) => s.trim()), ['Светлая', 'Тёмная', 'Системная', 'Custom']);
    await mainPage.click('[data-theme-option="custom"]');
    await mainPage.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.style.getPropertyValue('--bg') !== '', null, { timeout: 6000 });
    assert.equal(await mainPage.locator('[data-theme-option="custom"]').evaluate((el) => el.classList.contains('active')), true, 'активна тема Custom');
    assert.equal(await mainPage.locator('#theme-color-picker').count(), 1, 'в теме Custom появился выбор цвета темы');
    assert.equal(await mainPage.locator('[data-theme-color]').count(), 8, 'восемь пресетов цвета темы');
    assert.equal(await mainPage.locator('[data-theme-color="#3b82f6"]').evaluate((el) => el.classList.contains('active')), true, 'по умолчанию выбран синий цвет темы');
    const customDarkBg = await mainPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    assert.notEqual(customDarkBg, '#0b0e13', 'Custom перекрашивает фон');
    await shot(mainPage, '11c-settings-custom-theme.png');
    // Пресет цвета меняет палитру Custom (тёмный оттенок → тёмная тема).
    await mainPage.click('[data-theme-color="#10b981"]');
    await mainPage.waitForFunction((prev) => {
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      return bg !== prev && document.documentElement.dataset.theme === 'dark';
    }, customDarkBg, { timeout: 6000 });
    const customGreenBg = await mainPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    assert.notEqual(customGreenBg, customDarkBg, 'смена цвета меняет палитру Custom');
    // Свой цвет через собственный color picker: светлый оттенок → светлая палитра Custom.
    await mainPage.click('#theme-color-picker');
    await mainPage.waitForSelector('.cp-pop', { timeout: 3000 });
    assert.equal(await mainPage.locator('input[type="color"]').count(), 0, 'нативный color input не используется');
    await mainPage.fill('.cp-pop [data-cp-hex]', 'FDE68A');
    await mainPage.dispatchEvent('.cp-pop [data-cp-hex]', 'change');
    await mainPage.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 6000 });
    await mainPage.click('.cp-pop [data-cp-close]');
    await mainPage.waitForSelector('.cp-pop', { state: 'detached', timeout: 3000 });
    await mainPage.waitForFunction(() => document.querySelector('[data-theme-color-code]')?.textContent.trim() === '#FDE68A', null, { timeout: 6000 });
    assert.equal(await mainPage.evaluate(() => document.documentElement.style.getPropertyValue('--surface') !== ''), true, 'поверхности пересчитаны под цвет темы');
    await shot(mainPage, '11d-settings-custom-theme-light.png');
    // Возвращаем светлую тему: выбор цвета темы скрывается, палитра снова стандартная.
    await mainPage.click('[data-theme-option="light"]');
    await mainPage.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.style.getPropertyValue('--bg') === '', null, { timeout: 6000 });
    assert.equal(await mainPage.locator('#theme-color-picker').count(), 0, 'в светлой теме цвет темы скрыт');
    assert.equal(await mainPage.locator('[data-theme-color-row]').count(), 0, 'строка «Цвет темы» скрылась');
    assert.equal(await mainPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()), '#f2f4f7', 'после Custom возвращена стандартная палитра');

    // Акцентный цвет: пресет и свой цвет.
    const accentBefore = await mainPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    assert.equal(accentBefore, '#f48120');
    await mainPage.click('[data-accent-preset="#7c5cf0"]');
    await mainPage.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#7c5cf0', null, { timeout: 5000 });
    await mainPage.click('#accent-picker');
    await mainPage.waitForSelector('.cp-pop', { timeout: 3000 });
    await mainPage.fill('.cp-pop [data-cp-hex]', '0EA5E9');
    await mainPage.dispatchEvent('.cp-pop [data-cp-hex]', 'change');
    await mainPage.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#0ea5e9', null, { timeout: 5000 });
    await mainPage.click('.cp-pop [data-cp-close]');
    await mainPage.waitForSelector('.cp-pop', { state: 'detached', timeout: 3000 });
    // Возвращаем фирменный оранжевый.
    await mainPage.click('[data-accent-preset="#f48120"]');
    await mainPage.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#f48120', null, { timeout: 5000 });

    // Тёмная тема + фиолетовый акцент для скриншотов.
    await mainPage.click('[data-accent-preset="#7c5cf0"]');
    await mainPage.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#7c5cf0', null, { timeout: 5000 });
    await mainPage.click('[data-theme-option="dark"]');
    await mainPage.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
    await shot(mainPage, '11-settings-dark.png');
    assert.equal(await mainPage.locator('#theme-color-picker').count(), 0, 'в тёмной теме цвет темы скрыт — он только в Custom');
    assert.equal(await mainPage.evaluate(() => document.documentElement.style.getPropertyValue('--bg')), '', 'тёмная тема без пользовательского цвета');

    // Английский язык.
    await mainPage.click('[data-language="en"]');
    await mainPage.waitForFunction(() => document.querySelector('.page-title')?.textContent === 'Settings', null, { timeout: 6000 });
    const enText = await mainPage.locator('body').innerText();
    for (const expected of ['Settings', 'Appearance', 'Language', 'Accent color', 'Accounts', 'Import', 'Window & tray', 'Danger zone', 'Delete all accounts']) {
      assert.ok(enText.includes(expected), `английский интерфейс: нет «${expected}»`);
    }
    for (const russian of ['Настройки', 'Внешний вид', 'Аккаунты', 'Импорт', 'Окно и трей', 'Опасная зона']) {
      assert.equal(enText.includes(russian), false, `в английском интерфейсе не должно быть «${russian}»`);
    }
    assert.match(await mainPage.locator('#title-steam-text').innerText(), /Steam:/);
    assert.equal(await mainPage.locator('.sidebar-card').innerText().then((text) => text.includes('Secure storage')), true);
    await shot(mainPage, '12-settings-en-dark.png');
    await mainPage.click('[data-language="ru"]');
    await mainPage.waitForFunction(() => document.querySelector('.page-title')?.textContent === 'Настройки', null, { timeout: 6000 });

    // Карточка «Защищённое хранилище»: крестик и возврат через настройки.
    await mainPage.click('.nav-item[data-route="accounts"]');
    await mainPage.waitForSelector('#accounts-region tr.account-row', { timeout: 6000 });
    await mainPage.waitForTimeout(300);
    await shot(mainPage, '13-accounts-dark.png');
    await mainPage.click('.sidebar-card-close');
    await mainPage.waitForFunction(() => document.querySelector('#security-card')?.classList.contains('hidden'), null, { timeout: 4000 });
    await mainPage.click('.nav-item[data-route="settings"]');
    await mainPage.waitForSelector('[data-setting="hideSecurityCard"]', { timeout: 5000 });
    assert.equal(await mainPage.locator('[data-setting="hideSecurityCard"]').evaluate((el) => el.classList.contains('on')), false);
    await mainPage.click('[data-setting="hideSecurityCard"]');
    await mainPage.waitForFunction(() => !document.querySelector('#security-card')?.classList.contains('hidden'), null, { timeout: 5000 });
    await mainPage.click('.nav-item[data-route="accounts"]');
    await mainPage.waitForSelector('#accounts-region tr.account-row', { timeout: 6000 });

    // Детали в тёмной теме.
    await canadaRow.locator('.acc-name').click();
    await mainPage.waitForSelector('.drawer .drawer-hero', { timeout: 6000 });
    await mainPage.waitForFunction(() => /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/.test(document.querySelector('.drawer .guard-code')?.textContent.trim() || ''), null, { timeout: 6000 });
    await shot(mainPage, '14-account-detail-dark.png');
    await mainPage.click('.drawer [data-drawer-close]');
    await mainPage.waitForSelector('.drawer', { state: 'detached', timeout: 5000 });

    console.log('10. Command palette');
    await mainPage.keyboard.press('Control+K');
    await mainPage.waitForSelector('.palette', { timeout: 4000 });
    const paletteEmptyText = await mainPage.locator('#palette-list').innerText();
    assert.equal(/Запустить Steam|Открыть Steam/.test(paletteEmptyText), false, 'в палитре нет запуска Steam');
    await mainPage.fill('#palette-input', 'canada');
    await mainPage.waitForFunction(() => /canada_shop/.test(document.querySelector('#palette-list')?.textContent || ''), null, { timeout: 4000 });
    await shot(mainPage, '15-palette-dark.png');
    await mainPage.keyboard.press('Enter');
    await mainPage.waitForSelector('.drawer .drawer-hero', { timeout: 5000 });
    assert.match(await mainPage.locator('.drawer-name').innerText(), /canada_shop/);
    await mainPage.keyboard.press('Escape');
    await mainPage.waitForSelector('.drawer', { state: 'detached', timeout: 4000 });

    console.log('11. Кастомный трей');
    const trayPage = await pageWithUrl('tray.html');
    attachLogs(trayPage, 'tray');
    await app.evaluate(() => { global.__steamSwitcherTest.showTray(); });
    await trayPage.waitForTimeout(700);
    await trayPage.waitForSelector('.tray-row', { timeout: 6000 });
    assert.equal(await trayPage.locator('.tray-row').count(), 5, 'лимит трея по умолчанию — 5');
    await trayPage.waitForFunction(() => /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/.test(document.querySelector('.tray-guard-code')?.textContent.trim() || ''), null, { timeout: 6000 });
    assert.equal(await trayPage.locator('.tray-guard-progress span').evaluate((el) => parseFloat(getComputedStyle(el).width) > 0), true);
    // Guard в трее — тот же вид, что в карточке аккаунта: код, кнопка копирования, полоса.
    assert.equal(await trayPage.locator('.tray-guard.guard-mini .guard-mini-main .guard-code.tray-guard-code').count(), 1, 'Guard в трее как в карточке');
    assert.equal(await trayPage.locator('.tray-guard .guard-copy-icon').count(), 1, 'иконка копирования кода в трее');
    assert.equal(await trayPage.locator('.tray-guard-label').count(), 0, 'подпись STEAM GUARD в трее убрана');
    assert.equal(await trayPage.locator('.tray-body').innerText().then((text) => text.includes('@')), false);
    await trayPage.screenshot({ path: path.join(SHOTS, '16-tray-dark.png'), timeout: 20000 });
    console.log('  shot 16-tray-dark.png');
    // Переключение из трея на первый доступный аккаунт (не текущий).
    const traySwitchBtn = trayPage.locator('.tray-row-btn:not(.current)').first();
    const trayTargetSub = await traySwitchBtn.locator('xpath=ancestor::div[contains(@class,"tray-row")]').locator('.tray-row-sub span').first().innerText();
    await traySwitchBtn.click();
    await trayPage.waitForFunction(() => {
      const st = document.querySelector('#tray-status');
      return st && !st.classList.contains('hidden') && st.classList.contains('success');
    }, null, { timeout: 25000 });
    await trayPage.waitForFunction(() => /Steam Guard:|Аккаунт переключён|Steam запущен/.test(document.querySelector('#tray-status')?.textContent || ''), null, { timeout: 5000 });
    const usersAfterTray = fs.readFileSync(loginUsersFile, 'utf8');
    assert.match(usersAfterTray, new RegExp(`"AccountName"\\s+"${trayTargetSub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    await trayPage.screenshot({ path: path.join(SHOTS, '17-tray-switched-dark.png'), timeout: 20000 });
    console.log('  shot 17-tray-switched-dark.png');
    await trayPage.locator('[data-tray-action="hide"]').click();
    await app.evaluate(() => { global.__steamSwitcherTest.showMain('accounts'); });
    await mainPage.bringToFront();
    await mainPage.waitForTimeout(500);

    // Возвращаем светлую тему и оранжевый акцент.
    await mainPage.click('.nav-item[data-route="settings"]');
    await mainPage.waitForSelector('[data-theme-option="light"]', { timeout: 5000 });
    await mainPage.click('[data-theme-option="light"]');
    await mainPage.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
    await mainPage.click('[data-accent-preset="#f48120"]');
    await mainPage.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#f48120', null, { timeout: 5000 });

    // Трей в светлой теме: карточка текущего аккаунта плоская, без тёмного градиента, в цветах темы.
    await app.evaluate(() => { global.__steamSwitcherTest.showTray(); });
    await trayPage.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 6000 });
    await trayPage.waitForTimeout(500);
    const lightTray = await trayPage.evaluate(() => {
      const card = document.querySelector('.tray-current');
      const name = document.querySelector('.tray-current-name');
      const guard = document.querySelector('.tray-guard');
      const avg = (value) => {
        const rgb = String(value).match(/\d+/g)?.map(Number) || [0, 0, 0];
        return (rgb[0] + rgb[1] + rgb[2]) / 3;
      };
      const cs = getComputedStyle(card);
      return {
        bgImage: cs.backgroundImage,
        bg: cs.backgroundColor,
        bgLum: avg(cs.backgroundColor),
        boxShadow: cs.boxShadow,
        textLum: avg(getComputedStyle(name).color),
        guardBgImage: guard ? getComputedStyle(guard).backgroundImage : 'none',
        guardBgLum: guard ? avg(getComputedStyle(guard).backgroundColor) : 255,
      };
    });
    assert.equal(lightTray.bgImage, 'none', 'карточка текущего аккаунта в трее без градиента');
    assert.ok(lightTray.bgLum > 200, `карточка в трее светлая: ${lightTray.bg}`);
    assert.equal(lightTray.boxShadow, 'none', 'плоская карточка без тени');
    assert.ok(lightTray.textLum < 120, 'текст в трее тёмный в светлой теме');
    assert.equal(lightTray.guardBgImage, 'none', 'Guard в трее плоский');
    assert.ok(lightTray.guardBgLum > 200, 'Guard в трее светлый в светлой теме');
    await trayPage.screenshot({ path: path.join(SHOTS, '16b-tray-light.png'), timeout: 20000 });
    console.log('  shot 16b-tray-light.png');
    await trayPage.locator('[data-tray-action="hide"]').click();
    await mainPage.bringToFront();
    await mainPage.waitForTimeout(400);
    await mainPage.click('.nav-item[data-route="accounts"]');
    await mainPage.waitForSelector('#accounts-region tr.account-row', { timeout: 6000 });

    console.log('12. Загрузка .maFile для epsilon');
    await mainPage.locator('tr.account-row', { hasText: 'epsilon' }).first().locator('.acc-name').click();
    await mainPage.waitForSelector('.drawer .guard-none [data-drawer-action="load-mafile"]', { timeout: 6000 });
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, fixtures.epsilonMaFile);
    await mainPage.click('.drawer [data-drawer-action="load-mafile"]');
    await mainPage.waitForFunction(() => /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/.test(document.querySelector('.drawer .guard-code')?.textContent.trim() || ''), null, { timeout: 8000 });
    assert.equal(await mainPage.locator('.drawer .guard-mini').count(), 1);
    await mainPage.click('.drawer [data-drawer-close]');
    await mainPage.waitForSelector('.drawer', { state: 'detached', timeout: 5000 });
    await waitNoToasts(mainPage);
    await mainPage.waitForTimeout(300);
    await shot(mainPage, '18-accounts-light-final.png');

    console.log('13. Удаление всех аккаунтов из настроек');
    await mainPage.click('.nav-item[data-route="settings"]');
    await mainPage.waitForSelector('[data-settings-action="clear-all"]', { timeout: 5000 });
    await mainPage.click('[data-settings-action="clear-all"]');
    await mainPage.waitForSelector('.confirm-body', { timeout: 4000 });
    assert.equal(await mainPage.locator('.confirm-title').innerText(), 'Удалить все аккаунты?');
    assert.match(await mainPage.locator('.confirm-text').innerText(), /Будут удалены все 9 аккаунтов/);
    await shot(mainPage, '19-delete-all-confirm.png');
    await mainPage.click('[data-confirm-action="ok"]');
    await mainPage.waitForSelector('.confirm-body', { state: 'detached', timeout: 8000 });
    await mainPage.waitForFunction(() => !document.querySelector('[data-settings-action="clear-all"]') || document.querySelector('[data-settings-action="clear-all"]').disabled, null, { timeout: 6000 });
    await mainPage.click('.nav-item[data-route="accounts"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#accounts-region tr.account-row').length === 0 && /Пока нет аккаунтов/.test(document.querySelector('#accounts-region')?.textContent || ''), null, { timeout: 6000 });
    assert.equal(await mainPage.locator('#nav-count').innerText(), '0');

    console.log('14. Автообновление: mock GitHub Releases, прогресс, отмена, пропуск и ошибка digest');
    const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const mock = await startMockUpdateServer();
    mockUpdateServer = mock.server;
    const setFeed = async (feed) => {
      await mainPage.evaluate((value) => window.switcher.app.updateSettings({ updateFeed: value }), feed);
      await mainPage.waitForTimeout(140);
    };
    const updatesDir = path.join(fixtures.userData, 'updates');
    const mockAssetFile = path.join(updatesDir, 'Steam-Switcher-9.9.9-portable-x64.exe');
    fs.rmSync(updatesDir, { recursive: true, force: true });
    await setFeed(`${mock.base}/latest`);
    await mainPage.click('.nav-item[data-route="settings"]');
    await mainPage.waitForSelector('#settings-updates-card', { timeout: 6000 });
    const updCardText = await mainPage.locator('#settings-updates-card').innerText();
    assert.match(updCardText, /(^|\n)Обновления(\n|$)/, 'карточка «Обновления» в настройках');
    assert.ok(updCardText.includes(`v${pkgVersion}`), 'текущая версия в карточке обновлений');
    assert.match(updCardText, /Запуск из исходников/, 'тип установки — dev');
    assert.match(updCardText, /Проверка ещё не выполнялась/, 'начальный статус обновлений');
    assert.equal(await mainPage.locator('#settings-updates-card [data-setting="autoUpdateCheck"]').count(), 1, 'переключатель автообновлений');
    assert.equal(await mainPage.locator('#title-update-pill').evaluate((el) => el.classList.contains('hidden')), true, 'pill скрыт до проверки');

    await mainPage.click('[data-settings-action="check-updates"]');
    await mainPage.waitForFunction(() => {
      const pill = document.getElementById('title-update-pill');
      return pill && !pill.classList.contains('hidden')
        && /Доступно обновление v9\.9\.9/.test(document.getElementById('title-update-text')?.textContent || '');
    }, null, { timeout: 15000 });
    await mainPage.waitForSelector('#settings-updates-card .update-settings-line.is-ready', { timeout: 5000 });
    assert.match(await mainPage.locator('#settings-updates-card').innerText(), /Доступно обновление v9\.9\.9/);
    assert.equal(await mainPage.locator('#settings-updates-card [data-settings-action="open-update"]').count(), 1);
    assert.equal(await mainPage.locator('#settings-updates-card [data-settings-action="open-updates-folder"]').count(), 1);
    await shot(mainPage, '20-settings-update-available.png');

    await mainPage.click('#title-update-pill');
    await mainPage.waitForSelector('.update-modal[data-update-status="available"]', { timeout: 5000 });
    const updateModalText = await mainPage.locator('.update-modal').innerText();
    assert.ok(updateModalText.includes(`v${pkgVersion}`) && updateModalText.includes('v9.9.9'), 'версии в модалке обновления');
    assert.equal(await mainPage.locator('.update-notes h4').first().innerText(), 'Что нового');
    assert.equal(await mainPage.locator('.update-notes h5').first().innerText(), 'Исправления');
    assert.ok(await mainPage.locator('.update-notes li').count() >= 3, 'список изменений отрендерен');
    assert.equal(await mainPage.locator('.update-notes strong').first().innerText(), 'Автообновление');
    assert.equal(await mainPage.locator('.update-notes code').first().innerText(), 'nicks');
    assert.equal(await mainPage.locator('.update-notes a[data-update-link]').first().getAttribute('data-update-link'), 'https://example.com/release');
    assert.match(updateModalText, /Steam-Switcher-9\.9\.9-portable-x64\.exe/);
    assert.equal(await mainPage.locator('.update-modal [data-update-action="skip"]').count(), 1);
    assert.equal(await mainPage.locator('.update-modal [data-update-action="open-release"]').count(), 1);
    assert.equal(await mainPage.locator('.update-modal [data-update-action="download"]').count(), 1);
    await shot(mainPage, '21-update-modal-available.png');

    // Загрузка: прогресс, процент в pill и отмена без ошибки.
    await mainPage.click('.update-modal [data-update-action="download"]');
    await mainPage.waitForSelector('.update-modal[data-update-status="downloading"] .update-progress-bar', { timeout: 8000 });
    await mainPage.waitForFunction(() => parseFloat(document.querySelector('.update-modal [data-update-progress]')?.dataset.percent || '0') >= 12, null, { timeout: 8000 });
    const dlPercent = parseFloat(await mainPage.locator('.update-modal [data-update-progress]').getAttribute('data-percent'));
    assert.ok(dlPercent >= 12 && dlPercent < 100, `процент загрузки растёт: ${dlPercent}`);
    await mainPage.waitForFunction(() => /Загрузка обновления \d+%/.test(document.getElementById('title-update-text')?.textContent || ''), null, { timeout: 4000 });
    assert.equal(await mainPage.locator('.update-modal [data-update-action="cancel"]').count(), 1, 'кнопка отмены загрузки');
    await shot(mainPage, '22-update-downloading.png');
    await mainPage.click('.update-modal [data-update-action="cancel"]');
    await mainPage.waitForSelector('.update-modal[data-update-status="available"]', { timeout: 8000 });
    assert.equal(await mainPage.locator('.update-modal .update-error').count(), 0, 'отмена загрузки без ошибки');
    assert.equal(await mainPage.locator('.update-modal [data-update-action="download"]').count(), 1);
    assert.equal(fs.existsSync(`${mockAssetFile}.part`), false, 'временный .part удалён после отмены');
    assert.equal(fs.existsSync(mockAssetFile), false, 'файл не создан после отмены');
    assert.ok(mock.stats.abortedAssets >= 1, 'сервер зафиксировал прерванную загрузку');

    // Пропуск версии и возврат к обновлению из настроек.
    await mainPage.click('.update-modal [data-update-action="skip"]');
    await mainPage.waitForSelector('.update-modal', { state: 'detached', timeout: 5000 });
    await mainPage.waitForFunction(() => document.getElementById('title-update-pill')?.classList.contains('hidden'), null, { timeout: 5000 });
    await mainPage.waitForSelector('#settings-updates-card .update-skipped-note', { timeout: 5000 });
    assert.match(await mainPage.locator('#settings-updates-card .update-skipped-note').innerText(), /Версия v9\.9\.9 пропущена/);
    assert.equal((await app.evaluate(() => global.__steamSwitcherTest.getUpdaterState())).skipped, true);
    await shot(mainPage, '23-settings-update-skipped.png');
    await mainPage.click('[data-settings-action="unskip-update"]');
    await mainPage.waitForFunction(() => {
      const pill = document.getElementById('title-update-pill');
      return pill && !pill.classList.contains('hidden') && /Доступно обновление v9\.9\.9/.test(document.getElementById('title-update-text')?.textContent || '');
    }, null, { timeout: 6000 });
    await mainPage.waitForFunction(() => !document.querySelector('#settings-updates-card .update-skipped-note'), null, { timeout: 5000 });
    assert.equal((await app.evaluate(() => global.__steamSwitcherTest.getUpdaterState())).skipped, false);

    // Полная загрузка и проверка sha256.
    await mainPage.click('#title-update-pill');
    await mainPage.waitForSelector('.update-modal[data-update-status="available"]', { timeout: 5000 });
    await mainPage.click('.update-modal [data-update-action="download"]');
    await mainPage.waitForSelector('.update-modal[data-update-status="downloaded"]', { timeout: 30000 });
    await mainPage.waitForFunction(() => /Обновление v9\.9\.9 готово/.test(document.getElementById('title-update-text')?.textContent || ''), null, { timeout: 5000 });
    assert.equal(await mainPage.locator('.update-modal .update-progress-bar.done').count(), 1, 'прогресс завершён');
    assert.equal(await mainPage.locator('.update-modal [data-update-action="install"]').count(), 0, 'в dev-сборке автоустановка не предлагается');
    assert.match(await mainPage.locator('.update-modal [data-update-action="open-release"]').innerText(), /Скачать вручную на GitHub/);
    assert.equal(await mainPage.locator('.update-modal [data-update-action="open-folder"]').count(), 1);
    assert.equal(fs.existsSync(`${mockAssetFile}.part`), false, '.part переименован');
    assert.equal(fs.statSync(mockAssetFile).size, mock.payload.length, 'размер скачанного файла');
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(mockAssetFile)).digest('hex'), mock.sha256, 'sha256 скачанного файла');
    const downloadedState = await app.evaluate(() => global.__steamSwitcherTest.getUpdaterState());
    assert.equal(downloadedState.status, 'downloaded');
    assert.equal(downloadedState.downloadPath, mockAssetFile);
    assert.equal(downloadedState.canAutoInstall, false);
    assert.equal(downloadedState.kind, 'dev');
    assert.ok(mock.stats.completedAssets >= 1, 'сервер отдал файл целиком');
    await shot(mainPage, '24-update-downloaded.png');

    const installError = await mainPage.evaluate(async () => {
      try { await window.switcher.updates.install(); return ''; } catch (err) { return String(err && err.message ? err.message : err); }
    });
    assert.match(installError, /Автоустановка недоступна/, 'dev-сборка не устанавливает обновление сама');
    assert.equal((await app.evaluate(() => global.__steamSwitcherTest.getUpdaterState())).status, 'downloaded', 'статус остался downloaded');

    await mainPage.keyboard.press('Escape');
    await mainPage.waitForSelector('.update-modal', { state: 'detached', timeout: 5000 });

    // Повреждённый файл: несовпадение контрольной суммы.
    await setFeed(`${mock.base}/latest-bad`);
    await mainPage.click('[data-settings-action="check-updates"]');
    await mainPage.waitForFunction(() => {
      const pill = document.getElementById('title-update-pill');
      return pill && !pill.classList.contains('hidden') && /Доступно обновление v9\.9\.9/.test(document.getElementById('title-update-text')?.textContent || '');
    }, null, { timeout: 15000 });
    await mainPage.click('#title-update-pill');
    await mainPage.waitForSelector('.update-modal[data-update-status="available"]', { timeout: 5000 });
    await mainPage.click('.update-modal [data-update-action="download"]');
    await mainPage.waitForSelector('.update-modal[data-update-status="available"] .update-error', { timeout: 30000 });
    const digestError = await mainPage.locator('.update-modal .update-error').innerText();
    assert.match(digestError, /контрольная сумма/, 'ошибка контрольной суммы показана');
    const badState = await app.evaluate(() => global.__steamSwitcherTest.getUpdaterState());
    assert.equal(badState.status, 'available');
    assert.equal(badState.errorCode, 'DIGEST_MISMATCH');
    assert.equal(fs.existsSync(`${mockAssetFile}.part`), false, '.part удалён после ошибки digest');
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(mockAssetFile)).digest('hex'), mock.sha256, 'прежний файл не повреждён');
    await shot(mainPage, '25-update-digest-error.png');
    await mainPage.click('.update-modal .modal-close');
    await mainPage.waitForSelector('.update-modal', { state: 'detached', timeout: 5000 });
    await waitNoToasts(mainPage);

    // Возвращаем ленту в off (как в остальных e2e-сценариях).
    await setFeed('');
    await mainPage.waitForFunction(() => {
      const pill = document.getElementById('title-update-pill');
      return pill && pill.classList.contains('hidden');
    }, null, { timeout: 5000 });
    await mainPage.waitForFunction(() => /Проверка ещё не выполнялась/.test(document.getElementById('settings-updates-card')?.textContent || ''), null, { timeout: 5000 });

    console.log('15. Ник-генератор: папка аватарок, вайбы, стиль, избранное и пагинация');
    const nicksDir = path.join(OUT, 'e2e-nicks');
    fs.rmSync(nicksDir, { recursive: true, force: true });
    writeAvatarFixtures(nicksDir);
    assert.equal(fs.readdirSync(nicksDir).filter((name) => name.endsWith('.png')).length, 30, '30 фикстур-аватарок');
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    }, nicksDir);
    await mainPage.click('.nav-item[data-route="nicks"]');
    await mainPage.waitForSelector('.nicks-empty', { timeout: 6000 });
    assert.equal(await mainPage.locator('.page-title').innerText(), 'Ник-генератор');
    assert.equal(await mainPage.locator('.nav-item[data-route="nicks"].active').count(), 1, 'пункт навигации активен');
    assert.equal(await mainPage.locator('.nicks-empty [data-nicks-action="choose-folder"]').count(), 1);
    assert.equal(await mainPage.locator('#settings-updates-card').count(), 0);
    await shot(mainPage, '26-nicks-empty.png');

    await mainPage.click('.nicks-empty [data-nicks-action="choose-folder"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#nicks-grid .nick-card').length > 0, null, { timeout: 60000 });
    await mainPage.waitForFunction(() => !document.querySelector('[data-nicks-progress]') && document.querySelectorAll('#nicks-grid .nick-card').length === 24 && !!document.querySelector('[data-nicks-action="load-more"]'), null, { timeout: 60000 });
    const nicksStatsText = await mainPage.locator('.nicks-folder-stats').innerText();
    assert.match(nicksStatsText, /30 аватарок/, 'счётчик аватарок');
    assert.equal(await mainPage.locator('.nicks-folder-path').innerText(), nicksDir);
    assert.match(await mainPage.locator('.nicks-folder-stats').innerText(), /вайб/, 'счётчик вайбов');
    assert.equal(await mainPage.locator('#nicks-grid .nick-card').count(), 24, 'на первой странице 24 карточки');
    assert.match(await mainPage.locator('#nicks-more').innerText(), /Показать ещё\s*6/, 'кнопка «Показать ещё» с остатком');
    // Миниатюры ленивые: сначала проверяем верхний ряд, затем прокручиваем сетку до конца.
    await mainPage.waitForFunction(() => {
      const imgs = Array.from(document.querySelectorAll('#nicks-grid .nick-thumb'));
      return imgs.length === 24 && imgs.slice(0, 6).every((img) => img.complete && img.naturalWidth === 160);
    }, null, { timeout: 10000 });
    assert.equal(await mainPage.evaluate(() => Array.from(document.querySelectorAll('#nicks-grid .nick-thumb')).every((img) => /^app:\/\/nicks\/[a-f0-9]+\.jpg$/.test(img.getAttribute('src') || ''))), true, 'у всех миниатюр адреса app://nicks');
    await mainPage.locator('#nicks-grid .nick-card').last().scrollIntoViewIfNeeded();
    await mainPage.waitForFunction(() => {
      const imgs = Array.from(document.querySelectorAll('#nicks-grid .nick-thumb'));
      return imgs.length === 24 && imgs.every((img) => img.complete && img.naturalWidth === 160);
    }, null, { timeout: 10000 });
    await mainPage.locator('.page-head').scrollIntoViewIfNeeded();
    const gridNicks = await mainPage.evaluate(() => {
      const all = [];
      let minPerCard = Infinity;
      for (const card of document.querySelectorAll('#nicks-grid .nick-card')) {
        const texts = Array.from(card.querySelectorAll('.nick-text')).map((el) => el.textContent);
        minPerCard = Math.min(minPerCard, texts.length);
        all.push(...texts);
      }
      return { unique: Array.from(new Set(all)), minPerCard };
    });
    assert.ok(gridNicks.minPerCard >= 3, `в каждой карточке есть ники: ${gridNicks.minPerCard}`);
    assert.ok(gridNicks.unique.length >= 96, `уникальных ников достаточно: ${gridNicks.unique.length}`);
    assert.equal(gridNicks.unique.every((nick) => nick.length > 0 && nick.length <= 24), true, 'длина ников ≤ 24 символов');
    assert.equal(gridNicks.unique.every((nick) => Buffer.byteLength(nick, 'utf8') <= 32), true, 'длина ников ≤ 32 байт UTF-8');
    assert.ok(await mainPage.locator('.nicks-chip[data-nicks-vibe]').count() >= 4, 'чипы вайбов с количеством');
    assert.match((await mainPage.locator('.nicks-chip.active').innerText()).replace(/\s+/g, ' '), /Все\s*30/);
    assert.equal(await mainPage.locator('#nicks-grid [data-nicks-action="reroll-item"]').count(), 24, 'кнопка «Ещё варианты» на карточках');
    assert.equal(await mainPage.locator('#nicks-style #nicks-profile').count(), 1, 'поле «Твой стиль»');
    assert.equal(await mainPage.locator('#nicks-head-actions [data-nicks-action="refresh"]').count(), 1);
    assert.equal(await mainPage.locator('#nicks-head-actions [data-nicks-action="choose-folder"]').count(), 1);
    await shot(mainPage, '27-nicks-grid.png');

    const cardOrder = () => mainPage.evaluate(() => Array.from(document.querySelectorAll('#nicks-grid .nick-card')).map((el) => el.dataset.nickCard));
    const nameOrder = await cardOrder();

    // Поиск по имени файла.
    await mainPage.fill('#nicks-search', 'zzz');
    await mainPage.waitForFunction(() => document.querySelectorAll('#nicks-grid .nick-card').length === 1 && (document.querySelector('#nicks-grid .nick-card')?.dataset.nickCard || '').includes('zzz-special'), null, { timeout: 8000 });
    assert.equal(await mainPage.locator('#nicks-grid .nick-card-name').innerText(), 'zzz-special.png');
    await mainPage.fill('#nicks-search', '');
    await mainPage.waitForFunction((first) => {
      const order = Array.from(document.querySelectorAll('#nicks-grid .nick-card')).map((el) => el.dataset.nickCard);
      return order.length === 24 && order.join('|') === first;
    }, nameOrder.join('|'), { timeout: 8000 });

    // Фильтр по вайбу.
    const vibeChips = await mainPage.evaluate(() => Array.from(document.querySelectorAll('.nicks-chip[data-nicks-vibe]'))
      .filter((el) => el.dataset.nicksVibe)
      .map((el) => ({ id: el.dataset.nicksVibe, count: Number(el.querySelector('.nicks-chip-count')?.textContent || 0) }))
      .filter((chip) => chip.count > 0 && chip.count < 30));
    assert.ok(vibeChips.length >= 2, 'несколько вайбов с разными счётчиками');
    const pickedVibe = vibeChips.reduce((best, item) => (item.count < best.count ? item : best), vibeChips[0]);
    await mainPage.click(`.nicks-chip[data-nicks-vibe="${pickedVibe.id}"]`);
    await mainPage.waitForFunction((chip) => {
      const cards = Array.from(document.querySelectorAll('#nicks-grid .nick-card'));
      const active = document.querySelector('.nicks-chip.active');
      return cards.length === chip.count && active?.dataset.nicksVibe === chip.id && cards.every((card) => card.querySelector(`.vibe-${chip.id}`));
    }, pickedVibe, { timeout: 8000 });
    await mainPage.click('.nicks-chip[data-nicks-vibe=""]');
    await mainPage.waitForFunction((first) => {
      const order = Array.from(document.querySelectorAll('#nicks-grid .nick-card')).map((el) => el.dataset.nickCard);
      return order.length === 24 && order.join('|') === first && !!document.querySelector('[data-nicks-action="load-more"]');
    }, nameOrder.join('|'), { timeout: 8000 });

    // Случайная сортировка и перемешивание ников.
    await mainPage.click('[data-nicks-sort="random"]');
    let randomOrder = await cardOrder();
    let shuffleAttempts = 0;
    while (randomOrder.join('|') === nameOrder.join('|') && shuffleAttempts < 4) {
      await mainPage.click('[data-nicks-action="reroll"]');
      await mainPage.waitForTimeout(350);
      randomOrder = await cardOrder();
      shuffleAttempts += 1;
    }
    assert.equal(randomOrder.length, 24, 'случайная сортировка сохраняет размер страницы');
    assert.notEqual(randomOrder.join('|'), nameOrder.join('|'), 'порядок карточек изменился');
    assert.equal(new Set(randomOrder).size, 24, 'в случайной выдаче нет дублей');
    assert.equal(randomOrder.every((rel) => fs.existsSync(path.join(nicksDir, rel))), true, 'случайная выдача состоит из файлов папки');
    await mainPage.click('[data-nicks-sort="name"]');
    await mainPage.waitForFunction((first) => Array.from(document.querySelectorAll('#nicks-grid .nick-card')).map((el) => el.dataset.nickCard).join('|') === first, nameOrder.join('|'), { timeout: 8000 });

    // «Ещё варианты» для одной карточки.
    const firstCard = mainPage.locator('#nicks-grid .nick-card').first();
    const nicksBefore = await firstCard.locator('.nick-text').allInnerTexts();
    await firstCard.locator('[data-nicks-action="reroll-item"]').click();
    await mainPage.waitForFunction((before) => {
      const card = document.querySelector('#nicks-grid .nick-card');
      const now = Array.from(card.querySelectorAll('.nick-text')).map((el) => el.textContent);
      return now.join('|') !== before;
    }, nicksBefore.join('|'), { timeout: 8000 });

    // Копирование ника в буфер обмена.
    await mainPage.waitForTimeout(450);
    const nickToCopy = await mainPage.locator('#nicks-grid .nick-card .nick-text').first().innerText();
    await mainPage.locator('#nicks-grid .nick-card .nick-copy').first().click();
    await mainPage.waitForFunction((nick) => Array.from(document.querySelectorAll('.toast')).some((t) => t.textContent.includes(`Ник скопирован: ${nick}`)), nickToCopy, { timeout: 5000 });
    const copiedNickText = await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.equal(copiedNickText, nickToCopy, 'ник скопирован в буфер обмена');
    await waitNoToasts(mainPage);

    // Избранное.
    const favRow = mainPage.locator('#nicks-grid .nick-card').first().locator('.nick-row').first();
    const favNick = await favRow.locator('.nick-text').innerText();
    await favRow.locator('.nick-fav').click();
    await mainPage.waitForSelector('.nicks-favorites .nicks-fav-item', { timeout: 5000 });
    assert.equal(await mainPage.locator('.nicks-favorites .nicks-fav-copy').first().innerText(), favNick);
    assert.equal(await mainPage.locator('.nicks-favorites .nicks-section-count').innerText(), '1');
    assert.equal(await mainPage.locator('#nicks-grid .nick-card').first().locator('.nick-row').first().locator('.nick-fav.active').count(), 1, 'звезда активна');
    await waitNoToasts(mainPage);
    await mainPage.click('.nicks-favorites .nicks-fav-copy');
    await mainPage.waitForFunction((nick) => Array.from(document.querySelectorAll('.toast')).some((t) => t.textContent.includes(`Ник скопирован: ${nick}`)), favNick, { timeout: 5000 });
    await waitNoToasts(mainPage);

    // Свой стиль ников.
    const beforeProfile = await mainPage.evaluate(() => Array.from(document.querySelectorAll('#nicks-grid .nick-card')).map((card) => Array.from(card.querySelectorAll('.nick-text')).map((el) => el.textContent).join('|')).join('\n'));
    await mainPage.fill('#nicks-profile', '2ch, милый кот, gl0wrm, xX_dark_Xx, ネコ');
    assert.equal(await mainPage.locator('#nicks-style [data-nicks-action="save-profile"]').isEnabled(), true, 'кнопка сохранения стиля активна');
    await mainPage.click('#nicks-style [data-nicks-action="save-profile"]');
    await mainPage.waitForFunction(() => Array.from(document.querySelectorAll('.toast')).some((t) => t.textContent.includes('Стиль ников сохранён')), null, { timeout: 10000 });
    const savedProfile = await mainPage.evaluate(() => window.switcher.app.updateSettings({}).then((res) => res.settings.nickProfile));
    assert.deepEqual(savedProfile, ['2ch', 'милый кот', 'gl0wrm', 'xX_dark_Xx', 'ネコ'], 'профиль ников сохранён');
    await mainPage.waitForFunction(() => document.querySelectorAll('#nicks-grid .nick-card').length === 24, null, { timeout: 10000 });
    const afterProfile = await mainPage.evaluate(() => Array.from(document.querySelectorAll('#nicks-grid .nick-card')).map((card) => Array.from(card.querySelectorAll('.nick-text')).map((el) => el.textContent).join('|')).join('\n'));
    assert.notEqual(afterProfile, beforeProfile, 'ники пересчитаны под стиль пользователя');
    await waitNoToasts(mainPage);
    await shot(mainPage, '28-nicks-profile-saved.png');

    // «Показать ещё» — догрузка оставшихся карточек.
    await mainPage.click('[data-nicks-action="load-more"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#nicks-grid .nick-card').length === 30, null, { timeout: 8000 });
    assert.equal(await mainPage.locator('#nicks-more .nicks-end').innerText(), 'Показано 30 из 30');
    assert.equal(await mainPage.locator('[data-nicks-action="load-more"]').count(), 0);

    // Пустой результат поиска и сброс фильтров.
    await mainPage.fill('#nicks-search', 'нетакогофайла-zzz');
    await mainPage.waitForSelector('.nicks-state-card', { timeout: 8000 });
    assert.match(await mainPage.locator('.nicks-state-card').innerText(), /Ничего не найдено/);
    await shot(mainPage, '29-nicks-search-empty.png');
    await mainPage.click('.nicks-state-card [data-nicks-action="reset-filters"]');
    await mainPage.waitForFunction(() => document.querySelectorAll('#nicks-grid .nick-card').length === 24, null, { timeout: 8000 });
    assert.equal(await mainPage.inputValue('#nicks-search'), '', 'поиск очищен');

    // Убираем из избранного и очищаем свой стиль.
    await mainPage.click('.nicks-favorites .nicks-fav-remove');
    await mainPage.waitForFunction(() => !document.querySelector('.nicks-favorites'), null, { timeout: 5000 });
    assert.equal(await mainPage.locator('#nicks-grid .nick-fav.active').count(), 0, 'в избранном пусто');
    const favStored = await mainPage.evaluate(() => window.switcher.app.updateSettings({}).then((res) => res.settings.nickFavorites));
    assert.deepEqual(favStored, [], 'избранное очищено в настройках');
    await mainPage.fill('#nicks-profile', '');
    await mainPage.click('#nicks-style [data-nicks-action="save-profile"]');
    await mainPage.waitForFunction(() => Array.from(document.querySelectorAll('.toast')).some((t) => t.textContent.includes('Стиль ников сохранён')), null, { timeout: 10000 });
    const clearedProfile = await mainPage.evaluate(() => window.switcher.app.updateSettings({}).then((res) => res.settings.nickProfile));
    assert.deepEqual(clearedProfile, [], 'пустой профиль сохранён');
    await waitNoToasts(mainPage);

    // Пересканирование папки.
    await mainPage.click('#nicks-head-actions [data-nicks-action="refresh"]');
    await mainPage.waitForFunction(() => Array.from(document.querySelectorAll('.toast')).some((t) => t.textContent.includes('Папка пересканирована')), null, { timeout: 15000 });
    await mainPage.waitForFunction(() => !document.querySelector('[data-nicks-progress]') && document.querySelectorAll('#nicks-grid .nick-card').length === 24, null, { timeout: 30000 });
    await waitNoToasts(mainPage);

    // Английская локализация новых экранов.
    await mainPage.click('.nav-item[data-route="settings"]');
    await mainPage.waitForSelector('#settings-updates-card', { timeout: 5000 });
    await mainPage.click('[data-language="en"]');
    await mainPage.waitForFunction(() => document.querySelector('#settings-updates-card .settings-card-title')?.textContent === 'Updates', null, { timeout: 5000 });
    assert.match(await mainPage.locator('#settings-updates-card').innerText(), /Check for updates/);
    await mainPage.click('.nav-item[data-route="nicks"]');
    await mainPage.waitForFunction(() => document.querySelector('.page-title')?.textContent === 'Nickname generator', null, { timeout: 5000 });
    await mainPage.waitForFunction(() => document.querySelectorAll('#nicks-grid .nick-card').length > 0, null, { timeout: 15000 });
    assert.match(await mainPage.locator('.nicks-folder-stats').innerText(), /30 avatars/);
    await mainPage.click('.nav-item[data-route="settings"]');
    await mainPage.waitForSelector('[data-language="ru"]', { timeout: 5000 });
    await mainPage.click('[data-language="ru"]');
    await mainPage.waitForFunction(() => document.querySelector('#settings-updates-card .settings-card-title')?.textContent === 'Обновления', null, { timeout: 5000 });

    console.log('16. Проверка логов');
    const relevantLogs = logs.filter((line) => !/Autofill\./i.test(line));
    assert.deepEqual(relevantLogs, [], `Ошибки в консоли/рендерере:\n${relevantLogs.join('\n')}`);
    console.log('E2E OK');
  } catch (err) {
    console.error('E2E FAILED:', err && err.stack ? err.stack : err);
    if (mainPage) {
      try { await mainPage.screenshot({ path: path.join(SHOTS, 'failure.png'), timeout: 10000 }); } catch { /* ignore */ }
      try { console.error('PAGE TEXT:', (await mainPage.locator('body').innerText()).slice(0, 2200)); } catch { /* ignore */ }
    }
    if (logs.length) console.error('LOGS:\n' + logs.join('\n'));
    process.exitCode = 1;
  } finally {
    try { if (mockUpdateServer) mockUpdateServer.close(); } catch { /* ignore */ }
    try {
      const p = app.windows().find((w) => w.url().includes('index.html'));
      if (p) await p.evaluate(() => window.switcher?.app?.quit?.()).catch(() => {});
    } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
    try { await app.close(); } catch { /* ignore */ }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
