'use strict';

/**
 * 图析 · 本地服务
 * - 静态站点：public/
 * - POST /api/parse     解析抖音 / 小红书作品
 * - GET  /api/asset     代理预览远端的图片 / 视频（白名单域名）
 * - GET  /api/download  单文件下载（带正确的文件名与扩展名）
 * - POST /api/zip       批量打包下载
 * 零第三方依赖，Node >= 18。
 */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Readable } = require('stream');

const { AppError, titleOf } = require('./lib/errors');
const { parseWork } = require('./lib/parse');
const { parseUserMore } = require('./lib/douyin-user');
const { parseXhsUserMore } = require('./lib/xhs-user');
const { getDemo } = require('./lib/demo');
const { isAllowedAssetUrl, hostAllowed, streamRemote, fetchBuffer } = require('./lib/http');
const { buildZip } = require('./lib/zip');
const { safeFilename, extFromMime, replaceExt, cleanText } = require('./lib/text');
const { getXhsCookieStatus, saveXhsCookie, clearXhsCookie, normalizeCookieInput } = require('./lib/xhs-auth');
const { getDouyinCookieStatus, saveDouyinCookie, clearDouyinCookie } = require('./lib/douyin-auth');

const PUBLIC_DIR = path.join(__dirname, 'public');
const PREFERRED_PORT = Number(process.env.PORT) || 8787;
// 本地直接运行时只监听 127.0.0.1；被云平台托管时会注入 PORT，此时监听 0.0.0.0 供反向代理访问
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/* ------------------------------------------------------------------ */
/* 基础工具                                                             */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  if (res.headersSent) return res.end();
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}

function errorStatus(err) {
  if (!(err instanceof AppError)) return 500;
  if (err.status && err.status !== 400) return err.status;
  switch (err.code) {
    case 'EMPTY_INPUT':
    case 'INVALID_LINK':
    case 'UNSUPPORTED_PLATFORM':
    case 'BAD_REQUEST':
      return 400;
    case 'NOT_FOUND':
      return 404;
    case 'UNAVAILABLE':
      return 403;
    case 'BLOCKED':
      return 429;
    case 'TIMEOUT':
      return 504;
    case 'PARSE_FAILED':
    case 'UPSTREAM':
    case 'NO_MEDIA':
    case 'BAD_DOWNLOAD':
      return 502;
    default:
      return 500;
  }
}

function errorPayload(err) {
  if (err instanceof AppError) {
    return {
      ok: false,
      error: {
        code: err.code,
        title: err.title || titleOf(err.code),
        message: err.message,
        hint: err.hint,
        detail: err.detail,
        platform: err.platform || '',
      },
    };
  }
  return {
    ok: false,
    error: {
      code: 'INTERNAL',
      title: titleOf('INTERNAL'),
      message: '服务内部错误',
      hint: '请查看运行服务的终端窗口里的报错信息，或重启服务后再试。',
      detail: String((err && err.message) || err),
      platform: '',
    },
  };
}

function readJsonBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new AppError('BAD_REQUEST', '请求体过大', { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new AppError('BAD_REQUEST', '请求体不是合法的 JSON'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

/** 只把白名单平台的页面当作 Referer 传给 CDN，避免把任意地址塞进请求头 */
function safeReferer(ref, fallback) {
  if (ref) {
    try {
      const u = new URL(ref);
      if (hostAllowed(u.hostname)) return u.origin + '/';
    } catch {
      /* ignore */
    }
  }
  return fallback;
}

/** 客户端断开时中止上游请求 */
function abortOnClose(req, res) {
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) ac.abort();
  });
  return ac.signal;
}

function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/* ------------------------------------------------------------------ */
/* 示例素材（SVG 即时生成）                                              */
/* ------------------------------------------------------------------ */

