'use strict';

const { AppError } = require('./errors');

const KNOWN_HOST_RE =
  /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:douyin\.com|iesdouyin\.com|xiaohongshu\.com|xhslink\.com)(?::\d+)?\/[^\s\u4e00-\u9fff，。；、！？）】》」』“”"'<>]*/i;
const GENERIC_URL_RE = /https?:\/\/[^\s\u4e00-\u9fff，。；、！？）】》」』“”"'<>]+/i;
const TRAILING_JUNK_RE = /[).,;:!?，。；：！？、）】》]+$/;

const DOUYIN_SUFFIXES = ['douyin.com', 'iesdouyin.com'];
const XHS_SUFFIXES = ['xiaohongshu.com', 'xhslink.com'];

function hostMatches(hostname, suffixes) {
  const h = String(hostname || '').toLowerCase();
  return suffixes.some((s) => h === s || h.endsWith('.' + s));
}

function detectPlatformByHost(hostname) {
  if (hostMatches(hostname, DOUYIN_SUFFIXES)) return 'douyin';
  if (hostMatches(hostname, XHS_SUFFIXES)) return 'xhs';
  return null;
}

/**
 * 从用户粘贴的内容（可能是一整段分享文案）里找出作品链接与平台。
 * @returns {{ url: string, platform: 'douyin'|'xhs' }}
 */
function parseInput(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) {
    throw new AppError('EMPTY_INPUT', '请先粘贴抖音或小红书的作品链接', {
      hint: '在 App 里点“分享 → 复制链接”，把整段文案粘进来也可以。',
    });
  }
  if (text.length > 4000) {
    throw new AppError('INVALID_LINK', '输入内容过长', { hint: '只需粘贴包含作品链接的那一段分享文案。' });
  }

  // 1) 直接命中已知平台域名（允许不带 http://）
  const known = text.match(KNOWN_HOST_RE);
  if (known) {
    let candidate = known[0].replace(TRAILING_JUNK_RE, '');
    if (!/^https?:\/\//i.test(candidate)) candidate = 'https://' + candidate;
    try {
      const u = new URL(candidate);
      const platform = detectPlatformByHost(u.hostname);
      if (platform) return { url: u.toString(), platform };
    } catch {
      /* 落到下面的通用判断 */
    }
  }

  // 2) 是链接，但不属于支持的平台
  const generic = text.match(GENERIC_URL_RE);
  if (generic) {
    const candidate = generic[0].replace(TRAILING_JUNK_RE, '');
    try {
      const u = new URL(candidate);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        throw new AppError('UNSUPPORTED_PLATFORM', `暂不支持解析 ${u.hostname} 的链接`, {
          hint: '目前只支持抖音（douyin.com / v.douyin.com）和小红书（xiaohongshu.com / xhslink.com）的作品链接。',
          detail: u.hostname,
        });
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
    }
  }

  throw new AppError('INVALID_LINK', '没有在输入里找到有效链接', {
    hint: '链接通常长这样：https://v.douyin.com/xxxxxxx/ 或 https://xhslink.com/a/xxxxxxx，请确认已完整复制。',
  });
}

module.exports = { parseInput, detectPlatformByHost, KNOWN_HOST_RE };
