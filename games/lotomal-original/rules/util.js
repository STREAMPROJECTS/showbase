'use strict';
// Shared helpers: card generation, input cleaning, ids. No I/O here.
const crypto = require('crypto');
const { PNG } = require('pngjs');

const MAX_AVATAR_CHARS = 120 * 1024; // same cap as the old Cloudflare version
const DEFAULT_AVATAR = '\u{1F464}';

function asString(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function normalizeLobbyId(value) {
  const s = asString(value);
  if (!s || s === 'undefined' || s === 'null') return '';
  return s.slice(0, 80);
}

function cleanNickname(value, fallbackId = '') {
  const nick = asString(value).slice(0, 40);
  return nick || `Player${String(fallbackId || Date.now()).slice(-4)}`;
}

function isDataUrlImage(value) {
  return typeof value === 'string' && /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(value);
}

/**
 * Returns the cleaned avatar value to store, or null when the input means
 * "keep the current avatar" (empty or a reference URL). Invalid image data throws.
 */
function cleanAvatarInput(value) {
  const s = asString(value);
  if (!s) return null;
  if (s.startsWith('/api/avatars/') || /^https?:\/\//i.test(s)) return null;
  if (s.startsWith('data:')) {
    const invalid = (message) => { throw Object.assign(new Error(message), { code: 'invalid_avatar' }); };
    if (s.length > MAX_AVATAR_CHARS) invalid('Изображение слишком большое. Загрузите фото через обрезку аватара.');
    // The browser converts every supported source format to a small, non-interlaced PNG.
    if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(s)) invalid('Загрузите изображение через окно выбора и обрезки фото.');
    const bytes = Buffer.from(s.slice(s.indexOf(',') + 1), 'base64');
    if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR'
      || bytes.readUInt32BE(16) < 1 || bytes.readUInt32BE(16) > 512
      || bytes.readUInt32BE(20) < 1 || bytes.readUInt32BE(20) > 512 || bytes[28] !== 0) {
      invalid('Некорректное изображение. Загрузите фото через обрезку аватара.');
    }
    try { PNG.sync.read(bytes, { checkCRC: true }); }
    catch (_) { invalid('Изображение повреждено. Выберите другое фото.'); }
    return s;
  }
  return s.slice(0, 16); // emoji or short text
}

function avatarEtag(avatar) {
  return crypto.createHash('sha1').update(avatar).digest('hex').slice(0, 12);
}

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// Russian loto card: 3x9, exactly 5 numbers per row, 1..2 numbers per column, ascending in a column.
function generateLotoCard() {
  const ranges = [[1, 9], [10, 19], [20, 29], [30, 39], [40, 49], [50, 59], [60, 69], [70, 79], [80, 90]];
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    const colCount = Array(9).fill(0);
    const mask = Array(3).fill(null).map(() => Array(9).fill(false));
    let ok = true;

    const cols = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    for (let i = 0; i < 9; i += 1) {
      const row = Math.floor(i / 3);
      mask[row][cols[i]] = true;
      colCount[cols[i]] += 1;
    }
    for (let row = 0; row < 3; row += 1) {
      const need = 5 - mask[row].filter(Boolean).length;
      const available = [];
      for (let col = 0; col < 9; col += 1) if (!mask[row][col] && colCount[col] < 2) available.push(col);
      if (available.length < need) { ok = false; break; }
      shuffle(available);
      for (const col of available.slice(0, need)) { mask[row][col] = true; colCount[col] += 1; }
    }
    if (!ok) continue;
    if (!mask.every((row) => row.filter(Boolean).length === 5)) continue;
    if (!colCount.every((count) => count >= 1 && count <= 2)) continue;

    const card = Array(3).fill(null).map(() => Array(9).fill(null));
    for (let col = 0; col < 9; col += 1) {
      const [min, max] = ranges[col];
      const rows = [0, 1, 2].filter((row) => mask[row][col]);
      const pool = [];
      for (let n = min; n <= max; n += 1) pool.push(n);
      shuffle(pool);
      const chosen = pool.slice(0, rows.length).sort((a, b) => a - b);
      rows.sort((a, b) => a - b).forEach((row, index) => { card[row][col] = chosen[index]; });
    }
    return card;
  }
  return Array(3).fill(null).map(() => Array(9).fill(null));
}

function flattenCard(card) {
  if (!Array.isArray(card)) return [];
  return card.flat().filter((n) => n !== null && n !== undefined && n !== '').map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 90);
}

function generateId(prefix = '') {
  return prefix + crypto.randomUUID();
}

function generateLobbyCode(exists) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) code += chars[Math.floor(Math.random() * chars.length)];
    if (!exists(code)) return code;
  }
  return `L${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

function now() {
  return Date.now();
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(values) {
  if (!values.length) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0, avg: 0 };
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    count: values.length,
    p50: +percentile(values, 50).toFixed(2),
    p95: +percentile(values, 95).toFixed(2),
    p99: +percentile(values, 99).toFixed(2),
    max: +Math.max(...values).toFixed(2),
    avg: +(sum / values.length).toFixed(2),
  };
}

module.exports = {
  MAX_AVATAR_CHARS,
  DEFAULT_AVATAR,
  asString,
  normalizeLobbyId,
  cleanNickname,
  cleanAvatarInput,
  isDataUrlImage,
  avatarEtag,
  shuffle,
  generateLotoCard,
  flattenCard,
  generateId,
  generateLobbyCode,
  now,
  percentile,
  summarize,
};
