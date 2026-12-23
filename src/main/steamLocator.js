'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function normalizeDir(input) {
  if (!input) return '';
  let value = String(input).trim().replace(/^"|"$/g, '');
  if (!value) return '';
  value = value.replace(/\//g, '\\');
  // c:\users\... из реестра может прийти как c:/users/...
  const resolved = path.resolve(value);
  return resolved.replace(/[\\]+$/, '');
}

function hasFileInsensitive(dir, fileName) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const lower = fileName.toLowerCase();
    return entries.some((entry) => entry.isFile() && entry.name.toLowerCase() === lower);
  } catch {
    return false;
  }
}

function findSteamExe(dir) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const entry = entries.find((item) => item.isFile() && item.name.toLowerCase() === 'steam.exe');
    return entry ? path.join(dir, entry.name) : null;
  } catch {
    return null;
  }
}

function inspectSteamDir(dir) {
  const normalized = normalizeDir(dir);
  if (!normalized) return { path: '', valid: false, exe: null, hasLoginUsers: false, hasSteamUi: false, hasUserdata: false };
  let stat;
  try {
    stat = fs.statSync(normalized);
  } catch {
    return { path: normalized, valid: false, exe: null, hasLoginUsers: false, hasSteamUi: false, hasUserdata: false };
  }
  if (!stat.isDirectory()) {
    return { path: normalized, valid: false, exe: null, hasLoginUsers: false, hasSteamUi: false, hasUserdata: false };
  }

  const exe = findSteamExe(normalized);
  const hasLoginUsers = fs.existsSync(path.join(normalized, 'config', 'loginusers.vdf'));
  const hasSteamUi = fs.existsSync(path.join(normalized, 'steamui')) || fs.existsSync(path.join(normalized, 'package'));
  const hasUserdata = fs.existsSync(path.join(normalized, 'userdata'));
  const valid = Boolean(exe) || hasLoginUsers || fs.existsSync(path.join(normalized, 'config', 'config.vdf')) || fs.existsSync(path.join(normalized, 'config'));

  return { path: normalized, valid, exe, hasLoginUsers, hasSteamUi, hasUserdata };
}

function readRegistryValue(key, valueName) {
  if (process.platform !== 'win32' || process.env.STEAM_SWITCHER_NO_REGISTRY === '1') return '';
  try {
    const output = execFileSync('reg', ['query', key, '/v', valueName], {
      encoding: 'latin1',
      timeout: 4000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lines = output.split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(new RegExp(`^\\s*${valueName}\\s+REG_\\w+\\s+(.+?)\\s*$`, 'i'));
      if (match) return match[1].trim();
    }
  } catch {
    // ключ или значение отсутствует
  }
  return '';
}

function getRunningSteamPath() {
  if (process.platform !== 'win32') return '';
  try {
    // tasklist не отдаёт путь; используем CIM-запрос через PowerShell.
    const output = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "$p = Get-CimInstance Win32_Process -Filter \"Name='steam.exe'\" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty ExecutablePath; if ($p) { [Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output $p }",
    ], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const value = output.trim().split(/\r?\n/).pop() || '';
    return value ? path.dirname(value.trim()) : '';
  } catch {
    return '';
  }
}

/**
 * Находит установленный Steam. Возвращает все кандидаты и выбранный путь.
 */
function detectSteam(options = {}) {
  const env = options.env || process.env;
  const candidates = [];
  const add = (dir, source, bonus = 0) => {
    const normalized = normalizeDir(dir);
    if (!normalized) return;
    if (candidates.some((candidate) => candidate.path.toLowerCase() === normalized.toLowerCase())) return;
    candidates.push({ path: normalized, source, bonus });
  };

  if (options.customPath) add(options.customPath, 'custom', 1000);
  if (options.includeRunning !== false) add(getRunningSteamPath(), 'running', 250);

  const hkcuPath = readRegistryValue('HKCU\\Software\\Valve\\Steam', 'SteamPath');
  add(hkcuPath, 'registry', 30);
  const hkcuExe = readRegistryValue('HKCU\\Software\\Valve\\Steam', 'SteamExe');
  if (hkcuExe) add(path.dirname(normalizeDir(hkcuExe)), 'registry', 25);

  const hklmInstall = readRegistryValue('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath')
    || readRegistryValue('HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath');
  add(hklmInstall, 'registry-hklm', 35);

  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pf = env.ProgramFiles || 'C:\\Program Files';
  add(path.join(pf86, 'Steam'), 'default', 70);
  add(path.join(pf, 'Steam'), 'default', 65);
  add('C:\\Steam', 'default', 20);
  add(path.join(env.LOCALAPPDATA || '', 'Steam'), 'localappdata', 5); // там нет steam.exe, но может быть local.vdf

  const inspected = candidates.map((candidate) => {
    const info = inspectSteamDir(candidate.path);
    let score = candidate.bonus;
    if (info.exe) score += 50;
    if (info.hasLoginUsers) score += 25;
    if (info.hasSteamUi) score += 15;
    if (info.hasUserdata) score += 10;
    // Старые/распакованные копии-реплики обычно не имеют steamui и userdata.
    return { ...candidate, ...info, score, hasExe: Boolean(info.exe) };
  });

  const installCandidates = inspected
    .filter((candidate) => candidate.valid && (candidate.hasExe || candidate.hasLoginUsers))
    .sort((a, b) => b.score - a.score);

  const best = installCandidates[0] || null;
  return {
    found: Boolean(best),
    path: best ? best.path : '',
    exe: best ? best.exe : null,
    source: best ? best.source : null,
    candidates: inspected,
  };
}

module.exports = {
  normalizeDir,
  inspectSteamDir,
  detectSteam,
  findSteamExe,
  readRegistryValue,
};
