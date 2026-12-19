'use strict';

const { AppError } = require('./errors');

const IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/** 允许服务端代为访问的资源域名（同时也是 /api/asset、/api/download、/api/zip 的白名单） */
const ALLOWED_HOST_SUFFIXES = [
  'douyinpic.com',
  'douyinvod.com',
  'douyinstatic.com',
  'douyin.com',
  'iesdouyin.com',
  'byteimg.com',
  'bytecdn.cn',
  'ibytedtos.com',
  'zjcdn.com',
  'snssdk.com',
  'xhscdn.com',
  'xiaohongshu.com',
  'xhslink.com',
  'mdn.mozilla.net', // 内置示例视频（MDN CC0 在线短片）
];

function hostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  return ALLOWED_HOST_SUFFIXES.some((s) => h === s || h.endsWith('.' + s));
}

/** 下载/预览入口的 URL 校验：只放行白名单域名，或本站的示例素材 */
function isAllowedAssetUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  if (s.startsWith('/demo-assets/') && !s.includes('..')) return true;
  let u;
  try {
    u = new URL(s);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  return hostAllowed(u.hostname);
}

/**
 * 手动跟随重定向的请求，返回 { status, headers, body, finalUrl, chain }
 * chain 记录每一跳的 URL，方便从短链里找作品 ID。
 */
async function request(url, opts = {}) {
  const {
    headers = {},
    timeout = 12000,
    maxRedirects = 6,
    signal: outerSignal,
  } = opts;

  let current = url;
  const chain = [];
  let res = null;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    chain.push(current);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    const onOuterAbort = () => ctrl.abort();
    if (outerSignal) outerSignal.addEventListener('abort', onOuterAbort, { once: true });

    try {
      res = await fetch(current, {
        redirect: 'manual',
        headers: {
          'User-Agent': DESKTOP_UA,
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
          ...headers,
        },
        signal: ctrl.signal,
      });
    } catch (err) {
      if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
        if (outerSignal && outerSignal.aborted) {
          throw new AppError('TIMEOUT', '解析超时，请稍后重试', { status: 504 });
        }
        throw new AppError('TIMEOUT', '平台响应超时', {
          hint: '网络较慢或平台限流，稍等几秒再试一次。',
        });
      }
      throw new AppError('NETWORK', '无法连接到平台服务器', {
        hint: '请检查本机网络或代理设置；如果开了代理，确认 Node 进程也走代理。',
        detail: String((err && err.cause && err.cause.code) || (err && err.message) || err),
      });
    } finally {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
    }

    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      // 丢弃重定向响应体，避免占用连接
      try {
        await res.arrayBuffer();
      } catch {
        /* ignore */
      }
      if (hop === maxRedirects) break;
      current = new URL(loc, current).toString();
      continue;
    }
    break;
  }

  let body = '';
  try {
    body = await res.text();
  } catch {
    body = '';
  }

  return { status: res.status, headers: res.headers, body, finalUrl: current, chain };
}

/**
 * 拉取二进制资源（图片 / 视频），带超时与体积上限。
 */
async function fetchBuffer(url, opts = {}) {
  const {
    headers = {},
    timeout = 20000,
    maxBytes = 160 * 1024 * 1024,
    signal: outerSignal,
  } = opts;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const onOuterAbort = () => ctrl.abort();
  if (outerSignal) outerSignal.addEventListener('abort', onOuterAbort, { once: true });

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': IOS_UA,
        Accept: '*/*',
        ...headers,
      },
      signal: ctrl.signal,
    });

    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      throw new AppError('BAD_DOWNLOAD', `资源返回 ${res.status}`, {
        hint: '原图链接可能已过期，重新解析一次通常可以拿到新的地址。',
      });
    }

    const contentType = res.headers.get('content-type') || '';
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      throw new AppError('BAD_DOWNLOAD', '文件体积超过上限', { hint: '已跳过过大的资源。' });
    }

    // 分块读取，超过上限立即中止，防止被超大文件拖垮
    const buf = await readCapped(res, maxBytes);
    return { buffer: buf, contentType, finalUrl: res.url || url };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw new AppError('TIMEOUT', '下载资源超时');
    }
    throw new AppError('BAD_DOWNLOAD', '资源下载失败', {
      detail: String((err && err.cause && err.cause.code) || (err && err.message) || err),
    });
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

async function readCapped(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new AppError('BAD_DOWNLOAD', '文件体积超过上限');
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

/** 以流的方式转发远程资源（预览用，不落盘） */
async function streamRemote(url, opts = {}) {
  const { headers = {}, timeout = 25000, signal } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });

  let res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': IOS_UA,
        Accept: 'image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8',
        ...headers,
      },
      signal: ctrl.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') throw new AppError('TIMEOUT', '资源请求超时', { status: 504 });
    throw new AppError('BAD_DOWNLOAD', '资源请求失败', { status: 502 });
  }

  if (!res.ok) {
    clearTimeout(timer);
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    throw new AppError('BAD_DOWNLOAD', `资源返回 ${res.status}`, { status: res.status === 404 ? 404 : 502 });
  }
  return { res, done: () => clearTimeout(timer) };
}

module.exports = {
  IOS_UA,
  ANDROID_UA,
  DESKTOP_UA,
  hostAllowed,
  isAllowedAssetUrl,
  request,
  fetchBuffer,
  streamRemote,
};
