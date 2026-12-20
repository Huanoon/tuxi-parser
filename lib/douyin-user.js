'use strict';

/**
 * 抖音主页作品解析：
 * 1. 主页链接（www.douyin.com/user/MS4w…、iesdouyin.com/share/user/…、带 sec_uid 的链接、v.douyin.com 主页短链）→ sec_uid
 * 2. 主页资料：优先用无头浏览器页面里带回来的 user/profile/other 数据，缺的字段用 iesdouyin v2 user/info 接口补
 * 3. 作品列表：抖音 web 接口带签名（a_bogus），由无头浏览器打开主页、让页面自己算签名，再截获 aweme/post 的 JSON
 */
const { request, IOS_UA } = require('./http');
const { AppError } = require('./errors');
const { capturePage } = require('./browser');
const { getDouyinCookie } = require('./douyin-auth');
const { cleanText, shortTitle, parseCount } = require('./text');

const SEC_UID_PATH_RE = /\/user\/(MS4wLjABAAAA[\w-]{10,})/;
const SEC_UID_QUERY_RE = /[?&]sec_uid=(MS4wLjABAAAA[\w-]{10,})/;
const POST_API_RE = /\/aweme\/v1\/web\/aweme\/post\//;
const PROFILE_API_RE = /\/aweme\/v1\/web\/user\/profile\/other\//;

/**
 * 页面探针：一次返回页面状态 + 从已渲染的作品卡片里抽出来的列表。
 * DOM 抽卡片是兜底：有些账号/网络下抖音直接 SSR 把作品渲染进 HTML，不再走 aweme/post 接口。
 */
const PROBE_EXPR = `(function(){
  try {
    var out = []; var seen = {};
    var links = document.querySelectorAll('a[href*="/video/"], a[href*="/note/"]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var href = a.getAttribute('href') || '';
      var m = href.match(/\\/(video|note)\\/(\\d{15,25})/);
      if (!m) continue;
      var id = m[2];
      if (seen[id]) continue;
      var box = a, img = null;
      for (var d = 0; d < 7 && !img; d++) {
        box = box.parentElement || box;
        img = box.querySelector && box.querySelector('img');
        if (box === document.body) break;
      }
      if (!img) continue;
      var src = img.currentSrc || img.src || '';
      if (!src || src.indexOf('data:') === 0) continue;
      var title = (a.getAttribute('title') || '').trim();
      if (!title) {
        var t = box.querySelector && box.querySelector('[title]');
        if (t) title = (t.getAttribute('title') || '').trim();
      }
      var text = (box.innerText || '').replace(/\\s+/g, ' ').trim();
      if (!title) title = text.slice(0, 100);
      seen[id] = 1;
      out.push({ id: id, kind: m[1], title: title.slice(0, 120), cover: src });
    }
    return JSON.stringify({
      href: location.href,
      title: document.title || '',
      text: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 280),
      cards: out
    });
  } catch (e) {
    return JSON.stringify({ href: location.href, title: document.title || '', text: '', cards: [], err: String(e) });
  }
})()`;

function findSecUid(text) {
  if (!text) return null;
  const s = String(text);
  const m = s.match(SEC_UID_PATH_RE) || s.match(SEC_UID_QUERY_RE);
  return m ? m[1] : null;
}

function isUserProfileUrl(url) {
  return !!findSecUid(url);
}

