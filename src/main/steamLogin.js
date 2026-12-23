'use strict';

/**
 * Вход в Steam по refresh-token (как это делает сам клиент Steam):
 *  - токен шифруется DPAPI (описание «BObfuscateBuffer», entropy = логин, LocalMachine) в hex;
 *  - запись кладётся в ConnectCache файла %LOCALAPPDATA%\Steam\local.vdf с ключом CRC32(логин)+«1»;
 *  - логин добавляется в Accounts файла config/config.vdf (иначе Steam не сопоставит токен аккаунту).
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function crc32(str) {
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c >>> 0;
    }
    return t;
  })());
  const text = String(str);
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i += 1) crc = table[(crc ^ text.charCodeAt(i)) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Ключ ConnectCache для логина: CRC32(логин в нижнем регистре) в hex без ведущих нулей + «1». */
function connectCacheKey(login) {
  const hex = crc32(String(login || '').trim().toLowerCase()).toString(16).replace(/^0+/, '') || '0';
  return `${hex}1`;
}

function localVdfPath() {
  if (process.env.STEAM_SWITCHER_LOCAL_VDF) return process.env.STEAM_SWITCHER_LOCAL_VDF;
  const base = process.env.LOCALAPPDATA || '';
  if (!base) return '';
  return path.join(base, 'Steam', 'local.vdf');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Находит VDF-блок "name" { ... } с учётом вложенности и строк. */
function findVdfBlock(source, name) {
  const re = new RegExp(`"${escapeRegExp(name)}"\\s*\\{`, 'i');
  const match = re.exec(source);
  if (!match) return null;
  const openIdx = source.indexOf('{', match.index + match[0].length - 1);
  let depth = 0;
  let inString = false;
  let closeIdx = -1;
  for (let i = openIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '"' && (i === 0 || source[i - 1] !== '\\')) inString = !inString;
    else if (!inString && ch === '{') depth += 1;
    else if (!inString && ch === '}') {
      depth -= 1;
      if (depth === 0) { closeIdx = i; break; }
    }
  }
  if (closeIdx < 0) return null;
  return { nameStart: match.index, openIdx, closeIdx };
}

function readConnectCacheEntries(content) {
  const source = String(content || '').replace(/^\uFEFF/, '');
  const block = findVdfBlock(source, 'ConnectCache');
  if (!block) return new Map();
  const inner = source.slice(block.openIdx + 1, block.closeIdx);
  const map = new Map();
  const re = /"([^"]+)"\s+"([^"]*)"/g;
  let match;
  while ((match = re.exec(inner))) map.set(match[1], match[2]);
  return map;
}

function hasSteamToken(login, file = localVdfPath()) {
  if (!file || !fs.existsSync(file)) return false;
  try {
    const map = readConnectCacheEntries(fs.readFileSync(file, 'utf8'));
    return map.has(connectCacheKey(login));
  } catch {
    return false;
  }
}

/** Шифрует refresh-token так же, как Steam (DPAPI + entropy=логин, описание BObuscateBuffer). */
function encryptSteamToken(token, login) {
  const cs = [
    'using System; using System.Runtime.InteropServices;',
    'public static class SteamSwitcherDpapi {',
    '  [StructLayout(LayoutKind.Sequential)] public struct DATA_BLOB { public int cbData; public IntPtr pbData; }',
    '  [DllImport("crypt32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool CryptProtectData(ref DATA_BLOB pDataIn, string szDataDescr, ref DATA_BLOB pOptionalEntropy, IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags, out DATA_BLOB pDataOut);',
    '  [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr hMem);',
    '  public static string Protect(byte[] data, byte[] entropy, string description, int flags) {',
    '    DATA_BLOB inb = new DATA_BLOB(); inb.cbData = data.Length; inb.pbData = Marshal.AllocHGlobal(data.Length); Marshal.Copy(data, 0, inb.pbData, data.Length);',
    '    DATA_BLOB ent = new DATA_BLOB(); ent.cbData = entropy.Length; ent.pbData = Marshal.AllocHGlobal(entropy.Length); Marshal.Copy(entropy, 0, ent.pbData, entropy.Length);',
    '    DATA_BLOB outb;',
    '    try {',
    '      if (!CryptProtectData(ref inb, description, ref ent, IntPtr.Zero, IntPtr.Zero, flags, out outb)) throw new Exception("CryptProtectData failed " + Marshal.GetLastWin32Error());',
    '      byte[] result = new byte[outb.cbData]; Marshal.Copy(outb.pbData, result, 0, outb.cbData); LocalFree(outb.pbData);',
    '      return BitConverter.ToString(result).Replace("-", "").ToLower();',
    '    } finally { Marshal.FreeHGlobal(inb.pbData); Marshal.FreeHGlobal(ent.pbData); }',
    '  }',
    '}',
  ].join('\n');
  const script = [
    `Add-Type -TypeDefinition @'\n${cs}\n'@;`,
    '$in = [Console]::In.ReadToEnd().Trim();',
    '$bytes = [Convert]::FromBase64String($in);',
    '$ent = [Text.Encoding]::UTF8.GetBytes($env:SW_ENTROPY);',
    '[Console]::Out.Write([SteamSwitcherDpapi]::Protect($bytes, $ent, "BObfuscateBuffer", 0x11))',
  ].join(' ');
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: Buffer.from(String(token), 'utf8').toString('base64'),
    env: { ...process.env, SW_ENTROPY: String(login) },
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`Не удалось зашифровать токен Steam: ${(res.stderr || '').trim().slice(0, 200) || 'DPAPI'}`);
  const hex = String(res.stdout || '').trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(hex)) throw new Error('Не удалось зашифровать токен Steam (некорректный ответ DPAPI)');
  return hex;
}