const POSTER_THEMES = {
  1: { a: '#ffb199', b: '#ff6a88', c: '#c9184a', label: '海边 · 日落', shape: 'sun' },
  2: { a: '#a8edea', b: '#5fb4d8', c: '#1d5c8f', label: '海边 · 浪', shape: 'wave' },
  3: { a: '#fceabb', b: '#f8b500', c: '#b35c00', label: '胶片 · 暖光', shape: 'sun' },
  4: { a: '#d4fc79', b: '#96e6a1', c: '#1f7a55', label: '草地 · 午后', shape: 'hill' },
  5: { a: '#e0c3fc', b: '#8ec5fc', c: '#4a55a2', label: '客厅 · 落地灯', shape: 'hill' },
  6: { a: '#ffe3e6', b: '#f3a6b3', c: '#b0525f', label: '奶油风 · 沙发', shape: 'wave' },
  7: { a: '#f5f7ff', b: '#c9d6ff', c: '#6b79c9', label: '挂画 · 白墙', shape: 'hill' },
  8: { a: '#ffe29f', b: '#ffa99f', c: '#e0567a', label: '地毯 · 抱枕', shape: 'sun' },
  9: { a: '#c1dfc4', b: '#9fc5b0', c: '#3f7a63', label: '窗边 · 绿植', shape: 'hill' },
};

function posterSvg(n) {
  const t = POSTER_THEMES[n] || POSTER_THEMES[1];
  const nn = String(n).padStart(2, '0');
  const shapes = {
    sun: `<circle cx="640" cy="360" r="190" fill="#fff" opacity=".22"/><circle cx="640" cy="360" r="110" fill="#fff" opacity=".34"/>
      <path d="M0 1010 C 180 850 330 900 470 960 C 610 1020 760 880 900 930 L900 1200 L0 1200 Z" fill="#000" opacity=".16"/>`,
    wave: `<path d="M0 760 C 160 690 300 840 480 760 C 660 680 780 810 900 740 L900 1200 L0 1200 Z" fill="#fff" opacity=".18"/>
      <path d="M0 880 C 170 810 320 950 500 880 C 680 810 790 930 900 870 L900 1200 L0 1200 Z" fill="#000" opacity=".14"/>`,
    hill: `<circle cx="700" cy="330" r="150" fill="#fff" opacity=".2"/>
      <path d="M0 950 C 200 800 380 830 520 900 C 680 980 780 900 900 920 L900 1200 L0 1200 Z" fill="#000" opacity=".17"/>
      <path d="M0 1060 C 220 960 420 1010 620 1050 C 760 1080 840 1050 900 1040 L900 1200 L0 1200 Z" fill="#000" opacity=".13"/>`,
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200" viewBox="0 0 900 1200" preserveAspectRatio="xMidYMid slice" role="img" aria-label="示例图片 ${n}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="${t.a}"/><stop offset=".55" stop-color="${t.b}"/><stop offset="1" stop-color="${t.c}"/>
</linearGradient>
</defs>
<rect width="900" height="1200" fill="url(#g)"/>
${shapes[t.shape] || shapes.hill}
<g font-family="'PingFang SC','Microsoft YaHei','Noto Sans SC',sans-serif" fill="#ffffff">
<text x="64" y="116" font-size="34" letter-spacing="6" opacity=".82">示例图片 ${nn}</text>
<text x="64" y="176" font-size="30" opacity=".6">${t.label}</text>
<text x="56" y="1120" font-size="190" font-weight="700" opacity=".95">${nn}</text>
<text x="292" y="1108" font-size="34" letter-spacing="4" opacity=".8">图析 · DEMO</text>
</g>
</svg>`;
}

function avatarSvg(kind) {
  const isA = kind !== 'b';
  const from = isA ? '#ff9a6c' : '#ff8fa3';
  const to = isA ? '#ff3d6e' : '#c9184a';
  const char = isA ? '岚' : '栗';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" role="img" aria-label="示例头像">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
<rect width="200" height="200" rx="100" fill="url(#g)"/>
<text x="100" y="132" text-anchor="middle" font-size="92" font-weight="700" fill="#fff" font-family="'PingFang SC','Microsoft YaHei',sans-serif">${char}</text>
</svg>`;
}

/* ------------------------------------------------------------------ */
/* 静态文件                                                             */
/* ------------------------------------------------------------------ */

async function serveFile(res, filePath, { method = 'GET', cache = 'no-cache', inline = false, downloadName = '' } = {}) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    sendText(res, 404, '404 · 页面不存在');
    return;
  }
  if (stat.isDirectory()) return serveFile(res, path.join(filePath, 'index.html'), { method, cache, inline });

  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
  };
  if (downloadName) headers['Content-Disposition'] = contentDisposition(downloadName);

  res.writeHead(200, headers);
  if (method === 'HEAD') return res.end();
  fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    sendText(res, 403, '403 · 禁止访问');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const cache = ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600';
  await serveFile(res, filePath, { method: req.method, cache });
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

