'use strict';

/**
 * Минимальный текстовый VDF (Valve KeyValues) парсер и сериализатор.
 * Поддерживает вложенность, кавычки, escape-последовательности и комментарии //.
 */

function tokenizeVdf(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const tokens = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '{') {
      tokens.push({ type: 'open' });
      i += 1;
      continue;
    }
    if (ch === '}') {
      tokens.push({ type: 'close' });
      i += 1;
      continue;
    }

    if (ch === '"') {
      i += 1;
      let value = '';
      let closed = false;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\' && i + 1 < source.length) {
          const next = source[i + 1];
          if (next === 'n') value += '\n';
          else if (next === 't') value += '\t';
          else if (next === 'r') value += '\r';
          else if (next === '\\') value += '\\';
          else if (next === '"') value += '"';
          else value += next;
          i += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          i += 1;
          break;
        }
        value += c;
        i += 1;
      }
      if (!closed) {
        const error = new Error('VDF: незакрытая кавычка');
        error.code = 'VDF_UNCLOSED_QUOTE';
        throw error;
      }
      tokens.push({ type: 'string', value });
      continue;
    }

    let value = '';
    while (i < source.length) {
      const c = source[i];
      if (/\s/.test(c) || c === '{' || c === '}' || c === '"') break;
      if (c === '/' && source[i + 1] === '/') break;
      value += c;
      i += 1;
    }
    if (value) tokens.push({ type: 'string', value });
  }

  return tokens;
}

function parseVdf(text) {
  const tokens = tokenizeVdf(text);
  let index = 0;

  function parseObject(expectClose) {
    const result = {};

    while (index < tokens.length) {
      const token = tokens[index];
      if (token.type === 'close') {
        if (!expectClose) {
          const error = new Error('VDF: лишняя закрывающая скобка');
          error.code = 'VDF_UNEXPECTED_CLOSE';
          throw error;
        }
        index += 1;
        return result;
      }
      if (token.type !== 'string') {
        const error = new Error('VDF: ожидался ключ');
        error.code = 'VDF_EXPECTED_KEY';
        throw error;
      }

      const key = token.value;
      index += 1;
      const next = tokens[index];
      if (!next) {
        const error = new Error(`VDF: у ключа "${key}" нет значения`);
        error.code = 'VDF_MISSING_VALUE';
        throw error;
      }

      if (next.type === 'open') {
        index += 1;
        result[key] = parseObject(true);
      } else if (next.type === 'string') {
        result[key] = next.value;
        index += 1;
      } else {
        const error = new Error(`VDF: неожиданная закрывающая скобка после ключа "${key}"`);
        error.code = 'VDF_UNEXPECTED_CLOSE';
        throw error;
      }
    }

    if (expectClose) {
      const error = new Error('VDF: не хватает закрывающей скобки');
      error.code = 'VDF_MISSING_CLOSE';
      throw error;
    }
    return result;
  }

  return parseObject(false);
}

function escapeVdfString(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '')
    .replace(/\t/g, '\\t');
}

function stringifyVdf(value, options = {}) {
  const indentUnit = options.indent ?? '\t';
  const eol = options.eol ?? '\n';
  const lines = [];

  function writeObject(obj, depth) {
    const indent = indentUnit.repeat(depth);
    for (const [key, val] of Object.entries(obj)) {
      const escapedKey = `"${escapeVdfString(key)}"`;
      if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
        lines.push(`${indent}${escapedKey}`);
        lines.push(`${indent}{`);
        writeObject(val, depth + 1);
        lines.push(`${indent}}`);
      } else if (val !== undefined) {
        lines.push(`${indent}${escapedKey}\t\t"${escapeVdfString(val)}"`);
      }
    }
  }

  writeObject(value, 0);
  return lines.join(eol) + (lines.length ? eol : '');
}

function findKey(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  const lower = key.toLowerCase();
  return Object.keys(obj).find((candidate) => candidate.toLowerCase() === lower);
}

function getKey(obj, key, fallback = undefined) {
  const actual = findKey(obj, key);
  return actual === undefined ? fallback : obj[actual];
}

function setKey(obj, key, value) {
  const actual = findKey(obj, key);
  obj[actual === undefined ? key : actual] = value;
  return obj;
}

function deleteKey(obj, key) {
  const actual = findKey(obj, key);
  if (actual !== undefined) delete obj[actual];
}

module.exports = {
  tokenizeVdf,
  parseVdf,
  stringifyVdf,
  escapeVdfString,
  findKey,
  getKey,
  setKey,
  deleteKey,
};
