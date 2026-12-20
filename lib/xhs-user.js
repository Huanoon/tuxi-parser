'use strict';

/**
 * 小红书主页（博主主页）解析：
 * - 主页链接（xiaohongshu.com/user/profile/{user_id}、xhslink 主页短链）→ user_id
 * - 用无头浏览器（注入本机保存的小红书 Cookie + 桌面 UA）打开主页，截获页面自己发出的
 *   user_posted（笔记列表）与 user/otherinfo（资料）接口 JSON —— 网页接口带 x-s 签名，交给页面脚本算
 * - 截不到接口时退回 DOM 卡片列表；每条笔记点开时再用现有单笔记流程（parseXhs）解析详情与下载
 */
const { request, DESKTOP_UA } = require('./http');
const { AppError } = require('./errors');
const { capturePage } = require('./browser');
const { cleanText, shortTitle, parseCount } = require('./text');
const { getXhsCookie } = require('./xhs-auth');

const PROFILE_RE = /\/user\/profile\/([0-9a-f]{24})/i;
const PROFILE_QUERY_RE = /[?&](?:user_id|userid|target_user_id)=([0-9a-f]{24})/i;

function findUserId(text) {
  if (!text) return null;
  const s = String(text);
  const m = s.match(PROFILE_RE) || s.match(PROFILE_QUERY_RE);
  return m ? m[1].toLowerCase() : null;
}

function isXhsProfileUrl(text) {
  return !!findUserId(text);
}

