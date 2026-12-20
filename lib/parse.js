'use strict';

const { parseInput } = require('./extract');
const { parseDouyin } = require('./douyin');
const { parseXhs } = require('./xhs');
const { isUserProfileUrl, parseUserHomepage } = require('./douyin-user');
const { isXhsProfileUrl, parseXhsHomepage } = require('./xhs-user');

/**
 * 统一解析入口：识别平台 → 主页 / 作品分流。
 * - 抖音主页（/user/MS4w… 或主页短链）→ parseUserHomepage（无头浏览器，可注入抖音 Cookie）
 * - 小红书主页（/user/profile/… 或 xhslink 主页短链）→ parseXhsHomepage（无头浏览器，带小红书 Cookie）
 * - 其余作品链接走各自的单作品解析；小红书短链无法定位笔记时会再按主页试一次。
 * 出错时把 platform 挂到错误对象上，前端据此展示对应平台的处理入口（如 Cookie 配置）。
 * @param {string} rawInput 用户粘贴的链接或整段分享文案
 * @param {AbortSignal} [signal]
 */
async function parseWork(rawInput, signal) {
  const { url, platform } = parseInput(rawInput);
  try {
    if (platform === 'douyin') {
      if (isUserProfileUrl(rawInput) || isUserProfileUrl(url)) {
        return await parseUserHomepage(rawInput, { signal });
      }
      return await parseDouyin(url, signal);
    }

    // 小红书
    if (isXhsProfileUrl(rawInput) || isXhsProfileUrl(url)) {
      return await parseXhsHomepage(rawInput, { signal });
    }
    try {
      return await parseXhs(url, signal);
    } catch (err) {
      // xhslink 短链可能指向博主主页而不是单篇笔记
      if (err && err.code === 'NOT_FOUND' && /xhslink\.com/i.test(url)) {
        try {
          return await parseXhsHomepage(rawInput, { signal });
        } catch (err2) {
          if (err2 && err2.code === 'NOT_FOUND' && /无法从链接中定位小红书主页/.test(err2.message || '')) throw err;
          throw err2;
        }
      }
      throw err;
    }
  } catch (err) {
    if (err && typeof err === 'object' && !err.platform) err.platform = platform;
    throw err;
  }
}

module.exports = { parseWork };