async function handleParse(req, res) {
  const body = await readJsonBody(req);

  // 示例模式：不访问外网，直接返回内置数据或模拟错误
  if (body && typeof body.demo === 'string') {
    const data = getDemo(body.demo);
    sendJson(res, 200, { ok: true, data });
    return;
  }

  const input = String((body && body.input) || '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 50000);
  const started = Date.now();
  try {
    const data = await parseWork(input, ctrl.signal);
    const brief =
      data.type === 'homepage'
        ? `主页 ${data.works.length} 个作品（视频 ${data.works.filter((w) => w.type === 'video').length}）`
        : `${data.images.length}图/${data.liveCount}实况`;
    console.log(`[parse] ok  ${data.platform} ${data.type} ${data.type === 'homepage' ? data.secUid.slice(0, 16) + '…' : data.id} ${brief} ${Date.now() - started}ms`);
    sendJson(res, 200, { ok: true, data });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new AppError('TIMEOUT', '解析超时', { hint: '网络较慢或平台限流，稍后重试。' });
    }
    const payload = errorPayload(err);
    console.warn(`[parse] ${payload.error.code} ${payload.error.message} ${payload.error.detail || ''}`);
    sendJson(res, errorStatus(err), payload);
  } finally {
    clearTimeout(timer);
  }
}

/** 即时生成的示例素材（海报 / 头像），返回 Buffer；不是动态素材则返回 null */
function demoAssetBuffer(rel) {
  const poster = rel.match(/^poster-([1-9])\.svg$/);
  if (poster) return Buffer.from(posterSvg(Number(poster[1])), 'utf8');
  const avatar = rel.match(/^avatar-([a-z])\.svg$/);
  if (avatar) return Buffer.from(avatarSvg(avatar[1]), 'utf8');
  return null;
}

/** 从 /demo-assets/xxx 里取出安全的相对文件名；不合法返回 null */
function demoAssetRel(url) {
  const rel = String(url).replace(/^\/demo-assets\//, '').split('?')[0];
  if (!rel || !/^[a-z0-9._-]+$/i.test(rel) || rel.includes('..')) return null;
  return rel;
}

async function serveDemoAsset(req, res, pathname, u) {
  const rel = demoAssetRel(pathname);
  if (!rel) return sendText(res, 404, '404');
  const generated = demoAssetBuffer(rel);
  if (generated) {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Length': generated.length, 'Cache-Control': 'public, max-age=600' });
    return res.end(req.method === 'HEAD' ? undefined : generated);
  }
  // 其余示例素材（如示例实况视频）走静态文件，但只允许白名单扩展名
  const filePath = path.join(PUBLIC_DIR, 'demo-assets', rel);
  if (!filePath.startsWith(path.join(PUBLIC_DIR, 'demo-assets') + path.sep)) return sendText(res, 403, '403');
  const cache = 'public, max-age=3600';
  const downloadName = cleanText(u.searchParams.get('dl') || '');
  if (downloadName) {
    // 供 /api/download 内部复用：下载示例视频
    const ext = path.extname(rel);
    return serveFile(res, filePath, { method: req.method, cache: 'no-store', downloadName: safeFilename(downloadName) + ext });
  }
  return serveFile(res, filePath, { method: req.method, cache });
}

async function handleAsset(req, res, u) {
  const target = u.searchParams.get('url') || '';
  if (!isAllowedAssetUrl(target)) {
    throw new AppError('BAD_REQUEST', '不允许代理该资源地址', { status: 403 });
  }
  if (target.startsWith('/demo-assets/')) {
    const rel = demoAssetRel(target);
    if (!rel) throw new AppError('BAD_REQUEST', '资源名不合法', { status: 400 });
    const generated = demoAssetBuffer(rel);
    if (generated) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Length': generated.length, 'Cache-Control': 'public, max-age=600' });
      return res.end(req.method === 'HEAD' ? undefined : generated);
    }
    const filePath = path.join(PUBLIC_DIR, 'demo-assets', rel);
    return serveFile(res, filePath, { method: req.method, cache: 'public, max-age=600' });
  }

  const signal = abortOnClose(req, res);
  const { res: up, done } = await streamRemote(target, {
    headers: { Referer: safeReferer(u.searchParams.get('ref'), 'https://www.douyin.com/') },
    signal,
  });

  const headers = {
    'Content-Type': up.headers.get('content-type') || 'application/octet-stream',
    'Cache-Control': 'private, max-age=1800',
    'X-Content-Type-Options': 'nosniff',
  };
  const len = up.headers.get('content-length');
  if (len) headers['Content-Length'] = len;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    done();
    try {
      await up.body?.cancel();
    } catch {
      /* ignore */
    }
    return res.end();
  }
  const stream = Readable.fromWeb(up.body);
  stream.on('error', () => {
    done();
    res.destroy();
  });
  res.on('close', () => {
    done();
    stream.destroy();
  });
  stream.pipe(res);
}

