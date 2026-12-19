'use strict';

/**
 * 统一的业务错误：code 供前端区分状态，message 给用户看，hint 是下一步建议。
 */
class AppError extends Error {
  constructor(code, message, opts = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.title = opts.title || '';
    this.hint = opts.hint || '';
    this.status = opts.status || 400;
    this.detail = opts.detail || '';
    this.platform = opts.platform || '';
  }

  toJSON() {
    return {
      code: this.code,
      title: this.title,
      message: this.message,
      hint: this.hint,
      detail: this.detail,
      platform: this.platform,
    };
  }
}

const CODE_TITLES = {
  EMPTY_INPUT: '还没有输入链接',
  INVALID_LINK: '链接格式不正确',
  UNSUPPORTED_PLATFORM: '暂不支持这个平台',
  NOT_FOUND: '作品不存在或已删除',
  UNAVAILABLE: '内容暂时无法访问',
  BLOCKED: '需要登录或验证',
  TIMEOUT: '请求超时',
  NETWORK: '网络连接失败',
  UPSTREAM: '平台响应异常',
  PARSE_FAILED: '解析失败',
  NO_MEDIA: '没有找到可下载的内容',
  BAD_REQUEST: '请求参数有误',
  INTERNAL: '服务内部错误',
};

function titleOf(code) {
  return CODE_TITLES[code] || '解析失败';
}

module.exports = { AppError, CODE_TITLES, titleOf };