function atomicWriteText(file, content, bom = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.switcher.tmp`;
  const payload = (bom ? '\uFEFF' : '') + content;
  fs.writeFileSync(tmp, payload, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, payload, 'utf8');
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function insertBlockLines(inner, lines, eol) {
  // inner — содержимое между { и } существующего блока (с переводами строк).
  const parts = inner.split(/\r?\n/);
  const closeIndent = (parts[parts.length - 1].match(/^([ \t]*)/) || ['', ''])[1];
  let entryIndent = '';
  for (const part of parts) {
    if (part.trim().startsWith('"')) {
      entryIndent = (part.match(/^([ \t]*)/) || ['', ''])[1];
      break;
    }
  }
  if (!entryIndent) entryIndent = `${closeIndent}\t`;
  const rendered = lines.map((line) => `${entryIndent}${line}`);
  parts.splice(parts.length - 1, 0, ...rendered);
  return parts.join(eol);
}

function upsertConnectCacheContent(content, key, encryptedHex) {
  const source = String(content || '').replace(/^\uFEFF/, '');
  if (!source.trim()) {
    return `"MachineUserConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"ConnectCache"\n\t\t\t\t{\n\t\t\t\t\t"${key}"\t\t"${encryptedHex}"\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}`;
  }
  const ccBlock = findVdfBlock(source, 'ConnectCache');
  if (ccBlock) {
    const inner = source.slice(ccBlock.openIdx + 1, ccBlock.closeIdx);
    const entry = `"${key}"\t\t"${encryptedHex}"`;
    const existingRe = new RegExp(`"${escapeRegExp(key)}"\\s+"[^"]*"`);
    if (existingRe.test(inner)) {
      const nextInner = inner.replace(existingRe, entry);
      return source.slice(0, ccBlock.openIdx + 1) + nextInner + source.slice(ccBlock.closeIdx);
    }
    if (inner.includes('\n')) {
      const eol = inner.includes('\r\n') ? '\r\n' : '\n';
      const nextInner = insertBlockLines(inner, [entry], eol);
      return source.slice(0, ccBlock.openIdx + 1) + nextInner + source.slice(ccBlock.closeIdx);
    }
    const trimmed = inner.trim();
    const nextInner = trimmed ? ` ${trimmed} ${entry} ` : ` ${entry} `;
    return source.slice(0, ccBlock.openIdx + 1) + nextInner + source.slice(ccBlock.closeIdx);
  }
  // ConnectCache отсутствует — добавляем блок внутрь Steam { ... }
  const steamBlock = findVdfBlock(source, 'Steam');
  if (!steamBlock) throw new Error('В local.vdf не найден блок Steam');
  const inner = source.slice(steamBlock.openIdx + 1, steamBlock.closeIdx);
  if (inner.includes('\n')) {
    const eol = inner.includes('\r\n') ? '\r\n' : '\n';
    const nextInner = insertBlockLines(inner, [
      '"ConnectCache"',
      '{',
      `\t"${key}"\t\t"${encryptedHex}"`,
      '}',
    ], eol);
    return source.slice(0, steamBlock.openIdx + 1) + nextInner + source.slice(steamBlock.closeIdx);
  }
  const blockText = ` "ConnectCache" { "${key}"\t\t"${encryptedHex}" } `;
  return source.slice(0, steamBlock.closeIdx) + blockText + source.slice(steamBlock.closeIdx);
}

