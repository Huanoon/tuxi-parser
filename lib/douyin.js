'use strict';

const { request, IOS_UA } = require('./http');
const { AppError } = require('./errors');
const { extractAssignedJson, cleanText, shortTitle, parseCount } = require('./text');

const ID_PATH_RE = /\/(?:share\/)?(?:video|note|slides)\/(\d{15,25})/;
const ID_QUERY_RE = /[?&](?:modal_id|aweme_id|vid|item_id)=(\d{15,25})/;
const ID_BODY_RE = /(?:aweme_id|item_id|video_id|vid)["'=:\s\\]*(\d{15,25})/;

function findAwemeId(text) {
  if (!text) return null;
  const s = String(text);
  const m = s.match(ID_PATH_RE) || s.match(ID_QUERY_RE) || s.match(ID_BODY_RE);
  return m ? m[1] : null;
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

const SEC_UID_RE = /\/user\/(MS4wLjABAAAA[\w-]{10,})/;
const SEC_UID_QUERY_RE = /[?&]sec_uid=(MS4wLjABAAAA[\w-]{10,})/;

function findSecUid(text) {
  if (!text) return null;
  const s = String(text);
  const m = s.match(SEC_UID_RE) || s.match(SEC_UID_QUERY_RE);
  return m ? m[1] : null;
}

/**
 * 短链 / 普通链接 → 作品 ID 或主页 sec_uid。
 * @returns {Promise<{awemeId: string|null, secUid: string|null, finalUrl: string}>}
 */
async function resolveDouyinTarget(rawUrl, signal) {
  let direct = false;
  try {
    const u = new URL(rawUrl);
    direct = u.hostname !== 'v.douyin.com' && !!findAwemeId(rawUrl);
  } catch {
    direct = false;
  }
  if (direct) return { awemeId: findAwemeId(rawUrl), secUid: null, finalUrl: rawUrl };

  const r = await request(rawUrl, {
    headers: {
      'User-Agent': IOS_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      Referer: 'https://www.douyin.com/',
    },
    timeout: 11000,
    signal,
  });

  const fromChain = [...r.chain].reverse().map(findAwemeId).find(Boolean);
  const awemeId = findAwemeId(r.finalUrl) || fromChain || findAwemeId(r.body);
  const secFromChain = [...r.chain].reverse().map(findSecUid).find(Boolean);
  const secUid = findSecUid(r.finalUrl) || secFromChain || findSecUid(r.body);

  if (!awemeId && !secUid) {
    if (r.status === 404 || r.status === 410) {
      throw new AppError('NOT_FOUND', '短链接已失效，作品可能已被删除', {
        hint: '请回到 App 重新复制一次分享链接。',
      });
    }
    if (r.status >= 500) {
      throw new AppError('UPSTREAM', `抖音短链服务返回 ${r.status}`, { hint: '平台服务暂时不稳定，稍后重试。' });
    }
    throw new AppError('NOT_FOUND', '无法从链接中定位作品或主页', {
      hint: '作品分享链接通常形如 https://v.douyin.com/xxxxxxx/；主页链接形如 https://www.douyin.com/user/MS4wLjABAAAA…。',
      detail: 'finalUrl=' + r.finalUrl,
    });
  }
  return { awemeId: awemeId || null, secUid: secUid || null, finalUrl: r.finalUrl };
}

/** 递归找出带 item_list 的响应对象 */
function findInfoRes(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 9) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findInfoRes(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (Array.isArray(node.item_list) && (Array.isArray(node.filter_list) || node.item_list.length > 0)) {
    return node;
  }
  for (const key of Object.keys(node)) {
    const hit = findInfoRes(node[key], depth + 1);
    if (hit) return hit;
  }
  return null;
}

async function fetchSharePage(id, kind, signal) {
  const pageUrl = `https://www.iesdouyin.com/share/${kind}/${id}/`;
  const r = await request(pageUrl, {
    headers: {
      'User-Agent': IOS_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      Referer: 'https://www.douyin.com/',
    },
    timeout: 12000,
    signal,
  });

  if (r.status === 404 || r.status === 410) {
    throw new AppError('NOT_FOUND', '作品不存在或已被删除', { hint: '确认链接来自仍然公开的作品。' });
  }
  if (r.status === 429) {
    throw new AppError('BLOCKED', '请求过于频繁，被抖音限流了', { hint: '等 1～2 分钟再试，别连续快速解析。' });
  }
  if (r.status >= 500) {
    throw new AppError('UPSTREAM', `抖音页面返回 ${r.status}`, { hint: '平台服务暂时不稳定，稍后重试。' });
  }

  const raw = extractAssignedJson(r.body, 'window._ROUTER_DATA');
  if (!raw) {
    // 页面里没有 _ROUTER_DATA：大概率是被重定向到了验证页 / 空壳页
    const head = r.body.slice(0, 20000);
    const looksBlocked =
      /verify-center|secsdk-captcha|captcha-verify|验证码中间页|安全验证|完成验证/i.test(head) ||
      (r.finalUrl && /verify|captcha/i.test(r.finalUrl));
    if (looksBlocked) {
      throw new AppError('BLOCKED', '触发了抖音的人机验证', {
        hint: '本机网络被平台临时风控，等几分钟再试，或换一个网络环境。',
        detail: r.finalUrl !== pageUrl ? `被重定向到 ${r.finalUrl}` : '',
      });
    }
    throw new AppError('PARSE_FAILED', '抖音分享页里没有找到作品数据', {
      hint: '平台页面结构可能已调整，或者该作品不提供网页分享页。',
      detail: `HTTP ${r.status}, ${r.body.length} bytes, finalUrl=${r.finalUrl}`,
    });
  }
  try {
    return { data: JSON.parse(raw), pageUrl };
  } catch (err) {
    throw new AppError('PARSE_FAILED', '抖音作品数据无法解析', { detail: String(err.message || err) });
  }
}

const FILTER_MESSAGES = {
  SYSTEM_ITEM_NOT_EXIST: ['NOT_FOUND', '作品不存在或已被删除', '确认链接对应的作品仍然公开。如果作品确实还在，多半是当前网络被平台风控、页面没有返回内容，换一个网络环境或稍后再试。'],
  ITEM_NOT_EXIST: ['NOT_FOUND', '作品不存在或已被删除', '确认链接对应的作品仍然公开；作品存在但仍报此错时，通常是当前网络被平台风控，换网络或稍后再试。'],
  PRIVATE: ['UNAVAILABLE', '作品已设为私密', '作者把作品设为仅自己可见，外部无法访问。'],
  FRIEND: ['UNAVAILABLE', '作品仅好友可见', '需要作者开放权限后才能解析。'],
  SELF_SEE: ['UNAVAILABLE', '作品仅作者自己可见', '外部无法访问该作品。'],
  AUDIT: ['UNAVAILABLE', '作品正在审核中', '审核通过后再来解析。'],
  DELETED: ['UNAVAILABLE', '作品已被作者删除', '换一个公开的作品链接试试。'],
};

function describeFilter(filter) {
  const reason = String(filter.filter_reason || '').toUpperCase();
  const notice = cleanText(filter.notice || filter.detail_msg || '');
  for (const key of Object.keys(FILTER_MESSAGES)) {
    if (reason.includes(key)) {
      const [code, message, hint] = FILTER_MESSAGES[key];
      return new AppError(code, message, { hint, detail: notice || reason });
    }
  }
  if (/PRIV|FRIEND|SELF|AUDIT|DELETE|NOT_EXIST|UNAVAIL/.test(reason)) {
    return new AppError('UNAVAILABLE', notice || '作品当前不可访问', {
      hint: '可能被设为私密、正在审核或已被删除，换一个公开作品试试。',
      detail: reason,
    });
  }
  return new AppError('UNAVAILABLE', notice || '作品当前不可访问', {
    hint: '可能被设为私密、正在审核或已被删除，换一个公开作品试试。',
    detail: reason || 'unknown filter',
  });
}

/** 实况图里的视频流（images[i].video） */
function pickLiveVideo(img) {
  const v = img.video || img.live_photo_video || img.livePhotoVideo || null;
  if (!v || typeof v !== 'object') return null;
  const urls = [];
  for (const key of ['play_addr_h264', 'play_addr', 'play_addr_265', 'play_addr_bytevc1']) {
    const addr = v[key];
    if (addr && Array.isArray(addr.url_list)) urls.push(...addr.url_list);
  }
  if (Array.isArray(v.bit_rate)) {
    [...v.bit_rate]
      .sort((a, b) => (b.bit_rate || 0) - (a.bit_rate || 0))
      .forEach((b) => {
        if (b && b.play_addr && Array.isArray(b.play_addr.url_list)) urls.push(...b.play_addr.url_list);
      });
  }
  const list = uniqUrls(urls).map((u) => u.replace('/playwm/', '/play/'));
  if (!list.length) return null;
  return {
    url: list[0],
    backups: uniqUrls(list).slice(1),
    duration: Number(v.duration || 0),
  };
}

/** 视频作品的播放地址（优先高码率、去水印 play） */
function pickVideo(item) {
  const v = item.video;
  if (!v || typeof v !== 'object') return null;
  const urls = [];
  if (Array.isArray(v.bit_rate)) {
    [...v.bit_rate]
      .sort((a, b) => (b.bit_rate || 0) - (a.bit_rate || 0))
      .forEach((b) => {
        if (b && b.play_addr && Array.isArray(b.play_addr.url_list)) urls.push(...b.play_addr.url_list);
      });
  }
  for (const key of ['play_addr_h264', 'play_addr', 'play_addr_265', 'play_addr_bytevc1']) {
    const addr = v[key];
    if (addr && Array.isArray(addr.url_list)) urls.push(...addr.url_list);
  }
  const list = uniqUrls(urls).map((u) => u.replace('/playwm/', '/play/'));
  if (!list.length) return null;
  const cover =
    (v.cover && v.cover.url_list && v.cover.url_list[0]) ||
    (v.origin_cover && v.origin_cover.url_list && v.origin_cover.url_list[0]) ||
    (v.dynamic_cover && v.dynamic_cover.url_list && v.dynamic_cover.url_list[0]) ||
    '';
  // 抖音的 video.duration 单位是毫秒，统一换算成秒
  const rawDuration = Number(v.duration || 0);
  const duration = rawDuration > 1000 ? Math.round(rawDuration / 1000) : rawDuration;
  return {
    url: list[0],
    backups: uniqUrls(list).slice(1),
    cover,
    duration,
    width: Number(v.width || 0),
    height: Number(v.height || 0),
  };
}

function normalizeItem(item, ctx) {
  const author = item.author || {};
  const desc = cleanText(item.desc || item.caption || '');
  const tagMatches = desc.match(/#[^\s#]+/g) || [];
  const images = [];

  const rawImages = Array.isArray(item.images) && item.images.length
    ? item.images
    : (item.image_post_info && Array.isArray(item.image_post_info.images) ? item.image_post_info.images : []);

  rawImages.forEach((img, i) => {
    if (!img || typeof img !== 'object') return;
    const candidates = uniqUrls([
      ...(Array.isArray(img.watermark_free_download_url_list) ? img.watermark_free_download_url_list : []),
      ...(Array.isArray(img.url_list) ? img.url_list : []),
      ...(Array.isArray(img.download_url_list) ? img.download_url_list : []),
      img.url,
    ]);
    if (!candidates.length) return;
    const live = pickLiveVideo(img);
    images.push({
      index: images.length + 1,
      url: candidates[0],
      backups: candidates.slice(1),
      width: Number(img.width || 0),
      height: Number(img.height || 0),
      live: live || null,
      _srcIndex: i,
    });
  });

  const video = pickVideo(item);
  // 抖音视频作品有时也会带 images（1 张封面占位图），有「真实视频流」时按视频处理；
  // 图文作品也可能带一个 duration=0、地址其实是音频的 video 占位，必须排除（视为图文）
  const hasRealVideo = !!video && (video.duration > 0 || images.length === 0);
  const isVideoPost = hasRealVideo;
  const isImagePost = !isVideoPost && images.length > 0;
  if (!isImagePost && !video) {
    throw new AppError('NO_MEDIA', '这个作品里没有找到图片或视频', {
      hint: '可能是纯文字作品、直播回放或平台限制的内容，换一个图文作品试试。',
    });
  }

  const nickname = cleanText(author.nickname || '') || '抖音用户';
  const avatar =
    (author.avatar_medium && author.avatar_medium.url_list && author.avatar_medium.url_list[0]) ||
    (author.avatar_thumb && author.avatar_thumb.url_list && author.avatar_thumb.url_list[0]) ||
    (author.avatar_larger && author.avatar_larger.url_list && author.avatar_larger.url_list[0]) ||
    '';
  const handle = author.unique_id || author.short_id || '';
  const stats = item.statistics || {};
  const liveCount = images.filter((img) => img.live).length;

  return {
    platform: 'douyin',
    platformName: '抖音',
    type: isImagePost ? 'images' : 'video',
    id: ctx.id,
    sourceUrl: ctx.sourceUrl,
    pageUrl: `https://www.douyin.com/${isImagePost ? 'note' : 'video'}/${ctx.id}`,
    title: shortTitle(desc) || (isImagePost ? `${nickname}的图文作品` : `${nickname}的视频作品`),
    desc,
    tags: [...new Set(tagMatches.map((t) => t.replace(/^#/, '')))],
    author: {
      nickname,
      avatar,
      handle: handle ? String(handle) : '',
      uid: author.uid || author.id || '',
      signature: cleanText(author.signature || ''),
    },
    stats: {
      likes: parseCount(stats.digg_count),
      comments: parseCount(stats.comment_count),
      collects: parseCount(stats.collect_count),
      shares: parseCount(stats.share_count),
      plays: parseCount(stats.play_count),
    },
    publishedAt: item.create_time ? Number(item.create_time) * 1000 : null,
    ipLocation: '',
    images: isImagePost ? images : [],
    video: isImagePost ? null : video,
    liveCount: isImagePost ? liveCount : 0,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/**
 * 抖音图文里可能夹着实况/动态图（页面播放一段 2～3 秒短视频），分享接口不返回这段视频地址。
 * 用无头浏览器打开 desktop 的 /note/{id} 页面，从 <video> 里找「在显示、有画面、时长较短」的那段；
 * 排除隐藏的音频占位 video（音乐）和 0 尺寸元素。
 */
async function captureNoteMotionVideo(id) {
  const { capturePage } = require('./browser');
  const { DESKTOP_UA } = require('./http');
  const { getDouyinCookie } = require('./douyin-auth');
  const cookie = await getDouyinCookie().catch(() => '');
  const PROBE = `(function(){
    var out = [];
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      var src = v.currentSrc || v.src || '';
      if (!src || !/^https?:\\/\\//.test(src)) continue;
      if (!/douyinvod\\.com|douyinstatic\\.com|bytecdn/i.test(src)) continue;
      if (v.offsetParent === null) continue;
      if (v.videoWidth < 32 || v.videoHeight < 32) continue;
      var dur = Number(v.duration || 0);
      if (!(dur >= 0.2 && dur <= 25)) continue;
      out.push({ src: src, dur: dur, w: v.videoWidth, h: v.videoHeight });
    }
    return JSON.stringify({
      href: location.href.slice(0, 90),
      title: document.title || '',
      text: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 100),
      vids: out
    });
  })()`;
  try {
    const out = await capturePage(`https://www.douyin.com/note/${id}`, {
      timeout: 11000,
      pollInterval: 700,
      userAgent: DESKTOP_UA,
      cookie,
      cookieDomains: ['.douyin.com'],
      probe: PROBE,
      onProbe: (val, tick) => {
        let j = {};
        try {
          j = JSON.parse(val || '{}');
        } catch {
          /* ignore */
        }
        if (Array.isArray(j.vids) && j.vids.length) return { done: true, value: { videos: j.vids } };
        if (tick >= 8) return { done: true, value: { videos: [] } };
        return null;
      },
      onTimeout: () => ({ videos: [] }),
    });
    return (out && Array.isArray(out.videos) && out.videos) || [];
  } catch {
    return [];
  }
}

/**
 * 解析抖音作品（图文 / 实况图 / 视频）。
 * @param {string} rawUrl 已识别出的抖音链接
 */
async function parseDouyin(rawUrl, signal) {
  const target = await resolveDouyinTarget(rawUrl, signal);

  // 链接指向的是主页（/user/MS4w…），转交主页作品解析
  if (!target.awemeId && target.secUid) {
    const { parseUserHomepageBySecUid } = require('./douyin-user');
    return parseUserHomepageBySecUid(target.secUid, { sourceUrl: rawUrl, signal });
  }
  const id = target.awemeId;
  if (!id) {
    throw new AppError('NOT_FOUND', '无法从链接中定位作品', {
      hint: '确认复制的是完整分享链接，或主页链接（https://www.douyin.com/user/MS4wLjABAAAA…）。',
    });
  }

  const attempts = ['video', 'note'];
  let infoRes = null;
  let lastErr = null;

  for (const kind of attempts) {
    try {
      const { data } = await fetchSharePage(id, kind, signal);
      const res = findInfoRes(data);
      if (!res) {
        lastErr = new AppError('PARSE_FAILED', '抖音分享页数据结构与预期不符', {
          hint: '平台可能调整了页面结构，稍后重试或更新解析规则。',
        });
        continue;
      }
      if (Array.isArray(res.item_list) && res.item_list.length > 0) {
        infoRes = res;
        break;
      }
      // 作品被过滤 / 不可访问，记下原因，再用另一种页面形态试一次
      const filters = Array.isArray(res.filter_list) ? res.filter_list : [];
      lastErr = filters.length
        ? describeFilter(filters[0])
        : new AppError('NOT_FOUND', '作品不存在或已被删除', { hint: '确认链接对应的作品仍然公开。' });
    } catch (err) {
      lastErr = err;
      if (err instanceof AppError && ['TIMEOUT', 'NETWORK', 'BLOCKED'].includes(err.code)) break;
    }
  }

  if (!infoRes) {
    throw lastErr || new AppError('NOT_FOUND', '作品不存在或已被删除');
  }

  const item = infoRes.item_list[0];
  if (!item || typeof item !== 'object') {
    throw new AppError('PARSE_FAILED', '作品数据为空');
  }

  const result = normalizeItem(item, { id, sourceUrl: rawUrl });
  // 图文（含单图）里可能夹着实况/动态图：分享接口拿不到那段短视频，用无头浏览器在作品页补一次
  if (result.type === 'images' && result.images.length > 0 && !result.liveCount) {
    const vids = await captureNoteMotionVideo(id);
    if (vids.length) {
      const best = [...vids].sort((a, b) => b.w * b.h - a.w * a.h || b.dur - a.dur)[0];
      result.images[0].live = { url: best.src, backups: [], duration: Math.round(best.dur * 1000) };
      result.liveCount = 1;
    }
  }
  return result;
}

module.exports = { parseDouyin, _internal: { findAwemeId, findSecUid, findInfoRes, pickLiveVideo, pickVideo, normalizeItem } };
