'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

const VAULT_FORMAT = 'SWV1';

function atomicWriteFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.copyFileSync(tmp, file);
      fs.unlinkSync(tmp);
    } catch {
      throw err;
    }
  }
}

/**
 * Кодек на основе Electron safeStorage (DPAPI на Windows).
 */
function createSafeStorageCodec(safeStorage) {
  if (!safeStorage) throw new Error('safeStorage недоступен');
  if (!safeStorage.isEncryptionAvailable()) {
    const error = new Error('Системное шифрование пока недоступно');
    error.code = 'ENCRYPTION_UNAVAILABLE';
    throw error;
  }
  return {
    name: 'dpapi',
    encrypt(text) {
      return safeStorage.encryptString(text);
    },
    decrypt(buffer) {
      return safeStorage.decryptString(buffer);
    },
  };
}

/**
 * Резервный кодек AES-256-GCM (если системное шифрование недоступно).
 */
function createAesFallbackCodec(seed) {
  const material = String(seed || `${os.userInfo().username}|${os.hostname()}|SteamSwitcherVault`);
  return {
    name: 'aes-256-gcm-fallback',
    encrypt(text) {
      const salt = crypto.randomBytes(16);
      const iv = crypto.randomBytes(12);
      const key = crypto.scryptSync(material, salt, 32, { N: 16384, r: 8, p: 1 });
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([salt, iv, tag, ciphertext]);
    },
    decrypt(buffer) {
      if (buffer.length < 16 + 12 + 16 + 1) throw new Error('Повреждённые данные хранилища');
      const salt = buffer.subarray(0, 16);
      const iv = buffer.subarray(16, 28);
      const tag = buffer.subarray(28, 44);
      const ciphertext = buffer.subarray(44);
      const key = crypto.scryptSync(material, salt, 32, { N: 16384, r: 8, p: 1 });
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    },
  };
}

function saveVault(file, data, codec) {
  const json = JSON.stringify(data);
  const encrypted = codec.encrypt(json);
  const envelope = JSON.stringify({
    format: VAULT_FORMAT,
    codec: codec.name,
    savedAt: new Date().toISOString(),
    data: encrypted.toString('base64'),
  });
  atomicWriteFile(file, envelope);
}

function loadVault(file, { safeStorage, fallbackSeed } = {}) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  let envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    const error = new Error('Файл хранилища повреждён');
    error.code = 'VAULT_CORRUPT';
    throw error;
  }
  if (!envelope || envelope.format !== VAULT_FORMAT || typeof envelope.data !== 'string') {
    const error = new Error('Неподдерживаемый формат хранилища');
    error.code = 'VAULT_FORMAT';
    throw error;
  }
  const buffer = Buffer.from(envelope.data, 'base64');

  let codec;
  if (envelope.codec === 'dpapi') {
    codec = createSafeStorageCodec(safeStorage);
  } else if (envelope.codec === 'aes-256-gcm-fallback') {
    codec = createAesFallbackCodec(fallbackSeed);
  } else {
    const error = new Error(`Неизвестный способ шифрования: ${envelope.codec}`);
    error.code = 'VAULT_CODEC';
    throw error;
  }

  let text;
  try {
    text = codec.decrypt(buffer);
  } catch {
    const error = new Error('Не удалось расшифровать хранилище. Файл создан под другой учётной записью Windows или повреждён.');
    error.code = 'VAULT_DECRYPT';
    throw error;
  }
  try {
    return { data: JSON.parse(text), codec: codec.name };
  } catch {
    const error = new Error('Расшифрованное хранилище содержит некорректный JSON');
    error.code = 'VAULT_JSON';
    throw error;
  }
}

module.exports = {
  VAULT_FORMAT,
  atomicWriteFile,
  createSafeStorageCodec,
  createAesFallbackCodec,
  saveVault,
  loadVault,
};
