'use strict';

/**
 * 小红书登录态（Cookie）的本机管理：
 * - 优先读环境变量 XHS_COOKIE
 * - 其次读用户目录 ~/.tuxi-data/xhs-cookie.txt（由前端“配置小红书 Cookie”面板写入）
 * 放在项目目录之外：项目代码打包 / 发布上线时绝不会把登录凭证带上；
 * 云端实例上则落在该实例自己的用户目录里，只属于当前实例。
 * Cookie 只作为请求头发给 xiaohongshu.com。
 */
const fsp = require('fs/promises');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AppError } = require('./errors');

const DATA_DIR = process.env.TUXI_DATA_DIR || path.join(os.homedir(), '.tuxi-data');
const COOKIE_FILE = path.join(DATA_DIR, 'xhs-cookie.txt');

function envCookie() {
  return String(process.env.XHS_COOKIE || '').trim();
}

/**
 * 从整段工具产物里提取 Cookie：
 * - curl：`-H 'cookie: …'` / `--header 'Cookie: …'` / `-b '…'` / `--cookie '…'`
 * - Copy as fetch：`"cookie": "…"` / `cookie: "…"`
 * - PowerShell Invoke-WebRequest：`Headers["Cookie"] = "…"` / `-Headers @{Cookie="…"}`
 */