/** 从任意抖音链接 / 分享文案里拿到 sec_uid（短链会请求一次看重定向目标） */
async function resolveSecUid(rawInput, signal) {
  const text = String(rawInput || '');
  const direct = findSecUid(text);
  if (direct) return { secUid: direct, sourceUrl: text };

  const short = (text.match(/https?:\/\/v\.douyin\.com\/[^\s，。；"'<>]+/i) || [])[0];
  if (short) {
    try {
      const r = await request(short, {
        headers: { 'User-Agent': IOS_UA, Accept: 'text/html,application/xhtml+xml' },
        timeout: 11000,
        signal,
      });
      const hits = [...r.chain, r.finalUrl, r.body.slice(0, 20000)];
      for (const h of hits) {
        const sec = findSecUid(h);
        if (sec) return { secUid: sec, sourceUrl: short };
      }
    } catch {
      /* 落到下面统一报错 */
    }
  }
  throw new AppError('NOT_FOUND', '无法从链接中定位抖音主页', {
    hint: '主页链接长这样：https://www.douyin.com/user/MS4wLjABAAAA…；App 里在主页点右上角「分享 → 复制链接」得到的 v.douyin.com 短链也可以。',
    detail: 'input=' + text.slice(0, 80),
  });
}

/** iesdouyin 公开资料接口（备用 / 补字段；不带作品列表） */
async function fetchProfileBasic(secUid, signal) {
  try {
    const r = await request(`https://www.iesdouyin.com/web/api/v2/user/info/?sec_uid=${encodeURIComponent(secUid)}`, {
      headers: { 'User-Agent': IOS_UA, Referer: 'https://www.iesdouyin.com/' },
      timeout: 8000,
      signal,
    });
    const json = JSON.parse(r.body);
    const u = json && json.user_info;
    if (!u) return null;
    return {
      nickname: cleanText(u.nickname || ''),
      avatar:
        (u.avatar_medium && u.avatar_medium.url_list && u.avatar_medium.url_list[0]) ||
        (u.avatar_thumb && u.avatar_thumb.url_list && u.avatar_thumb.url_list[0]) ||
        '',
      handle: String(u.unique_id || u.short_id || ''),
      signature: cleanText(u.signature || ''),
      followerCount: parseCount(u.follower_count),
      followingCount: parseCount(u.following_count),
      totalFavorited: parseCount(u.total_favorited),
      awemeCount: parseCount(u.aweme_count),
      verify: cleanText(u.custom_verify || u.enterprise_verify_reason || ''),
      uid: u.uid || '',
      secUid: u.sec_uid || secUid,
    };
  } catch {
    return null;
  }
}

function firstNum(...vals) {
  for (const v of vals) {
    if (typeof v === 'number' && isFinite(v)) return v;
  }
  return null;
}

function mapProfile(browserUser, basic, secUid) {
  const b = browserUser || {};
  const f = basic || {};
  const pick = (a, bv) => {
    if (a === undefined || a === null || a === '') return bv;
    return a;
  };
  const avatar =
    (b.avatar_medium && b.avatar_medium.url_list && b.avatar_medium.url_list[0]) ||
    (b.avatar_thumb && b.avatar_thumb.url_list && b.avatar_thumb.url_list[0]) ||
    f.avatar ||
    '';
  return {
    secUid,
    nickname: cleanText(pick(b.nickname, f.nickname)) || '抖音用户',
    avatar,
    handle: String(pick(b.unique_id, '') || pick(b.short_id, '') || f.handle || ''),
    signature: cleanText(pick(b.signature, f.signature)) || '',
    followerCount: firstNum(parseCount(b.follower_count), f.followerCount),
    followingCount: firstNum(parseCount(b.following_count), f.followingCount),
    totalFavorited: firstNum(parseCount(b.total_favorited), f.totalFavorited),
    awemeCount: firstNum(parseCount(b.aweme_count), f.awemeCount),
    verify: cleanText(pick(b.custom_verify, '') || pick(b.enterprise_verify_reason, '') || f.verify || '') || '',
    uid: pick(b.uid, f.uid || ''),
  };
}

function blockedErr(withCookie, detail) {
  if (withCookie) {
    return new AppError('BLOCKED', '抖音仍要求完成验证，没能读到主页作品', {
      title: '登录态无效或需要验证',
      hint: '已带上本机保存的抖音 Cookie，但平台仍弹验证码/要求登录：Cookie 可能过期，重新登录 douyin.com 后再复制一次保存（右上角「抖音 Cookie」）；也可能当前网络被临时风控，等几分钟或换网络再试。',
      detail: `${detail || 'verify'} · 已带 Cookie`,
    });
  }
  return new AppError('BLOCKED', '抖音网页要求完成验证，没能读到主页作品', {
    title: '需要完成验证',
    hint: '无头浏览器打开主页时抖音弹了验证码。可以在右上角「抖音 Cookie」粘贴你已登录抖音浏览器的 Cookie（或整段 Copy as cURL）再试；也可以等几分钟/换网络重试。',
    detail: `${detail || 'verify'} · 未带 Cookie`,
  });
}

const PRIVATE_ERR = () =>
  new AppError('UNAVAILABLE', '该账号是私密账号，作品不对外公开', {
    title: '主页不可访问',
    hint: '私密账号只有对方同意的人能看到作品，无法列出和下载。',
  });

const GONE_ERR = () =>
  new AppError('NOT_FOUND', '账号不存在或已注销', {
    title: '找不到这个主页',
    hint: '确认主页链接是正确的，或回 App 重新复制一次主页分享链接。',
  });

/**
 * 用无头浏览器打开主页，截获作品列表接口。
 * @returns {Promise<{awemeList:any[], maxCursor:string, hasMore:boolean, profileRaw:any, timeoutNoMore?:boolean}>}
 */
async function captureWorksPage(secUid, { cursor = '', signal, timeout = 36000, anyCursor = false } = {}) {
  const matchCursor = !!cursor && String(cursor) !== '0';
  const wantMore = anyCursor || matchCursor;
  const userUrl = `https://www.douyin.com/user/${secUid}`;
  // 配了「抖音 Cookie」就注入无头浏览器：用你自己的登录态看主页、解锁「登录后查看更多作品」的下一页
  const cookie = await getDouyinCookie();
  let profileRaw = null;
  let gotFirstList = false;
  let blockedHits = 0;
  let domCards = [];
  /** @type {{awemeList:any[], domCards?:any[], maxCursor:string, hasMore:boolean, profileRaw:any, domFallback?:boolean, timeoutNoMore?:boolean}} */
  let out = null;

  try {
    out = await capturePage(userUrl, {
      timeout,
      pollInterval: 1000,
      cookie,
      cookieDomains: ['.douyin.com'],
      match: /\/aweme\/v1\/web\/(aweme\/post|user\/profile\/other)\//,
      probe: PROBE_EXPR,
      onResponse: async ({ url, json }) => {
      if (PROFILE_API_RE.test(url)) {
        if (json && json.user) profileRaw = json.user;
        return null;
      }
      if (!POST_API_RE.test(url)) return null;
      if (!json || !Array.isArray(json.aweme_list)) return null;
      let reqCursor = '0';
      try {
        reqCursor = new URL(url).searchParams.get('max_cursor') || '0';
      } catch {
        /* ignore */
      }
      if (wantMore) {
        // 加载更多：
        // - 带 cursor（domFallback 之后拿到分页位置）：只要 max_cursor 正好是这一页的响应
        // - 没带 cursor（DOM 兜底首次尝试）：跳过 max_cursor=0 的首屏页，等滚动触发的下一页
        if (matchCursor) {
          if (reqCursor !== String(cursor)) return null;
        } else if (!reqCursor || reqCursor === '0') {
          return null;
        }
        return { awemeList: json.aweme_list, maxCursor: json.max_cursor != null ? String(json.max_cursor) : '', hasMore: !!json.has_more, profileRaw };
      }
      // 第一页：只要 max_cursor=0 的那次
      if (reqCursor !== '0') return null;
      gotFirstList = true;
      return { awemeList: json.aweme_list, maxCursor: json.max_cursor != null ? String(json.max_cursor) : '', hasMore: !!json.has_more, profileRaw };
    },
    onProbe: (value, tick) => {
      let info = {};
      try {
        info = JSON.parse(value || '{}');
      } catch {
        /* ignore */
      }
      if (Array.isArray(info.cards) && info.cards.length) domCards = info.cards;
      if (gotFirstList) return null;

      // 作品接口一直没来、但页面已经渲染出作品卡片（SSR 直出版本）→ 用 DOM 列表兜底，别等到超时
      if (!wantMore && domCards.length && tick >= 6) {
        return {
          done: true,
          value: { awemeList: [], domCards, maxCursor: '', hasMore: false, profileRaw, domFallback: true },
        };
      }
      if (tick < 4) return null;
      const text = `${info.title || ''} ${info.text || ''}`;
      const href = String(info.href || '');
      // 已经渲染出作品卡片时不要误判成验证码页
      if (!domCards.length && (/验证码|安全验证|滑块验证|完成验证|请完成验证|人机验证/i.test(text) || /verify|captcha/i.test(href))) {
        blockedHits += 1;
        if (blockedHits >= 2) return { error: blockedErr(!!cookie, `verify/captcha ${href.slice(0, 50)}`) };
        return null;
      }
      if (/私密账号|这是私密账号/.test(text)) return { error: PRIVATE_ERR() };
      if (/账号已封禁|该用户已注销|用户不存在|找不到该用户|账号不存在/.test(text)) return { error: GONE_ERR() };
      return null;
    },
    onTick: async (tick, send) => {
      if (wantMore && tick >= 2) {
        // 往下滚：抖音主页的滚动容器不是 window（route-scroll-container / douyin-navigation 等），
        // 把所有可滚动容器都滚到底并派发 scroll，触发下一页 aweme/post
        try {
          await send('Runtime.evaluate', {
            expression: `(function(){
              var n = 0;
              var all = [].slice.call(document.querySelectorAll('*'));
              for (var i = 0; i < all.length; i++) {
                var el = all[i];
                if (el.clientHeight < 120) continue;
                var s = getComputedStyle(el);
                if (!/(auto|scroll)/.test(s.overflowY)) continue;
                if (el.scrollHeight <= el.clientHeight + 80) continue;
                el.scrollTop = el.scrollHeight;
                el.dispatchEvent(new Event('scroll', { bubbles: true }));
                n++;
              }
              var se = document.scrollingElement || document.documentElement;
              window.scrollTo(0, se.scrollHeight);
              window.dispatchEvent(new Event('scroll'));
              return n;
            })()`,
            returnByValue: true,
          });
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 500, deltaX: 0, deltaY: 1100 }).catch(() => {});
        } catch {
          /* ignore */
        }
      }
      return null;
    },
    onTimeout: () => {
      if (wantMore) {
        return { awemeList: [], maxCursor: '', hasMore: false, profileRaw, timeoutNoMore: true };
      }
      if (domCards.length) {
        return { awemeList: [], domCards, maxCursor: '', hasMore: false, profileRaw, domFallback: true };
      }
      return null;
    },
    timeoutMessage: '打开抖音主页超时',
    timeoutHint: '网络较慢或抖音页面加载不完整，稍后重试。',
    });
    void signal;
    return out;
  } catch (err) {
    throw err;
  }
}

/** DOM 兜底卡片 → 精简作品对象（detailReady:false，点开时再走单作品解析拿详情） */
function domCardToWork(card, secUid) {
  let text = cleanText(card.title || '');
  let isTop = false;
  if (/^置顶\s*/.test(text)) {
    isTop = true;
    text = text.replace(/^置顶\s*/, '');
  }
  // 卡片标题常是「2.8万 正文…」或「置顶 2.8万 正文…」，把前面的点赞数拆出来
  let likeText = '';
  const lm = text.match(/^(\d+(?:\.\d+)?万?)\s+/);
  if (lm) {
    likeText = lm[1];
    text = text.slice(lm[0].length).trim();
  }
  const kind = card.kind === 'note' ? 'images' : 'video';
  return {
    platform: 'douyin',
    platformName: '抖音',
    type: kind,
    id: String(card.id),
    sourceUrl: `https://www.douyin.com/user/${secUid}`,
    pageUrl: `https://www.douyin.com/${kind === 'video' ? 'video' : 'note'}/${card.id}`,
    title: shortTitle(text) || `作品 ${card.id}`,
    desc: text,
    tags: [...new Set((text.match(/#[^\s#]+/g) || []).map((t) => t.replace(/^#/, '')))],
    author: null,
    stats: { likes: parseCount(likeText), comments: null, collects: null, shares: null, plays: null },
    publishedAt: null,
    ipLocation: '',
    images: [],
    video: null,
    liveCount: 0,
    cover: card.cover || '',
    detailReady: false,
    isTop,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/**
 * 把接口返回的 aweme 列表归一化成作品数组；接口没回来时退回 DOM 卡片列表。
 * @returns {{works: any[], domFallback: boolean}}
 */
function normalizeWorks(awemeList, secUid, domCards) {
  // 延迟 require，避免与 douyin.js 形成加载期循环依赖
  const { _internal } = require('./douyin');
  const works = [];
  for (const item of awemeList || []) {
    if (!item || !item.aweme_id) continue;
    try {
      const w = _internal.normalizeItem(item, {
        id: String(item.aweme_id),
        sourceUrl: `https://www.douyin.com/user/${secUid}`,
      });
      w.pageUrl = `https://www.douyin.com/${w.type === 'video' ? 'video' : 'note'}/${item.aweme_id}`;
      w.isTop = !!item.is_top;
      w.detailReady = true;
      w.cover =
        (w.type === 'video' ? (w.video && w.video.cover) || '' : (w.images[0] && w.images[0].url) || '') || '';
      works.push(w);
    } catch {
      /* 单条结构异常就跳过，不影响其它作品 */
    }
  }
  if (works.length) return { works, domFallback: false };
  const domWorks = (domCards || []).filter((c) => c && c.id).map((c) => domCardToWork(c, secUid));
  return { works: domWorks, domFallback: domWorks.length > 0 };
}

/**
 * 解析抖音主页（第一页作品）。
 * @param {string} secUid
 * @param {{sourceUrl?: string, signal?: AbortSignal}} [opts]
 */
async function parseUserHomepageBySecUid(secUid, opts = {}) {
  const { sourceUrl = `https://www.douyin.com/user/${secUid}`, signal } = opts;
  const basic = await fetchProfileBasic(secUid, signal).catch(() => null);
  const page = await captureWorksPage(secUid, { cursor: '', signal });
  const profile = mapProfile(page.profileRaw, basic, secUid);
  const { works, domFallback } = normalizeWorks(page.awemeList, secUid, page.domCards);
  if (!works.length) {
    throw new AppError('NO_MEDIA', '这个主页没有读到公开作品', {
      title: '没有找到作品',
      hint: '主页可能还没发布作品，或作品都设为私密 / 仅好友可见。也可能是页面没加载完整，稍后重试一次。',
      detail: `aweme_list=${(page.awemeList || []).length}, dom_cards=${(page.domCards || []).length}, has_more=${page.hasMore}`,
    });
  }
  // DOM 兜底的精简作品没有作者信息，用主页资料补上（下载文件命名要用）
  for (const w of works) {
    if (!w.author) {
      w.author = { nickname: profile.nickname, avatar: profile.avatar, handle: profile.handle, uid: profile.uid, signature: profile.signature };
    }
  }
  return {
    platform: 'douyin',
    platformName: '抖音',
    type: 'homepage',
    secUid,
    sourceUrl,
    pageUrl: `https://www.douyin.com/user/${secUid}`,
    profile,
    works,
    // DOM 兜底没有分页 cursor：先给出「加载更多」入口，点它时带抖音 Cookie 尝试接口续页
    cursor: domFallback ? '' : page.maxCursor || '',
    hasMore: domFallback ? profile.awemeCount == null || works.length < profile.awemeCount : !!page.hasMore,
    // domFallback=true：作品列表是从页面卡片里抽的（精简版），点开某个作品时再解析详情
    domFallback,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/** 解析用户粘贴的主页链接 / 分享文案 */
async function parseUserHomepage(rawInput, opts = {}) {
  const { secUid, sourceUrl } = await resolveSecUid(rawInput, opts.signal);
  return parseUserHomepageBySecUid(secUid, { ...opts, sourceUrl });
}

/** 加载更多作品（靠滚动页面触发下一页接口；cursor 为空时从 DOM 兜底首次尝试，拿接口定位分页） */
async function parseUserMore(secUid, cursor, opts = {}) {
  if (!findSecUid(`https://www.douyin.com/user/${secUid}`)) {
    throw new AppError('BAD_REQUEST', '缺少 sec_uid 参数');
  }
  const c = String(cursor || '');
  const page = await captureWorksPage(secUid, { cursor: c, anyCursor: !c, signal: opts.signal, timeout: 26000 });
  const normalized = normalizeWorks(page.awemeList, secUid, []);
  const works = page.timeoutNoMore ? [] : normalized.works;
  return {
    platform: 'douyin',
    type: 'homepage-more',
    secUid,
    works,
    cursor: page.timeoutNoMore ? '' : page.maxCursor || '',
    hasMore: page.timeoutNoMore ? false : !!page.hasMore && works.length > 0,
    exhausted: !!page.timeoutNoMore,
    fetchedAt: Date.now(),
  };
}

module.exports = {
  isUserProfileUrl,
  findSecUid,
  resolveSecUid,
  parseUserHomepage,
  parseUserHomepageBySecUid,
  parseUserMore,
  _internal: { mapProfile, normalizeWorks, captureWorksPage },
};