/** 从任意链接 / 分享文案定位小红书 user_id（xhslink 短链会请求一次看重定向目标） */
async function resolveXhsUser(rawInput, signal) {
  const text = String(rawInput || '');
  const direct = findUserId(text);
  if (direct) return { userId: direct, sourceUrl: text };

  const short = (text.match(/https?:\/\/xhslink\.com\/[^\s，。；"'<>）】]+/i) || [])[0];
  if (short) {
    try {
      const r = await request(short, {
        headers: { 'User-Agent': DESKTOP_UA, Accept: 'text/html,application/xhtml+xml' },
        timeout: 11000,
        signal,
      });
      for (const h of [...r.chain, r.finalUrl, r.body.slice(0, 30000)]) {
        const id = findUserId(h);
        if (id) return { userId: id, sourceUrl: short };
      }
    } catch {
      /* 落到下面统一报错 */
    }
  }
  throw new AppError('NOT_FOUND', '无法从链接中定位小红书主页', {
    hint: '主页链接长这样：https://www.xiaohongshu.com/user/profile/5f…（24 位）；也可以用 App 里主页右上角「分享 → 复制链接」得到的 xhslink.com 短链。',
    detail: 'input=' + text.slice(0, 80),
  });
}

function xhsBlockedErr(withCookie, detail) {
  if (withCookie) {
    return new AppError('BLOCKED', '小红书仍要求登录或完成验证', {
      title: '登录态无效或网络被风控',
      hint: '已带上本机保存的小红书 Cookie，但平台还是要求登录/验证：Cookie 可能过期了，重新登录 xiaohongshu.com 后再复制一次保存（右上角「小红书 Cookie」）；也可能当前网络被临时风控，稍等再试。',
      detail: `${detail} · 已带 Cookie`,
    });
  }
  return new AppError('BLOCKED', '小红书要求登录后才能查看主页', {
    title: '需要登录或验证',
    hint: '点下方「配置小红书 Cookie」，把你浏览器里已登录小红书的 Cookie 粘进来（或直接粘整段 Copy as cURL (bash)），保存后会自动重试。',
    detail: `${detail} · 未带 Cookie`,
  });
}

/** 页面探针：读 SSR 状态（window.__INITIAL_STATE__，资料 + 笔记列表，含 xsec_token）+ DOM 卡片兜底 */
const XHS_PROBE_EXPR = `(function(){
  try {
    function unwrap(v) {
      var n = 0;
      while (v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, '_value') && n++ < 4) v = v._value;
      return v;
    }
    var out = { href: location.href, title: document.title || '', text: ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').slice(0, 300), cards: [] };

    // 1) SSR 状态（首屏笔记 + 博主资料；网页登录后接口不一定再走 XHR，SSR 最稳）
    var s = window.__INITIAL_STATE__ || {};
    var u = s.user || {};
    var up = unwrap(u.userPageData) || {};
    var basic = unwrap(up.basicInfo);
    var inters = unwrap(up.interactions);
    var notesRaw = unwrap(u.notes);
    var notes = [];
    if (Array.isArray(notesRaw)) {
      for (var i = 0; i < notesRaw.length && !notes.length; i++) {
        var arr = unwrap(notesRaw[i]);
        if (!Array.isArray(arr) || !arr.length) continue;
        for (var j = 0; j < arr.length && j < 80; j++) {
          var it = unwrap(arr[j]);
          if (!it || typeof it !== 'object') continue;
          var nc = unwrap(it.noteCard) || unwrap(it.note_card) || {};
          var cov = unwrap(nc.cover) || {};
          var info = unwrap(cov.infoList || cov.info_list);
          var pick = '';
          if (Array.isArray(info)) {
            for (var k = 0; k < info.length; k++) {
              var im = unwrap(info[k]) || {};
              if (!im.url) continue;
              if (!pick || String(im.imageScene || im.image_scene || '') === 'WB_DFT') pick = String(im.url);
            }
          }
          var inter = unwrap(nc.interactInfo) || unwrap(nc.interact_info) || {};
          notes.push({
            id: String(it.id || it.noteId || nc.noteId || nc.note_id || ''),
            token: String(it.xsecToken || it.xsec_token || nc.xsecToken || nc.xsec_token || ''),
            type: String(nc.type || it.type || ''),
            title: String(nc.displayTitle || nc.display_title || nc.title || ''),
            cover: String(cov.urlDefault || cov.url_default || cov.urlPre || cov.url_pre || pick || ''),
            likes: inter.likedCount != null ? String(inter.likedCount) : '',
            time: Number(nc.time || it.time || 0) || 0
          });
        }
      }
    }
    if (basic || inters || notes.length) {
      var b = basic && typeof basic === 'object' ? basic : {};
      // 只挑需要的原始字符串，避免把 Vue 响应式对象整棵序列化（会循环引用）
      out.ssr = {
        basic: {
          nickname: String(b.nickname || ''),
          images: String(b.images || b.imageb || ''),
          redId: String(b.redId || b.red_id || ''),
          desc: String(b.desc || b.description || ''),
          ipLocation: String(b.ipLocation || b.ip_location || '')
        },
        interactions: Array.isArray(inters) ? inters.map(function(x){ x = unwrap(x) || {}; return { type: String(x.type || ''), count: String(x.count != null ? x.count : '') }; }) : [],
        notes: notes
      };
    }

    // 2) DOM 卡片兜底（SSR 里没拿到笔记时）
    var seen = {};
    var links = document.querySelectorAll('a[href*="/explore/"]');
    for (var li = 0; li < links.length; li++) {
      var a = links[li];
      var href = a.getAttribute('href') || '';
      var m = href.match(/\\/explore\\/([0-9a-f]{24})/i);
      if (!m) continue;
      var id = m[1].toLowerCase();
      if (seen[id]) continue;
      var tm = href.match(/[?&]xsec_token=([^&]+)/);
      var token = tm ? decodeURIComponent(tm[1]) : '';
      var box = a, img = null;
      for (var d = 0; d < 5 && !img; d++) {
        box = box.parentElement || box;
        img = box.querySelector && box.querySelector('img');
        if (box === document.body) break;
      }
      if (!img) continue;
      var src = img.currentSrc || img.src || img.getAttribute('data-src') || '';
      if (!src || src.indexOf('data:') === 0) continue;
      var title = (a.getAttribute('title') || '').trim();
      if (!title && box.querySelector) {
        var t = box.querySelector('[title]');
        if (t) title = (t.getAttribute('title') || '').trim();
      }
      var card = a.closest('section') || box;
      var text = (card.innerText || '').replace(/\\s+/g, ' ').trim();
      if (!title) title = text.slice(0, 80);
      if (!title) title = img.alt || '';
      seen[id] = 1;
      out.cards.push({ id: id, token: token, title: title.slice(0, 120), cover: src, text: text.slice(0, 80) });
    }
    return JSON.stringify(out);
  } catch (e) {
    return JSON.stringify({ href: location.href, title: document.title || '', text: '', cards: [], err: String(e) });
  }
})()`;

/**
 * 用无头浏览器打开小红书主页并截获接口。
 * @returns {Promise<{notes:any[], domCards:any[], cursor:string, hasMore:boolean, profileRaw:any, timeoutMore?:boolean, domFallback?:boolean}>}
 */
async function captureXhsHomepage(userId, { cursor = '', signal, timeout = 36000 } = {}) {
  const wantMore = !!cursor && String(cursor) !== '0';
  const cookie = await getXhsCookie();
  let profileRaw = null;
  let domCards = [];
  let profileDom = null;
  let ssrProfile = null;
  let ssrNotes = [];
  let gotFirst = false;
  let probeSeen = false;
  let pendingFirst = null;
  let apiErr = null;
  let infoErr = null;
  let blockedHits = 0;

  const out = await capturePage(`https://www.xiaohongshu.com/user/profile/${userId}`, {
    timeout,
    pollInterval: 1000,
    userAgent: DESKTOP_UA,
    cookie,
    cookieDomains: ['.xiaohongshu.com'],
    probe: XHS_PROBE_EXPR,
    match: /\/api\/sns\/web\/v1\/(user_posted|user\/otherinfo|user\/info)/,
    onResponse: async ({ url, json }) => {
      if (!json) return null;
      if (/user_posted/.test(url)) {
        if (json.code && json.success === false) {
          apiErr = { code: json.code, msg: String(json.msg || json.message || '') };
          return null;
        }
        const d = json.data || {};
        if (!Array.isArray(d.notes)) return null;
        let reqCursor = '';
        try {
          reqCursor = new URL(url).searchParams.get('cursor') || '';
        } catch {
          /* ignore */
        }
        if (wantMore) {
          if (reqCursor !== String(cursor)) return null;
          return { notes: d.notes, cursor: d.cursor || '', hasMore: !!d.has_more, profileRaw };
        }
        if (gotFirst) return null;
        gotFirst = true;
        // 第一页接口：返回它自带的 cursor / has_more，供「加载更多」续页
        const first = { notes: d.notes, cursor: d.cursor || '', hasMore: !!d.has_more, profileRaw };
        // 还没跑过一次探针就先存着，等把 SSR 首屏笔记也读到手再一起返回，避免丢掉前 30 条
        if (!probeSeen) {
          pendingFirst = first;
          return null;
        }
        return first;
      }
      // user/otherinfo | user/info
      if (json.success === false || (json.code && Number(json.code) !== 0)) {
        infoErr = { code: json.code, msg: String(json.msg || json.message || '') };
        return null;
      }
      const d = json.data || {};
      const u = d.user || d.userInfo || d.user_info || (d.nickname ? d : null);
      if (u && typeof u === 'object') {
        profileRaw = { user: u, data: d };
      }
      return null;
    },
    onProbe: (value, tick) => {
      let info = {};
      try {
        info = JSON.parse(value || '{}');
      } catch {
        /* ignore */
      }
      if (Array.isArray(info.cards) && info.cards.length) domCards = info.cards;
      if (info.href || info.title || info.text) profileDom = { href: String(info.href || ''), title: String(info.title || ''), text: String(info.text || '') };
      if (info.ssr && typeof info.ssr === 'object') {
        if (info.ssr.basic) ssrProfile = info.ssr;
        if (Array.isArray(info.ssr.notes) && info.ssr.notes.length) ssrNotes = info.ssr.notes;
      }
      probeSeen = true;
      if (pendingFirst && !wantMore) return { done: true, value: pendingFirst };
      if (gotFirst) return null;

      // SSR 状态里已有首屏笔记：
      // - 不足 30 篇（一页大小）说明没有更多，直接用 SSR 收尾
      // - 满 30 篇则等页面自己发出的 user_posted 首页接口（带下一段 cursor / has_more），拿到后立即返回；
      //   等不到（第 9 秒）再退回 SSR 列表
      if (!wantMore && ssrNotes.length && tick >= 3 && ssrNotes.length < 30) {
        return {
          done: true,
          value: { notes: [], ssrNotes, ssrProfile, cursor: '', hasMore: false, profileRaw: null, domCards },
        };
      }
      if (!wantMore && ssrNotes.length && tick >= 9) {
        return {
          done: true,
          value: { notes: [], ssrNotes, ssrProfile, cursor: '', hasMore: false, profileRaw, domCards },
        };
      }
      // 有资料但确实没有公开笔记：等接口和 DOM 都确认没有后再返回
      if (!wantMore && tick >= 6 && ssrProfile && !ssrNotes.length && !domCards.length && !apiErr) {
        return {
          done: true,
          value: { notes: [], ssrNotes: [], ssrProfile, cursor: '', hasMore: false, profileRaw: null, domCards: [], hasNoNotes: true },
        };
      }

      // 资料接口明确回「用户不存在 / 参数错误」（如 code -1001）→ 不再等到超时
      if (!wantMore && infoErr && !ssrProfile && !domCards.length && tick >= 2 && /^-?1001$/.test(String(infoErr.code || ''))) {
        return {
          error: new AppError('NOT_FOUND', '小红书用户不存在或已注销', {
            hint: '确认主页链接正确，或从 App 重新复制主页分享链接。',
            detail: `user/otherinfo code=${infoErr.code} ${infoErr.msg}`,
          }),
        };
      }

      // 接口失败明确说登录过期 / 用户不存在
      if (tick >= 3 && !domCards.length && apiErr) {
        if (/登录|login|过期|验证/.test(apiErr.msg)) {
          return { error: xhsBlockedErr(!!cookie, `api ${apiErr.code} ${apiErr.msg}`) };
        }
        if (/不存在|已注销/.test(apiErr.msg)) {
          return { error: new AppError('NOT_FOUND', '小红书用户不存在或已注销', { hint: '确认主页链接正确，或从 App 重新复制主页分享链接。' }) };
        }
      }
      // 整页直出、没有接口请求：DOM 卡片兜底（约 7 秒后）
      if (!wantMore && domCards.length && tick >= 7) {
        return { done: true, value: { notes: [], domCards, cursor: '', hasMore: false, profileRaw, domFallback: true } };
      }
      if (tick < 4) return null;
      const href = String((info && info.href) || '');
      const text = `${(info && info.title) || ''} ${(info && info.text) || ''}`;
      if (domCards.length) return null;
      if (/\/login|website-login|captcha/i.test(href) || /扫码登录|登录后查看|请登录|验证码|安全验证|完成验证/.test(text)) {
        blockedHits += 1;
        if (blockedHits >= 2) return { error: xhsBlockedErr(!!cookie, `redirect/page=${href.slice(0, 70)}`) };
      }
      if (/用户不存在|该用户已注销|账号已注销/.test(text)) {
        return { error: new AppError('NOT_FOUND', '小红书用户不存在或已注销', { hint: '确认主页链接正确，或从 App 重新复制主页分享链接。' }) };
      }
      return null;
    },
    onTick: async (tick, send) => {
      // 加载更多：持续滚动触发页面的 user_posted 下一页；首次解析满一页时也轻推一下帮助触发首页接口
      const shouldScroll = (wantMore && tick >= 2) || (!wantMore && !gotFirst && ssrNotes.length >= 30 && tick >= 3 && tick <= 8);
      if (shouldScroll) {
        try {
          await send('Runtime.evaluate', {
            expression: `(function(){
              var se = document.scrollingElement || document.documentElement;
              window.scrollTo(0, se.scrollHeight);
              var els = [].slice.call(document.querySelectorAll('div')).filter(function(el){
                var s = getComputedStyle(el);
                return /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 100;
              });
              els.forEach(function(el){ el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
              window.dispatchEvent(new Event('scroll'));
              return els.length;
            })()`,
            returnByValue: true,
          });
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 600, deltaX: 0, deltaY: 900 }).catch(() => {});
        } catch {
          /* ignore */
        }
      }
      return null;
    },
    onTimeout: () => {
      if (wantMore) return { notes: [], cursor: '', hasMore: false, profileRaw, timeoutMore: true };
      if (ssrNotes.length) return { notes: [], ssrNotes, ssrProfile, cursor: '', hasMore: false, profileRaw, domFallback: true };
      if (domCards.length) return { notes: [], domCards, cursor: '', hasMore: false, profileRaw, domFallback: true };
      return null;
    },
    timeoutMessage: '打开小红书主页超时',
    timeoutHint: '网络较慢或小红书页面加载不完整，稍后重试；也可以先配置小红书 Cookie 再试。',
  });
  void signal;
  return { ...(out || {}), domCards, profileDom, ssrNotes, ssrProfile };
}

function pickNum(...vals) {
  for (const v of vals) {
    const n = parseCount(v);
    if (n != null) return n;
  }
  return null;
}

/** 资料归一化：优先接口 JSON，缺的用页面 DOM 文本里的「粉丝 / 获赞与收藏 / 关注」补 */
function normalizeXhsProfile(profileRaw, profileDom, userId) {
  const data = (profileRaw && profileRaw.data) || {};
  const u = (profileRaw && profileRaw.user) || {};
  const interactions = Array.isArray(data.interactions) ? data.interactions : Array.isArray(u.interactions) ? u.interactions : [];
  const fromInter = (type) => {
    const it = interactions.find((x) => x && String(x.type || '').toLowerCase() === type);
    return it ? parseCount(it.count) : null;
  };
  const text = (profileDom && profileDom.text) || '';
  let fans = pickNum(fromInter('fans'), u.fans, u.fan_count, u.fans_count, u.followers, u.follower_count);
  let follows = pickNum(fromInter('follows'), u.follows, u.following, u.following_count, u.follow_count);
  let interaction = pickNum(fromInter('interaction'), u.interaction, u.interaction_count, u.collected, u.liked_and_collected, u.total_favorited);
  const notesCount = pickNum(u.notes, u.note_count, u.notes_count, u.noteCount);
  if (fans == null) {
    const m = text.match(/粉丝\s*([\d.]+[万亿]?)/);
    if (m) fans = parseCount(m[1]);
  }
  if (interaction == null) {
    const m = text.match(/获赞与收藏\s*([\d.]+[万亿]?)/);
    if (m) interaction = parseCount(m[1]);
  }
  if (follows == null) {
    const m = text.match(/关注\s*([\d.]+[万亿]?)/);
    if (m) follows = parseCount(m[1]);
  }

  let avatar = u.images || u.image || u.avatar || u.avatar_url || '';
  if (Array.isArray(avatar)) avatar = avatar[0] || '';
  const titleName = String((profileDom && profileDom.title) || '')
    .replace(/的个人主页.*$/, '')
    .replace(/\s*[-–—|]\s*小红书.*$/, '')
    .trim();
  const nickname = cleanText(u.nickname || u.nickName || u.name || '') || titleName || '小红书用户';
  const handle = String(u.red_id || u.redId || u.xhs_id || u.userId || u.user_id || userId || '');
  return {
    userId,
    secUid: userId,
    nickname,
    avatar: String(avatar || ''),
    handle,
    signature: cleanText(u.desc || u.description || u.signature || ''),
    followerCount: fans,
    followingCount: follows,
    totalFavorited: interaction,
    awemeCount: notesCount,
    verify: cleanText((u.verify_info && u.verify_info.verified_desc) || u.verified_desc || ''),
    ipLocation: cleanText(u.ipLocation || u.ip_location || ''),
    uid: String(u.user_id || u.userId || userId || ''),
  };
}

function authorFromProfile(profile) {
  return {
    nickname: profile.nickname,
    avatar: profile.avatar,
    handle: profile.handle,
    uid: profile.uid || profile.userId || '',
    signature: profile.signature,
  };
}

/** user_posted 的笔记卡 → 主页作品对象（精简、detailReady:false，点开时再用 parseXhs 取详情） */
function noteCardToWork(item, profile, userId) {
  if (!item || typeof item !== 'object') return null;
  const nc = item.note_card || item.noteCard || {};
  const id = String(item.id || item.note_id || item.noteId || nc.note_id || nc.id || '').toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(id)) return null;
  const token = String(item.xsec_token || item.xsecToken || nc.xsec_token || nc.xsecToken || '');
  const isVideo = String(nc.type || item.type || '').toLowerCase() === 'video';
  const rawTitle = cleanText(nc.display_title || nc.displayTitle || nc.title || nc.desc || '');
  const coverObj = nc.cover || {};
  let cover =
    coverObj.url_default ||
    coverObj.urlDefault ||
    coverObj.url ||
    coverObj.url_pre ||
    coverObj.urlPre ||
    (Array.isArray(coverObj.info_list) ? (coverObj.info_list[0] && coverObj.info_list[0].url) || '' : '') ||
    '';
  const inter = nc.interact_info || nc.interactInfo || {};
  const likes = pickNum(inter.liked_count, inter.likedCount, inter.liked);
  const pageUrl = token
    ? `https://www.xiaohongshu.com/explore/${id}?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_user`
    : `https://www.xiaohongshu.com/explore/${id}`;
  return {
    platform: 'xhs',
    platformName: '小红书',
    type: isVideo ? 'video' : 'images',
    id,
    sourceUrl: `https://www.xiaohongshu.com/user/profile/${userId}`,
    pageUrl,
    title: shortTitle(rawTitle) || `笔记 ${id.slice(-6)}`,
    desc: rawTitle,
    tags: [...new Set((rawTitle.match(/#[^\s#]+/g) || []).map((t) => t.replace(/^#/, '')))],
    author: authorFromProfile(profile),
    stats: { likes, comments: null, collects: null, shares: null, plays: null },
    publishedAt: Number(nc.time || item.time) || null,
    ipLocation: '',
    images: [],
    video: null,
    liveCount: 0,
    cover,
    detailReady: false,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/** SSR 首屏笔记（探针扁平化后的 {id,token,type,title,cover,likes,time}）→ 主页作品对象 */
function ssrNoteToWork(n, profile, userId) {
  if (!n || typeof n !== 'object') return null;
  const id = String(n.id || '').toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(id)) return null;
  const token = String(n.token || '');
  const isVideo = String(n.type || '').toLowerCase() === 'video';
  const pageUrl = token
    ? `https://www.xiaohongshu.com/explore/${id}?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_user`
    : `https://www.xiaohongshu.com/explore/${id}`;
  const rawTitle = cleanText(n.title || '');
  return {
    platform: 'xhs',
    platformName: '小红书',
    type: isVideo ? 'video' : 'images',
    id,
    sourceUrl: `https://www.xiaohongshu.com/user/profile/${userId}`,
    pageUrl,
    title: shortTitle(rawTitle) || `笔记 ${id.slice(-6)}`,
    desc: rawTitle,
    tags: [...new Set((rawTitle.match(/#[^\s#]+/g) || []).map((t) => t.replace(/^#/, '')))],
    author: authorFromProfile(profile),
    stats: { likes: pickNum(n.likes), comments: null, collects: null, shares: null, plays: null },
    publishedAt: Number(n.time) || null,
    ipLocation: '',
    images: [],
    video: null,
    liveCount: 0,
    cover: String(n.cover || ''),
    detailReady: false,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/** DOM 兜底卡片 → 精简作品（类型未知，只标「笔记」；点赞从卡片文本尾部尝试解析） */
function domCardToXhsWork(card, profile, userId) {
  if (!card) return null;
  const id = String(card.id || '').toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(id)) return null;
  const token = String(card.token || '');
  const title = cleanText(card.title || '') || `笔记 ${id.slice(-6)}`;
  const pageUrl = token
    ? `https://www.xiaohongshu.com/explore/${id}?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_user`
    : `https://www.xiaohongshu.com/explore/${id}`;
  const lm = String(card.text || '').match(/([\d.]+万?)\s*$/);
  return {
    platform: 'xhs',
    platformName: '小红书',
    type: 'images',
    unknownType: true,
    id,
    sourceUrl: `https://www.xiaohongshu.com/user/profile/${userId}`,
    pageUrl,
    title: shortTitle(title) || `笔记 ${id.slice(-6)}`,
    desc: title,
    tags: [...new Set((title.match(/#[^\s#]+/g) || []).map((t) => t.replace(/^#/, '')))],
    author: authorFromProfile(profile),
    stats: { likes: lm ? parseCount(lm[1]) : null, comments: null, collects: null, shares: null, plays: null },
    publishedAt: null,
    ipLocation: '',
    images: [],
    video: null,
    liveCount: 0,
    cover: card.cover || '',
    detailReady: false,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/**
 * 解析小红书主页（首屏：SSR 状态 + 页面自动发出的第一页 user_posted；支持「加载更多」）。
 * @param {string} rawInput 主页链接 / 分享文案
 * @param {{signal?: AbortSignal}} [opts]
 */
async function parseXhsHomepage(rawInput, opts = {}) {
  const { userId, sourceUrl } = await resolveXhsUser(rawInput, opts.signal);
  const page = await captureXhsHomepage(userId, { cursor: '', signal: opts.signal });
  const apiProfile = page.profileRaw || null;
  const ssrProfile = page.ssrProfile || null;
  let profileRaw = apiProfile;
  if (ssrProfile) {
    const user = { ...(ssrProfile.basic || {}), ...((apiProfile && apiProfile.user) || {}) };
    const fromApi = apiProfile && apiProfile.data && Array.isArray(apiProfile.data.interactions) ? apiProfile.data.interactions : [];
    const interactions = fromApi.length ? fromApi : ssrProfile.interactions || [];
    profileRaw = { user, data: { ...((apiProfile && apiProfile.data) || {}), interactions } };
  }
  const profile = normalizeXhsProfile(profileRaw, page.profileDom, userId);

  const ssrWorks = (page.ssrNotes || []).map((n) => ssrNoteToWork(n, profile, userId)).filter(Boolean);
  const apiWorks = (page.notes || []).map((n) => noteCardToWork(n, profile, userId)).filter(Boolean);
  let works = [];
  let source = '';
  let domFallback = false;
  if (ssrWorks.length || apiWorks.length) {
    const seen = new Set();
    for (const w of [...ssrWorks, ...apiWorks]) {
      if (seen.has(w.id)) continue;
      seen.add(w.id);
      works.push(w);
    }
    source = apiWorks.length ? (ssrWorks.length ? 'ssr+api' : 'api') : 'ssr';
  }
  if (!works.length && page.domCards && page.domCards.length) {
    works = page.domCards.map((c) => domCardToXhsWork(c, profile, userId)).filter(Boolean);
    if (works.length) {
      source = 'dom';
      domFallback = true;
    }
  }

  if (!works.length) {
    throw new AppError('NO_MEDIA', '这个小红书主页没有读到公开笔记', {
      title: '没有找到笔记',
      hint: '主页可能没有发布笔记、笔记都设为私密，或页面没有加载完整。可以先在右上角配置「小红书 Cookie」再试；也可能稍后重试一次。',
      detail: `notes=${(page.notes || []).length}, ssr_notes=${(page.ssrNotes || []).length}, dom_cards=${(page.domCards || []).length}`,
    });
  }
  // 页面给出了下一页 cursor 且 has_more=true 才显示「加载更多」
  const canMore = !!page.hasMore && !!page.cursor;
  return {
    platform: 'xhs',
    platformName: '小红书',
    type: 'homepage',
    secUid: userId,
    userId,
    sourceUrl,
    pageUrl: `https://www.xiaohongshu.com/user/profile/${userId}`,
    profile,
    works,
    cursor: canMore ? page.cursor : '',
    hasMore: canMore,
    domFallback,
    source,
    fetchedAt: Date.now(),
    demo: false,
  };
}

/** 加载更多小红书主页笔记（滚动触发下一页 user_posted） */
async function parseXhsUserMore(userId, cursor, opts = {}) {
  if (!findUserId(`https://www.xiaohongshu.com/user/profile/${userId}`) || !cursor) {
    throw new AppError('BAD_REQUEST', '缺少 user_id 或 cursor 参数');
  }
  const page = await captureXhsHomepage(userId, { cursor: String(cursor), signal: opts.signal, timeout: 26000 });
  const profile = normalizeXhsProfile(page.profileRaw, page.profileDom, userId);
  const works = page.timeoutMore ? [] : (page.notes || []).map((n) => noteCardToWork(n, profile, userId)).filter(Boolean);
  return {
    platform: 'xhs',
    type: 'homepage-more',
    secUid: userId,
    works,
    cursor: page.timeoutMore ? '' : page.cursor || '',
    hasMore: page.timeoutMore ? false : !!page.hasMore && works.length > 0,
    exhausted: !!page.timeoutMore,
    fetchedAt: Date.now(),
  };
}

module.exports = {
  isXhsProfileUrl,
  findUserId,
  resolveXhsUser,
  parseXhsHomepage,
  parseXhsUserMore,
  _internal: { normalizeXhsProfile, noteCardToWork, domCardToXhsWork, XHS_PROBE_EXPR },
};