async function handleDownload(req, res, u) {
  const target = u.searchParams.get('url') || '';
  if (!isAllowedAssetUrl(target)) {
    throw new AppError('BAD_REQUEST', '不允许下载该地址', { status: 403 });
  }
  const kind = u.searchParams.get('kind') === 'video' ? 'video' : 'image';
  const requested = safeFilename(u.searchParams.get('name') || (kind === 'video' ? 'video' : 'image'));
  const ref = safeReferer(u.searchParams.get('ref'), 'https://www.douyin.com/');

  // 示例素材直接从本地读，避免自己请求自己
  if (target.startsWith('/demo-assets/')) {
    const rel = demoAssetRel(target);
    if (!rel) throw new AppError('BAD_REQUEST', '资源名不合法');
    const generated = demoAssetBuffer(rel);
    if (generated) {
      const name = /\.[a-z0-9]{2,5}$/i.test(requested) ? requested : requested + '.svg';
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Content-Length': generated.length,
        'Content-Disposition': contentDisposition(name),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(req.method === 'HEAD' ? undefined : generated);
    }
    const filePath = path.join(PUBLIC_DIR, 'demo-assets', rel);
    const ext = path.extname(rel).toLowerCase();
    let name = /\.[a-z0-9]{2,5}$/i.test(requested) ? requested : requested + ext;
    return serveFile(res, filePath, { method: req.method, cache: 'no-store', downloadName: name });
  }

  let buffer;
  let contentType = '';
  try {
    const r = await fetchBuffer(target, { headers: { Referer: ref }, timeout: 45000 });
    buffer = r.buffer;
    contentType = r.contentType;
  } catch (err) {
    // 换一个 Referer 再试一次（有些 CDN 只认自家页面来源）
    const alt = ref.includes('xiaohongshu') ? 'https://www.xiaohongshu.com/' : 'https://www.douyin.com/';
    try {
      const r = await fetchBuffer(target, { headers: { Referer: alt }, timeout: 45000 });
      buffer = r.buffer;
      contentType = r.contentType;
    } catch {
      throw err;
    }
  }

  if (!buffer || !buffer.length) throw new AppError('BAD_DOWNLOAD', '下载到的文件为空');

  const ext = extFromMime(contentType);
  const filename = ext ? replaceExt(requested, ext) : requested;

  res.writeHead(200, {
    'Content-Type': contentType || 'application/octet-stream',
    'Content-Length': buffer.length,
    'Content-Disposition': contentDisposition(filename),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : buffer);
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

async function handleZip(req, res) {
  const body = await readJsonBody(req, 256 * 1024);
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) throw new AppError('BAD_REQUEST', '没有要打包的内容');
  if (rawItems.length > 80) throw new AppError('BAD_REQUEST', '一次最多打包 80 个文件');

  const items = rawItems.map((it, i) => ({
    url: String((it && it.url) || ''),
    kind: it && it.kind === 'video' ? 'video' : 'image',
    name: safeFilename((it && it.name) || `file-${i + 1}`),
    ref: safeReferer(it && it.ref, 'https://www.douyin.com/'),
  }));

  const bad = items.find((it) => !isAllowedAssetUrl(it.url));
  if (bad) throw new AppError('BAD_REQUEST', '打包列表里有不允许下载的地址', { status: 403 });

  const zipBase = safeFilename(String(body.name || '图析作品'), '图析作品');
  const started = Date.now();

  const results = await mapLimit(items, 4, async (it) => {
    try {
      if (it.url.startsWith('/demo-assets/')) {
        const rel = demoAssetRel(it.url);
        if (!rel) throw new AppError('BAD_REQUEST', '资源名不合法');
        const generated = demoAssetBuffer(rel);
        if (generated) return { ok: true, name: it.name, data: generated };
        const buf = await fsp.readFile(path.join(PUBLIC_DIR, 'demo-assets', rel));
        const ext = path.extname(rel).toLowerCase();
        const name = /\.[a-z0-9]{2,5}$/i.test(it.name) ? it.name : it.name + ext;
        return { ok: true, name, data: buf };
      }
      const { buffer, contentType } = await fetchBuffer(it.url, {
        headers: { Referer: it.ref },
        timeout: 45000,
      });
      const ext = extFromMime(contentType);
      const name = ext ? replaceExt(it.name, ext) : it.name;
      return { ok: true, name, data: buffer };
    } catch (err) {
      return { ok: false, name: it.name, reason: (err && err.message) || '下载失败' };
    }
  });

  const used = new Map();
  const entries = [];
  const failures = [];
  results.forEach((r, i) => {
    if (!r.ok) {
      failures.push(`${String(i + 1).padStart(2, '0')}  ${r.name}  原因：${r.reason}`);
      return;
    }
    let name = r.name;
    if (used.has(name)) {
      const n = used.get(name) + 1;
      used.set(name, n);
      const dot = name.lastIndexOf('.');
      name = dot > 0 ? `${name.slice(0, dot)}(${n})${name.slice(dot)}` : `${name}(${n})`;
    } else {
      used.set(name, 1);
    }
    entries.push({ name, data: r.data });
  });

  if (!entries.length) {
    throw new AppError('BAD_DOWNLOAD', '所有文件都下载失败了', {
      hint: '原图链接可能已过期，重新解析一次后再打包。',
      detail: failures.join(' | ').slice(0, 500),
    });
  }
  if (failures.length) {
    const note = `以下 ${failures.length} 个文件没有下载成功（共 ${results.length} 个）：\r\n\r\n${failures.join('\r\n')}\r\n\r\n可以重新解析作品后再试。\r\n`;
    entries.push({ name: '_未下载成功清单.txt', data: Buffer.from('\ufeff' + note, 'utf8') });
  }

  const zip = buildZip(entries);
  const filename = `${zipBase}.zip`;
  console.log(`[zip] ${entries.length} files, ${(zip.length / 1048576).toFixed(1)}MB, ${Date.now() - started}ms`);
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Length': zip.length,
    'Content-Disposition': contentDisposition(filename),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(zip);
}

async function handleUserMore(req, res) {
  const body = await readJsonBody(req, 64 * 1024);
  const platform = String((body && body.platform) || 'douyin').toLowerCase() === 'xhs' ? 'xhs' : 'douyin';
  const cursor = String((body && body.cursor) || '');
  if (!cursor) {
    throw new AppError('BAD_REQUEST', '缺少 cursor 参数', { hint: '从主页解析结果里带上来的参数不完整，重新解析一次主页再点加载更多。' });
  }
  const started = Date.now();

  if (platform === 'xhs') {
    const userId = String((body && (body.userId || body.secUid)) || '').toLowerCase();
    if (!/^[0-9a-f]{24}$/.test(userId)) {
      throw new AppError('BAD_REQUEST', '缺少小红书 user_id 参数', { hint: '重新解析一次小红书主页再点加载更多。' });
    }
    const data = await parseXhsUserMore(userId, cursor, {});
    console.log(`[user-more] xhs ${userId.slice(0, 8)}… cursor=${cursor} → ${data.works.length} 篇笔记, hasMore=${data.hasMore}${data.exhausted ? ' (未触发下一页)' : ''} ${Date.now() - started}ms`);
    return sendJson(res, 200, { ok: true, data });
  }

  const secUid = String((body && body.secUid) || '');
  if (!/^MS4wLjABAAAA[\w-]{10,}$/.test(secUid)) {
    throw new AppError('BAD_REQUEST', '缺少 sec_uid 参数', { hint: '从主页解析结果里带上来的参数不完整，重新解析一次主页再点加载更多。' });
  }
  const data = await parseUserMore(secUid, cursor, {});
  console.log(`[user-more] douyin ${secUid.slice(0, 14)}… cursor=${cursor} → ${data.works.length} 个作品, hasMore=${data.hasMore}${data.exhausted ? ' (未触发下一页)' : ''} ${Date.now() - started}ms`);
  sendJson(res, 200, { ok: true, data });
}

/* ------------------------------------------------------------------ */
/* 路由分发                                                             */
/* ------------------------------------------------------------------ */

async function handle(req, res) {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = u.pathname;
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET,POST,HEAD,OPTIONS' });
    return res.end();
  }

  if (p === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'tuxi', time: Date.now() });
  }
  if (p === '/api/xhs-status') {
    if (method !== 'GET') return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 GET' } });
    return sendJson(res, 200, { ok: true, ...(await getXhsCookieStatus()) });
  }
  if (p === '/api/xhs-cookie') {
    if (method === 'POST') {
      const body = await readJsonBody(req, 256 * 1024);
      const raw = body && body.cookie;
      const status = await saveXhsCookie(raw);
      // 用户粘的是整段 cURL / 请求头，而不是纯 Cookie 值时告诉前端“已自动提取”
      const converted = !!raw && String(raw).trim() !== normalizeCookieInput(raw);
      console.log(`[xhs-cookie] saved ${status.pairs} pairs, ${status.length} chars${converted ? ' (extracted from pasted text)' : ''}`);
      return sendJson(res, 200, { ok: true, converted, ...status });
    }
    if (method === 'DELETE') {
      const status = await clearXhsCookie();
      console.log('[xhs-cookie] cleared local cookie file');
      return sendJson(res, 200, { ok: true, ...status });
    }
    return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 POST 或 DELETE' } });
  }
  if (p === '/api/douyin-status') {
    if (method !== 'GET') return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 GET' } });
    return sendJson(res, 200, { ok: true, ...(await getDouyinCookieStatus()) });
  }
  if (p === '/api/douyin-cookie') {
    if (method === 'POST') {
      const body = await readJsonBody(req, 256 * 1024);
      const raw = body && body.cookie;
      const status = await saveDouyinCookie(raw);
      const converted = !!raw && String(raw).trim() !== normalizeCookieInput(raw);
      console.log(`[douyin-cookie] saved ${status.pairs} pairs, ${status.length} chars${converted ? ' (extracted from pasted text)' : ''}`);
      return sendJson(res, 200, { ok: true, converted, ...status });
    }
    if (method === 'DELETE') {
      const status = await clearDouyinCookie();
      console.log('[douyin-cookie] cleared local cookie file');
      return sendJson(res, 200, { ok: true, ...status });
    }
    return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 POST 或 DELETE' } });
  }
  if (p === '/api/parse') {
    if (method !== 'POST') return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 POST' } });
    return handleParse(req, res);
  }
  if (p === '/api/user-more') {
    if (method !== 'POST') return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 POST' } });
    return handleUserMore(req, res);
  }
  if (p === '/api/asset') {
    if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 GET' } });
    return handleAsset(req, res, u);
  }
  if (p === '/api/download') {
    if (method !== 'GET' && method !== 'HEAD') return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 GET' } });
    return handleDownload(req, res, u);
  }
  if (p === '/api/zip') {
    if (method !== 'POST') return sendJson(res, 405, { ok: false, error: { code: 'BAD_REQUEST', message: '请使用 POST' } });
    return handleZip(req, res);
  }
  if (p.startsWith('/api/')) {
    return sendJson(res, 404, { ok: false, error: { code: 'BAD_REQUEST', title: '接口不存在', message: `未知接口 ${p}`, hint: '', detail: '' } });
  }

  if (method !== 'GET' && method !== 'HEAD') return sendText(res, 405, '405 · 方法不允许');

  if (p.startsWith('/demo-assets/')) return serveDemoAsset(req, res, p, u);
  return serveStatic(req, res, p);
}

const server = http.createServer((req, res) => {
  res.on('error', () => {});
  Promise.resolve()
    .then(() => handle(req, res))
    .catch((err) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const payload = errorPayload(err);
      if (!(err instanceof AppError)) console.error('[error]', err);
      sendJson(res, errorStatus(err), payload);
    });
});

/* ------------------------------------------------------------------ */
/* 启动（端口被占用时自动顺延）                                          */
/* ------------------------------------------------------------------ */

function listen(port, attemptsLeft) {
  const onError = (err) => {
    if (err && err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      console.log(`端口 ${port} 被占用，尝试 ${port + 1} …`);
      listen(port + 1, attemptsLeft - 1);
    } else {
      console.error('启动失败：', err);
      process.exit(1);
    }
  };
  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    const url = `http://localhost:${port}`;
    console.log('');
    console.log('  图析 · 抖音 / 小红书图文解析');
    console.log(`  ➜  打开浏览器访问： ${url}`);
    console.log(`  ➜  仅监听本机 ${HOST}，Ctrl+C 结束`);
    console.log('');
  });
}

listen(PREFERRED_PORT, 20);
