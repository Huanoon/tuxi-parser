'use strict';

/**
 * 抖音登录态（Cookie）的本机管理（与小红书同一套思路）：
 * - 优先读环境变量 DOUYIN_COOKIE
 * - 其次读用户目录 ~/.tuxi-data/douyin-cookie.txt（前端「抖音 Cookie」弹层写入）
 * 项目目录之外：发布/分享代码不会带上登录凭证；只作为请求头发给 douyin.com / iesdouyin.com。
 */
const fsp = require('fs/promises');
const fs = require('fs');
const path = require('path');
const { AppError } = require('./errors');
const { DATA_DIR, normalizeCookieInput, cookieLooksValid, looksLikeResponseHeaders, cookiePairs } = require('./xhs-auth');

const COOKIE_FILE = path.join(DATA_DIR, 'douyin-cookie.txt');

function envCookie() {
  return String(process.env.DOUYIN_COOKIE || '').trim();
}

async function getDouyinCookie() {
  const env = envCookie();
  if (env) return env;
  try {
    return (await fsp.readFile(COOKIE_FILE, 'utf8')).trim();
  } catch {
    return '';
  }
}

async function getDouyinCookieStatus() {
  const env = envCookie();
  const cookie = await getDouyinCookie();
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

async function saveDouyinCookie(raw) {
  const rawText = String(raw == null ? '' : raw);
  const cookie = normalizeCookieInput(rawText);
  if (!cookie) {
    throw new AppError('BAD_REQUEST', '没有收到 Cookie 内容', {
      hint: '把浏览器开发者工具里请求头 Cookie 那一行的值复制下来，粘贴到输入框里。',
    });
  }
  if (!cookieLooksValid(cookie)) {
    if (looksLikeResponseHeaders(rawText) || looksLikeResponseHeaders(cookie)) {
      throw new AppError('BAD_REQUEST', '这看起来是响应头（Response Headers），不是 Cookie', {
        title: '复制错位置了',
        hint: '需要的是同一面板里 Request Headers（请求标头）下的 cookie: 那一行，值是一长串 key=value; key2=value2（通常包含 sessionid、ttwid、passport_csrf_token 等）。简单办法：在左侧请求上右键 → Copy → Copy as cURL (bash)，把整段粘进来，会自动提取 Cookie。',
      });
    }
    throw new AppError('BAD_REQUEST', 'Cookie 格式看起来不对', {
      hint: '正确形式类似 ttwid=xxxx; sessionid=xxxx; passport_csrf_token=xxxx。只粘贴 Cookie 的值，或者直接粘整段 Copy as cURL (bash) 的内容。',
      detail: `length=${cookie.length}`,
    });
  }
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(COOKIE_FILE, cookie, 'utf8');
  return getDouyinCookieStatus();
}

async function clearDouyinCookie() {
  try {
    await fsp.unlink(COOKIE_FILE);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  return getDouyinCookieStatus();
}

module.exports = {
  COOKIE_FILE,
  getDouyinCookie,
  getDouyinCookieStatus,
  saveDouyinCookie,
  clearDouyinCookie,
};
