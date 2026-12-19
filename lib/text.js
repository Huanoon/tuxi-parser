'use strict';

/** 把 HTML 实体与零宽字符清掉，标题/文案里偶尔会混进来 */
function cleanText(input) {
  if (!input) return '';
  return String(input)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/** 从 start（必须是 '{'）开始做括号配对，返回完整 JSON 文本；跳过字符串内部的括号 */
function sliceBalanced(text, start) {
  if (start < 0 || text[start] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * 从页面脚本里抠出 `marker = {...}` 的 JSON。
 * marker 传 `window._ROUTER_DATA =` 这类前缀即可。
 */
function extractAssignedJson(html, marker) {
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  let i = idx + marker.length;
  // 跳过赋值号与空白：`window._ROUTER_DATA = {...}` / `window.__INITIAL_STATE__={...}`
  while (i < html.length && /[\s=:]/.test(html[i])) i++;
  if (html[i] !== '{') return null;
  const raw = sliceBalanced(html, i);
  if (!raw) return null;
  return raw;
}

/** 从 '(' 开始找与之配对的 ')'（跳过字符串内部的括号），返回下标；找不到返回 -1 */
function findMatchingParen(text, openIdx) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 页面里的内联状态对象不一定是合法 JSON：小红书会塞进
 * `undefined`、`new Set([])`、`new Map()`、`NaN` 这类 JS 字面量。
 * 这里在「字符串外部」做替换，字符串内容原样保留：
 *   undefined / NaN → null
 *   new Set([...])  → [...]（无参数 → []）
 *   new Map(...)    → {}
 *   其它 new Xxx()  → null
 */
function jsLiteralToJson(raw) {
  const src = String(raw == null ? '' : raw);
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    // new Xxx(...)
    if (ch === 'n' && src.startsWith('new', i) && !/[A-Za-z0-9_$]/.test(src[i - 1] || '')) {
      const m = /^new\s+([A-Za-z_$][\w$]*)\s*\(/.exec(src.slice(i, i + 80));
      if (m) {
        const openIdx = i + m[0].length - 1;
        const closeIdx = findMatchingParen(src, openIdx);
        if (closeIdx > 0) {
          const ctor = m[1];
          const inner = src.slice(openIdx + 1, closeIdx).trim();
          if (ctor === 'Set') {
            if (!inner) out += '[]';
            else if (inner.startsWith('[')) out += jsLiteralToJson(inner);
            else out += '[' + jsLiteralToJson(inner) + ']';
          } else if (ctor === 'Map') {
            out += '{}';
          } else {
            out += 'null';
          }
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // 压缩后的布尔字面量：!0 → true，!1 → false（JSON 里不会出现 '!'，可以放心替换）
    if (ch === '!' && (src[i + 1] === '0' || src[i + 1] === '1') && !/[0-9.]/.test(src[i + 2] || '')) {
      out += src[i + 1] === '0' ? 'true' : 'false';
      i += 2;
      continue;
    }

    // void 0 → null
    if (ch === 'v' && src.startsWith('void', i) && !/[A-Za-z0-9_$]/.test(src[i - 1] || '')) {
      const vm = /^void\s+0(?![\d.])/.exec(src.slice(i, i + 12));
      if (vm) {
        out += 'null';
        i += vm[0].length;
        continue;
      }
    }

    // 独立的标识符：undefined / NaN → null；-Infinity → null
    if (/[A-Za-z_$]/.test(ch) && !/[A-Za-z0-9_$]/.test(src[i - 1] || '')) {
      const token = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 40))[0];
      if (token === 'undefined' || token === 'NaN') {
        out += 'null';
        i += token.length;
        continue;
      }
      if (token === 'Infinity') {
        if (out.endsWith('-')) out = out.slice(0, -1) + 'null';
        else out += 'null';
        i += token.length;
        continue;
      }
      out += token;
      i += token.length;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/** 兼容旧名字：只处理 undefined / NaN 等字面量 */
function undefinedToNull(raw) {
  return jsLiteralToJson(raw);
}

/** 文件名净化：去掉路径分隔符、控制字符与 Windows 保留字符，限制长度 */
function safeFilename(name, fallback = 'file') {
  let s = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!s) s = fallback;
  if (s.length > 70) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 6 ? s.slice(dot) : '';
    s = s.slice(0, 70 - ext.length) + ext;
  }
  return s;
}

const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/heic': '.heic',
  'image/svg+xml': '.svg',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

function extFromMime(mime) {
  if (!mime) return '';
  return MIME_EXT[String(mime).split(';')[0].trim().toLowerCase()] || '';
}

function replaceExt(name, ext) {
  if (!ext) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return base + ext;
}

/** 粗略去掉抖音/小红书文案里的 @ 与话题标签，生成短标题 */
function shortTitle(text, max = 46) {
  const first = cleanText(text).split('\n').find((l) => l.trim()) || '';
  const plain = first
    .replace(/@[^\s@]+/g, '')
    .replace(/#[^\s#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const src = plain || first.trim() || '未命名作品';
  return src.length > max ? src.slice(0, max) + '…' : src;
}

function parseCount(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (!s) return null;
  const m = s.match(/^([\d.]+)\s*(万|w|W|亿|k|K)?$/);
  if (!m) return null;
  let n = parseFloat(m[1]);
  const unit = m[2];
  if (unit === '万' || unit === 'w' || unit === 'W') n *= 1e4;
  else if (unit === '亿') n *= 1e8;
  else if (unit === 'k' || unit === 'K') n *= 1e3;
  return Math.round(n);
}

function formatCount(n) {
  if (n == null) return '';
  if (n >= 1e8) return (n / 1e8).toFixed(1).replace(/\.0$/, '') + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return String(n);
}

module.exports = {
  cleanText,
  sliceBalanced,
  extractAssignedJson,
  jsLiteralToJson,
  undefinedToNull,
  safeFilename,
  extFromMime,
  replaceExt,
  shortTitle,
  parseCount,
  formatCount,
};
