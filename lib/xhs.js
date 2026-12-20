'use strict';

const { request, DESKTOP_UA, IOS_UA } = require('./http');
const { AppError } = require('./errors');
const { extractAssignedJson, jsLiteralToJson, cleanText, shortTitle, parseCount } = require('./text');
const { getXhsCookie } = require('./xhs-auth');

const ID_PATH_RE = /\/(?:explore|discovery\/item|search_result|note|item)\/([0-9a-f]{24})/i;
const ID_QUERY_RE = /[?&](?:noteId|note_id|id)=([0-9a-f]{24})/i;

function findNoteId(text) {
  if (!text) return null;
  const s = String(text);
  const m = s.match(ID_PATH_RE) || s.match(ID_QUERY_RE);
  return m ? m[1].toLowerCase() : null;
}

function uniqUrls(list) {
  const seen = new Set();
  const out = [];
  for (const u of list) {
    if (typeof u !== 'string') continue;
    const s = u.trim();
    if (!/^https?:\/\//i.test(s)) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** 短链 / 带参链接 → 笔记 ID 与 xsec_token */
async function resolveNote(rawUrl, signal) {
  let finalUrl = rawUrl;
  let id = findNoteId(rawUrl);
  let xsecToken = '';

  try {
    const parsed = new URL(rawUrl);
    xsecToken = parsed.searchParams.get('xsec_token') || '';
    const isShort = /(^|\.)xhslink\.com$/i.test(parsed.hostname);
    if (isShort || !id) {
      const r = await request(rawUrl, {
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'text/html,application/xhtml+xml' },
        timeout: 11000,
        signal,
      });
      finalUrl = r.finalUrl || rawUrl;
      if (!findNoteId(finalUrl)) {
        const m = r.body.match(/https?:\/\/[^"'\s<>]*?(?:xiaohongshu\.com|xhslink\.com)[^"'\s<>]*/i);
        if (m) finalUrl = m[0].replace(/&amp;/g, '&');
      }
      const chainId = [...r.chain].reverse().map(findNoteId).find(Boolean);
      id = findNoteId(finalUrl) || chainId;
      try {
        const fu = new URL(finalUrl);
        xsecToken = fu.searchParams.get('xsec_token') || xsecToken;
      } catch {
        /* ignore */
      }
      if (!id && (r.status === 404 || r.status === 410)) {
        throw new AppError('NOT_FOUND', '短链接已失效，笔记可能已被删除', {
          hint: '回 App 重新复制一次分享链接。',
        });
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('INVALID_LINK', '小红书链接无法识别', {
      hint: '确认复制的是作品分享链接（xhslink.com 或 xiaohongshu.com/explore/…）。',
    });
  }

  if (!id) {
    throw new AppError('NOT_FOUND', '无法从链接中定位笔记', {
      hint: '确认复制的是单篇笔记的分享链接，而不是主页或搜索页链接。',
      detail: 'finalUrl=' + finalUrl,
    });
  }
  return { id, xsecToken };
}

const XHS_ERROR_MAP = {
  '300031': [
    'UNAVAILABLE',
    '当前笔记暂时无法浏览',
    '笔记可能已删除、设为私密或仅好友可见；也可能是链接里的访问参数已过期，回 App 重新复制分享链接再试。',
  ],
  '300011': ['UNAVAILABLE', '笔记正在审核中', '审核通过后再来解析。'],
  '300012': ['UNAVAILABLE', '笔记已被作者删除', '换一篇公开笔记试试。'],
  '300013': ['UNAVAILABLE', '笔记仅作者自己可见', '外部无法访问该笔记。'],
  '-510001': ['UNAVAILABLE', '笔记状态异常，暂时无法查看', '稍后再试，或换一篇公开笔记。'],
};

/**
 * 识别小红书重定向链里的信号：
 * - error_code=300031 这类是明确的“笔记不可浏览”，不用再试别的页面形态
 * - 跳到 /login、/website-login、captcha 则是登录 / 验证墙，带上 Cookie 往往能过
 */
function classifyXhsUrl(link) {
  let u;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  const code = u.searchParams.get('error_code');
  if (code) {
    const msg = u.searchParams.get('error_msg');
    if (XHS_ERROR_MAP[code]) {
      const [c, m, hint] = XHS_ERROR_MAP[code];
      return {
        kind: 'error',
        err: new AppError(c, m, { hint, detail: `error_code=${code}${msg ? ' ' + msg : ''}` }),
      };
    }
    return {
      kind: 'error',
      err: new AppError('UNAVAILABLE', msg || '当前笔记暂时无法浏览', {
        hint: '回 App 重新复制分享链接；链接过期或笔记不可见都会出现这个提示。',
        detail: `error_code=${code}`,
      }),
    };
  }
  if (u.hostname === 'www.xiaohongshu.com' || u.hostname === 'xiaohongshu.com') {
    if (/captcha/i.test(u.pathname)) return { kind: 'captcha', detail: `captcha @ ${u.pathname}` };
    if (/^\/(website-login|login)(\/|$)/i.test(u.pathname)) return { kind: 'login', detail: `login @ ${u.pathname}` };
  }
  return null;
}

function findRedirectSignal(links) {
  for (let i = links.length - 1; i >= 0; i--) {
    const hit = classifyXhsUrl(links[i]);
    if (hit) return hit;
  }
  return null;
}

function blockedError(withCookie, detail) {
  if (withCookie) {
    return new AppError('BLOCKED', '小红书仍要求登录或完成验证', {
      title: '登录态无效或网络被风控',
      hint: '已经带上本机保存的小红书 Cookie，但平台还是要登录/验证：Cookie 可能过期了，重新登录 xiaohongshu.com 后再复制一次保存；也可能当前网络被临时风控，等几分钟再试。',
      detail: `${detail} · 已带 Cookie`,
    });
  }
  return new AppError('BLOCKED', '小红书要求登录后才能查看', {
    title: '需要登录或验证',
    hint: '小红书网页版对未登录请求经常要求登录或人机验证。点下方「配置小红书 Cookie」，把你浏览器里已登录小红书的 Cookie 粘进来，成功率会高很多；或者换手机热点等网络后再试。',
    detail: `${detail} · 未带 Cookie`,
  });
}

/** 在状态树里按 noteId 找到笔记对象 */
function findNote(state, id) {
  const map = state && state.note && state.note.noteDetailMap;
  if (map && typeof map === 'object') {
    if (map[id] && map[id].note) return map[id].note;
    for (const key of Object.keys(map)) {
      const n = map[key] && map[key].note;
      if (n && n.noteId === id) return n;
    }
    for (const key of Object.keys(map)) {
      const n = map[key] && map[key].note;
      // 只接受 noteId 匹配（或老结构里没有 noteId）的笔记；页面里顺带的其他推荐笔记不算
      if (n && (!n.noteId || String(n.noteId).toLowerCase() === id) && Array.isArray(n.imageList) && n.imageList.length) return n;
      if (n && (!n.noteId || String(n.noteId).toLowerCase() === id) && n.video) return n;
    }
  }
  // 兜底：整棵树深搜
  let found = null;
  const walk = (node, depth) => {
    if (found || !node || typeof node !== 'object' || depth > 8) return;
    if (node.noteId === id && (Array.isArray(node.imageList) || node.video)) {
      found = node;
      return;
    }
    for (const key of Object.keys(node)) walk(node[key], depth + 1);
  };
  walk(state, 0);
  return found;
}

function sceneScore(scene) {
  if (scene === 'WB_DFT') return 3;
  if (scene === 'WB_PRV') return 2;
  return 1;
}

function pickXhsImageUrls(img) {
  const urls = [];
  if (Array.isArray(img.infoList)) {
    [...img.infoList]
      .sort((a, b) => sceneScore(b && b.imageScene) - sceneScore(a && a.imageScene))
      .forEach((it) => {
        if (it && it.url) urls.push(it.url);
      });
  }
  for (const key of ['urlDefault', 'url', 'urlPre', 'urlSrc']) {
    if (img[key]) urls.push(img[key]);
  }
  return uniqUrls(urls);
}

function pickXhsLive(img) {
  // 实况图：img.livePhoto 为 true / "true"，视频流在 img.stream（新版是 JSON 字符串，键为 EF4/EF5…，地址字段 masterUrl / master_url）
  let stream = img.stream;
  if (typeof stream === 'string') {
    if (!stream.trim() || stream.trim() === '{}') return null;
    try {
      stream = JSON.parse(stream);
    } catch {
      return null;
    }
  }
  if (!stream || typeof stream !== 'object') return null;
  const cands = [];
  for (const codec of Object.keys(stream)) {
    const arr = stream[codec];
    if (!Array.isArray(arr)) continue;
    for (const it of arr) {
      if (!it || typeof it !== 'object') continue;
      const url = it.masterUrl || it.master_url || '';
      if (!url) continue;
      cands.push({
        url,
        backups: it.backupUrls || it.backup_urls || [],
        width: Number(it.width) || 0,
        height: Number(it.height) || 0,
        size: Number(it.size) || 0,
      });
    }
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.width * b.height - a.width * a.height || b.size - a.size);
  const best = cands[0];
  const backups = [];
  for (const x of cands.slice(1)) backups.push(x.url, ...x.backups);
  for (const b of best.backups) backups.push(b);
  return {
    url: best.url,
    backups: [...new Set(backups)].filter((u) => u && u !== best.url),
    duration: Number(img.videoDuration || img.video_duration || 0) || 0,
  };
}

function pickXhsVideo(note) {
  const video = note.video;
  if (!video || typeof video !== 'object') return null;
  /** 收集一份 stream 对象里的所有流（兼容 h264/h265/av1 与新的 EF4/EF5… 编号，以及 masterUrl / master_url 两种命名） */
  const collect = (stream, sink) => {
    if (!stream || typeof stream !== 'object') return;
    for (const codec of Object.keys(stream)) {
      const arr = stream[codec];
      if (!Array.isArray(arr)) continue;
      for (const it of arr) {
        if (!it || typeof it !== 'object') continue;
        const url = it.masterUrl || it.master_url || '';
        if (!url) continue;
        sink.push({
          url,
          backups: it.backupUrls || it.backup_urls || [],
          width: Number(it.width) || 0,
          height: Number(it.height) || 0,
          size: Number(it.size) || 0,
          duration: Number(it.duration) || 0,
        });
      }
    }
  };
  const streams = [];
  if (video.media && video.media.stream) streams.push(video.media.stream);
  if (video.mediaV2) {
    try {
      const mv2 = typeof video.mediaV2 === 'string' ? JSON.parse(video.mediaV2) : video.mediaV2;
      if (mv2 && mv2.stream) streams.push(mv2.stream);
      if (mv2 && mv2.video && mv2.video.stream) streams.push(mv2.video.stream);
    } catch {
      /* mediaV2 不是合法 JSON 就跳过，继续用旧结构 */
    }
  }
  const found = [];
  for (const s of streams) collect(s, found);
  const seen = new Set();
  const uniq = found.filter((x) => {
    if (seen.has(x.url)) return false;
    seen.add(x.url);
    return true;
  });
  if (!uniq.length) return null;
  // 清晰度高的优先：先比像素数，再比体积
  uniq.sort((a, b) => b.width * b.height - a.width * a.height || b.size - a.size);
  const best = uniq[0];
  const backups = [];
  for (const x of uniq.slice(1)) backups.push(x.url, ...x.backups);
  for (const b of best.backups) backups.push(b);
  const cover =
    (video.image && (video.image.firstFrame || video.image.thumbnail)) ||
    (video.media && video.media.video && video.media.video.firstFrame) ||
    '';
  return {
    url: best.url,
    backups: [...new Set(backups)],
    cover,
    duration: Number(video.capa && video.capa.duration) || Math.round(best.duration / 1000) || 0,
    width: Number(video.capa && video.capa.width) || best.width || 0,
    height: Number(video.capa && video.capa.height) || best.height || 0,
  };
}

function normalizeNote(note, ctx) {
  const user = note.user || {};
  const interact = note.interactInfo || {};
  const title = cleanText(note.title || '');
  const desc = cleanText(note.desc || '');
  const images = [];

  (Array.isArray(note.imageList) ? note.imageList : []).forEach((img) => {
    if (!img || typeof img !== 'object') return;
    const urls = pickXhsImageUrls(img);
    if (!urls.length) return;
    const live = pickXhsLive(img);
    images.push({
      index: images.length + 1,
      url: urls[0],
      backups: urls.slice(1),
      width: Number(img.width || 0),
      height: Number(img.height || 0),
      live: live || null,
    });
  });

  const video = pickXhsVideo(note);
  // 新版视频笔记的 imageList 里也会带一张封面图，有视频流时按视频处理，别把它当图文
  const isVideoPost = !!video;
  const isImagePost = !isVideoPost && images.length > 0;
  if (!isImagePost && !video) {
    throw new AppError('NO_MEDIA', '这篇笔记里没有找到图片或视频', {
      hint: '可能是纯文字笔记或平台限制的内容，换一篇图文笔记试试。',
    });
  }

  const nickname = cleanText(user.nickname || user.nickName || '') || '小红书用户';
  const tagsFromList = Array.isArray(note.tagList)
    ? note.tagList.map((t) => cleanText((t && t.name) || '')).filter(Boolean)
    : [];
  const tagsFromDesc = (desc.match(/#[^\s#]+/g) || []).map((t) => t.replace(/^#/, ''));
  const publishedAt = Number(note.time) || Number(note.lastUpdateTime) || null;

  return {
    platform: 'xhs',
    platformName: '小红书',
    type: isImagePost ? 'images' : 'video',
    id: ctx.id,
    sourceUrl: ctx.sourceUrl,
    pageUrl: `https://www.xiaohongshu.com/explore/${ctx.id}`,
    title: title || shortTitle(desc) || `${nickname}的笔记`,
    desc: desc || title,
    tags: [...new Set([...tagsFromList, ...tagsFromDesc])],
    author: {
      nickname,
      avatar: user.avatar || user.image || '',
      handle: user.redId || user.xhsId || user.userId || '',
      uid: user.userId || '',
      signature: cleanText(user.desc || ''),
    },
    stats: {
      likes: parseCount(interact.likedCount),
      comments: parseCount(interact.commentCount),
      collects: parseCount(interact.collectedCount),
      shares: parseCount(interact.shareCount),
      plays: null,
    },
    publishedAt,
    ipLocation: cleanText(note.ipLocation || ''),
    images: isImagePost ? images : [],
    video: isImagePost ? null : video,
    liveCount: images.filter((img) => img.live).length,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/**
 * 构造候选页面形态：不同入口 / UA 对未登录请求的拦截策略不同，逐个尝试直到拿到笔记。
 * 有 Cookie 时优先带 Cookie 的桌面版，其次带 Cookie 的移动端；没有 Cookie 时先试移动端发现页。
 */
function buildVariants(id, xsecToken, cookie) {
  const withToken = (base, source) =>
    xsecToken ? `${base}?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=${source}` : base;

  const desktop = withToken(`https://www.xiaohongshu.com/explore/${id}`, 'pc_share');
  const mobile = withToken(`https://www.xiaohongshu.com/discovery/item/${id}`, 'app_share');

  const list = [];
  if (cookie) {
    list.push({ name: 'desktop+cookie', ua: DESKTOP_UA, url: desktop, cookie });
    list.push({ name: 'mobile+cookie', ua: IOS_UA, url: mobile, cookie });
    list.push({ name: 'desktop', ua: DESKTOP_UA, url: desktop, cookie: '' });
  } else {
    list.push({ name: 'mobile', ua: IOS_UA, url: mobile, cookie: '' });
    list.push({ name: 'desktop', ua: DESKTOP_UA, url: desktop, cookie: '' });
  }
  return list;
}

async function attemptVariant(v, id, signal) {
  const headers = {
    'User-Agent': v.ua,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
    Referer: 'https://www.xiaohongshu.com/',
    'Upgrade-Insecure-Requests': '1',
  };
  if (v.cookie) headers.Cookie = v.cookie;

  let r;
  try {
    r = await request(v.url, { headers, timeout: 12000, signal, maxRedirects: 5 });
  } catch (err) {
    return { ok: false, kind: 'net', err };
  }

  const withCookie = !!v.cookie;
  const tag = `[${v.name}]`;

  if (r.status === 429 || r.status === 461) {
    return { ok: false, kind: 'login', err: blockedError(withCookie, `${tag} HTTP ${r.status}`) };
  }
  if (r.status === 404 || r.status === 410) {
    return {
      ok: false,
      kind: 'unavailable',
      err: new AppError('NOT_FOUND', '笔记不存在或已被删除', { hint: '确认链接对应的笔记仍然公开。', detail: `${tag} HTTP ${r.status}` }),
    };
  }
  if (r.status >= 500) {
    return {
      ok: false,
      kind: 'upstream',
      err: new AppError('UPSTREAM', `小红书页面返回 ${r.status}`, { hint: '平台服务暂时不稳定，稍后重试。', detail: `${tag} HTTP ${r.status}` }),
    };
  }

  // 先看重定向链：跳到登录页 / 验证码 / 明确错误页时，页面里的状态数据不能信
  const hit = findRedirectSignal([...r.chain, r.finalUrl]);
  if (hit && hit.kind === 'error') return { ok: false, kind: 'unavailable', err: hit.err };
  if (hit && (hit.kind === 'login' || hit.kind === 'captcha')) {
    return { ok: false, kind: 'login', err: blockedError(withCookie, `${tag} ${hit.detail}`) };
  }

  const rawState = extractAssignedJson(r.body, 'window.__INITIAL_STATE__');
  if (!rawState) {
    if (r.status >= 300 && r.status < 400) {
      return { ok: false, kind: 'login', err: blockedError(withCookie, `${tag} HTTP ${r.status} → ${r.finalUrl}`) };
    }
    const head = r.body.slice(0, 12000);
    if (/captcha|website-login|扫码登录|请登录|登录后查看|安全验证|完成验证/i.test(head)) {
      return { ok: false, kind: 'login', err: blockedError(withCookie, `${tag} 页面要求登录/验证`) };
    }
    return {
      ok: false,
      kind: 'parse',
      err: new AppError('PARSE_FAILED', '小红书页面里没有找到笔记数据', {
        hint: '平台可能调整了页面结构，或者这篇笔记不提供网页版。',
        detail: `${tag} HTTP ${r.status}, ${r.body.length} bytes, finalUrl=${r.finalUrl}`,
      }),
    };
  }

  let state;
  try {
    // __INITIAL_STATE__ 里混有 undefined / new Set([]) / new Map() 等 JS 字面量，先转成合法 JSON
    state = JSON.parse(jsLiteralToJson(rawState));
  } catch (err) {
    return {
      ok: false,
      kind: 'parse',
      err: new AppError('PARSE_FAILED', '小红书页面数据无法解析', {
        hint: '页面里的数据结构可能变了，稍后重试；如果一直失败，把下面的技术细节发给开发者。',
        detail: `${String(err.message || err)} | 状态数据开头：${rawState.slice(0, 160)}`,
      }),
    };
  }

  const note = findNote(state, id);
  if (!note) {
    const head = r.body.slice(0, 12000);
    if (/captcha|验证/i.test(head)) {
      return { ok: false, kind: 'login', err: blockedError(withCookie, `${tag} 状态数据里没有笔记，页面含验证标记`) };
    }
    return {
      ok: false,
      kind: 'no-note',
      err: new AppError('UNAVAILABLE', '笔记内容未在页面中返回', {
        hint: withCookie
          ? '已经带上 Cookie，但仍没拿到笔记内容：可能是笔记被设为私密 / 仅好友可见 / 正在审核，或需要到 App 里重新复制分享链接。'
          : '这篇笔记可能需要登录后才能查看，或已设为私密、正在审核。点下方「配置小红书 Cookie」后再试；或回 App 重新复制分享链接。',
        detail: `${tag} 状态数据解析成功，但 noteDetailMap 里没有 ${id}`,
      }),
    };
  }

  return { ok: true, note };
}

/**
 * 解析小红书笔记（图文 / 实况图 / 视频）。
 * 小红书网页端对未登录请求经常要求登录或人机验证；配置本机 Cookie 后会带上登录态再请求。
 */
async function parseXhs(rawUrl, signal) {
  const { id, xsecToken } = await resolveNote(rawUrl, signal);
  const cookie = await getXhsCookie();
  const variants = buildVariants(id, xsecToken, cookie);

  const fails = [];
  for (const v of variants) {
    const res = await attemptVariant(v, id, signal);
    if (res.ok) return normalizeNote(res.note, { id, sourceUrl: rawUrl });
    fails.push(res);
    // 明确的“笔记不可浏览”直接结束；网络层失败留给下一个形态再试一次
    if (res.kind === 'unavailable') throw res.err;
  }

  // 汇总：登录/验证 > 状态里没笔记 > 解析失败 > 平台异常 > 网络错误
  const pick =
    fails.find((f) => f.kind === 'login') ||
    fails.find((f) => f.kind === 'no-note') ||
    fails.find((f) => f.kind === 'parse') ||
    fails.find((f) => f.kind === 'upstream') ||
    fails[0];
  throw pick ? pick.err : new AppError('PARSE_FAILED', '小红书解析失败');
}

module.exports = {
  parseXhs,
  _internal: { findNoteId, findNote, pickXhsImageUrls, pickXhsLive, pickXhsVideo, classifyXhsUrl, buildVariants },
};