function extractCookieFromText(text) {
  if (!text) return '';
  const src = String(text);
  let m = src.match(/(?:-H|--header)\s+(['"])cookie\s*:\s*([\s\S]*?)\1/i);
  if (m && m[2]) return m[2];
  m = src.match(/(?:^|\s)(?:-b|--cookie)\s+(['"])([\s\S]*?)\1/i);
  if (m && m[2]) return m[2];
  m = src.match(/['"`]?cookie['"`]?\s*:\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/i);
  if (m && m[2]) return m[2].replace(/\\"/g, '"');
  m =
    src.match(/Headers\s*\[\s*['"]cookie['"]\s*\]\s*=\s*['"]([^'"]+)['"]/i) ||
    src.match(/cookie\s*=\s*['"]([^'"]+)['"]/i);
  if (m && m[1]) return m[1];
  return '';
}

/** 判断粘贴内容是不是浏览器里复制出来的「响应头」（最容易复制错的地方） */
function looksLikeResponseHeaders(text) {
  const s = String(text || '');
  if (!s) return false;
  if (/access-control-allow-|xhs-request-time|xhs-real-ip|set-cookie/i.test(s)) return true;
  if (/^\s*HTTP\/[\d.]+\s+\d{3}/im.test(s)) return true;
  // "名称一行、值一行" 的复制形态，例如 content-length\n41\ncontent-type\ntext/json
  if (/(?:^|\n)\s*(?:content-type|content-length|access-control-allow-origin|server|date)\s*\n\s*\S+/i.test(s)) return true;
  return false;
}

/**
 * 清洗用户粘贴的内容，支持：
 * - 直接贴 `web_session=...; a1=...`
 * - 整行 `Cookie: web_session=...` 或含多行的请求头片段（取 cookie 那一行）
 * - Copy as cURL (bash) / Copy as fetch / PowerShell 的整段内容（自动抽出 cookie）
 */
function normalizeCookieInput(text) {
  let s = String(text == null ? '' : text).replace(/\r/g, '\n').trim();
  if (!s) return '';
  const extracted = extractCookieFromText(s);
  if (extracted) {
    s = extracted;
  } else if (s.includes('\n')) {
    const line = s.split('\n').map((l) => l.trim()).find((l) => /^cookie\s*:/i.test(l));
    if (line) s = line;
  }
  s = s.replace(/^cookie\s*:\s*/i, '');
  // 有的开发者工具复制出来带换行折行，Cookie 头里不允许出现控制字符
  s = s.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (s.length > 8000) s = s.slice(0, 8000);
  return s;
}

function cookieLooksValid(s) {
  if (typeof s !== 'string' || s.length < 3 || s.length > 8000 || !/^[\x20-\x7e]+$/.test(s)) return false;
  // 必须是标准的 key=value; key2=value2 形式：每一段都要有合法的 Cookie 名和 '='
  // （像 "text/json; charset=utf-8" 这种响应头里的片段过不了第一段，会被拒掉）
  const parts = s.split(';').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return false;
  return parts.every((p) => /^[A-Za-z0-9_\-.!#$%&'*+^`|~]+=[^;]*$/.test(p));
}

function cookiePairs(cookie) {
  if (!cookie) return [];
  return cookie
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.includes('='))
    .map((part) => part.slice(0, part.indexOf('=')).trim())
    .filter(Boolean);
}

/** 读取当前生效的 Cookie：环境变量优先，其次本机文件 */
async function getXhsCookie() {
  const env = envCookie();
  if (env) return env;
  try {
    return (await fsp.readFile(COOKIE_FILE, 'utf8')).trim();
  } catch {
    return '';
  }
}

/** 给前端 / 接口用的状态，不包含 Cookie 明文 */
async function getXhsCookieStatus() {
  const env = envCookie();
  const cookie = await getXhsCookie();
  const configured = !!cookie;
  let source = '';
  let updatedAt = null;
  if (configured) {
    source = env ? 'env' : 'file';
    if (source === 'file') {
      try {
        updatedAt = (await fsp.stat(COOKIE_FILE)).mtimeMs;
      } catch {
        updatedAt = null;
      }
    }
  }
  return {
    configured,
    source,
    pairs: cookiePairs(cookie).length,
    names: cookiePairs(cookie).slice(0, 12),
    length: cookie.length,
    updatedAt,
    envOverride: !!env,
    fileExists: fs.existsSync(COOKIE_FILE),
  };
}

/** 保存到 ~/.tuxi-data/xhs-cookie.txt（只接受合法 Cookie 字符） */
async function saveXhsCookie(raw) {
  const rawText = String(raw == null ? '' : raw);
  const cookie = normalizeCookieInput(rawText);
  if (!cookie) {
    throw new AppError('BAD_REQUEST', '没有收到 Cookie 内容', {
      hint: '把浏览器开发者工具里请求头 Cookie 那一行的值复制下来，粘贴到输入框里。',
    });
  }
  if (!cookieLooksValid(cookie)) {
    // 最常见的一种错：复制成了下方的 Response Headers（响应标头）
    if (looksLikeResponseHeaders(rawText) || looksLikeResponseHeaders(cookie)) {
      throw new AppError('BAD_REQUEST', '这看起来是响应头（Response Headers），不是 Cookie', {
        title: '复制错位置了',
        hint: '需要的是同一面板里 Request Headers（请求标头）下的 cookie: 那一行，值是一长串 key=value; key2=value2（通常包含 web_session、a1、webId）。简单办法：在左侧请求上右键 → Copy → Copy as cURL (bash)，把整段粘进来，会自动提取 Cookie。',
      });
    }
    throw new AppError('BAD_REQUEST', 'Cookie 格式看起来不对', {
      hint: '正确形式类似 web_session=04xxxx; a1=xxxx; webId=xxxx。只粘贴 Cookie 的值，或者直接粘整段 Copy as cURL (bash) 的内容。',
      detail: `length=${cookie.length}`,
    });
  }
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(COOKIE_FILE, cookie, 'utf8');
  return getXhsCookieStatus();
}

/** 清除本机保存的 Cookie 文件（环境变量 XHS_COOKIE 不受影响） */
async function clearXhsCookie() {
  try {
    await fsp.unlink(COOKIE_FILE);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  return getXhsCookieStatus();
}

module.exports = {
  DATA_DIR,
  COOKIE_FILE,
  normalizeCookieInput,
  extractCookieFromText,
  looksLikeResponseHeaders,
  cookieLooksValid,
  cookiePairs,
  getXhsCookie,
  getXhsCookieStatus,
  saveXhsCookie,
  clearXhsCookie,
};
