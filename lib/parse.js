'use strict';

const { parseInput } = require('./extract');
const { parseDouyin } = require('./douyin');
const { parseXhs } = require('./xhs');
const { isUserProfileUrl, parseUserHomepage } = require('./douyin-user');

/**
 * 统一解析入口：识别平台 → 调用对应解析器。
 * 抖音主页链接（/user/MS4w…）走主页作品解析（无头浏览器），其余走作品解析。
 * 出错时把 platform 挂到错误对象上，前端据此展示对应平台的处理入口（如小红书 Cookie 配置）。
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
    return await parseXhs(url, signal);
  } catch (err) {
    if (err && typeof err === 'object' && !err.platform) err.platform = platform;
    throw err;
  }
}

module.exports = { parseWork };