/** Записывает refresh-token в Steam local.vdf (с сохранением остальных токенов). */
function writeSteamToken(login, token, file = localVdfPath()) {
  if (!file) throw new Error('Не удалось определить путь к local.vdf');
  const key = connectCacheKey(login);
  const encrypted = encryptSteamToken(token, login);
  let content = '';
  let bom = false;
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8');
    bom = raw.charCodeAt(0) === 0xfeff;
    content = raw.replace(/^\uFEFF/, '');
  }
  const next = upsertConnectCacheContent(content, key, encrypted);
  atomicWriteText(file, next, bom);
  return key;
}

/**
 * Добавляет аккаунт в config.vdf → Accounts (логин + SteamID), иначе Steam игнорирует токен.
 * Возвращает true, если запись с нужным SteamID присутствует (добавлена, уже была или обновлена).
 */
function ensureConfigAccount(steamDir, login, steamId64) {
  const name = String(login || '').trim();
  const sid = String(steamId64 || '').trim();
  if (!steamDir || !name || !/^\d{17}$/.test(sid)) return false;
  const file = path.join(steamDir, 'config', 'config.vdf');
  if (!fs.existsSync(file)) return false;
  const raw = fs.readFileSync(file, 'utf8');
  const bom = raw.charCodeAt(0) === 0xfeff;
  const source = raw.replace(/^\uFEFF/, '');
  const accountsBlock = findVdfBlock(source, 'Accounts');
  if (!accountsBlock) return false;
  const inner = source.slice(accountsBlock.openIdx + 1, accountsBlock.closeIdx);
  const entryRe = new RegExp(`"${escapeRegExp(name)}"\\s*\\{([^{}]*)\\}`, 'i');
  const existing = entryRe.exec(inner);
  if (existing) {
    const sidMatch = existing[1].match(/"SteamID"\s*"(\d+)"/i);
    if (sidMatch && sidMatch[1] === sid) return true;
    const updatedEntry = sidMatch
      ? existing[0].replace(/("SteamID"\s*)"\d+"/i, `$1"${sid}"`)
      : `"${name}" { "SteamID" "${sid}" }`;
    const nextInner = inner.slice(0, existing.index) + updatedEntry + inner.slice(existing.index + existing[0].length);
    const next = source.slice(0, accountsBlock.openIdx + 1) + nextInner + source.slice(accountsBlock.closeIdx);
    atomicWriteText(file, next, bom);
    return true;
  }
  if (!inner.includes('\n')) {
    const blockText = ` "${name}" { "SteamID" "${sid}" } `;
    const next = source.slice(0, accountsBlock.closeIdx) + blockText + source.slice(accountsBlock.closeIdx);
    atomicWriteText(file, next, bom);
    return true;
  }
  const eol = inner.includes('\r\n') ? '\r\n' : '\n';
  const parts = inner.split(/\r?\n/);
  const closeIndent = (parts[parts.length - 1].match(/^([ \t]*)/) || ['', ''])[1];
  let entryIndent = '';
  for (const part of parts) {
    if (part.trim().startsWith('"')) {
      entryIndent = (part.match(/^([ \t]*)/) || ['', ''])[1];
      break;
    }
  }
  if (!entryIndent) entryIndent = `${closeIndent}\t`;
  const block = [
    `${entryIndent}"${name}"`,
    `${entryIndent}{`,
    `${entryIndent}\t"SteamID"\t\t"${sid}"`,
    `${entryIndent}}`,
  ];
  parts.splice(parts.length - 1, 0, ...block);
  const next = source.slice(0, accountsBlock.openIdx + 1) + parts.join(eol) + source.slice(accountsBlock.closeIdx);
  atomicWriteText(file, next, bom);
  return true;
}

module.exports = {
  crc32,
  connectCacheKey,
  localVdfPath,
  findVdfBlock,
  readConnectCacheEntries,
  hasSteamToken,
  encryptSteamToken,
  upsertConnectCacheContent,
  writeSteamToken,
  ensureConfigAccount,
};
