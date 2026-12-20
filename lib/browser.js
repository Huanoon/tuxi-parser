'use strict';

/**
 * 极简「无头浏览器抓取」工具（零依赖）：
 * 用本机已安装的 Edge / Chrome 无头模式打开页面，等页面里的接口返回 JSON，
 * 把命中的响应体交回给调用方。抖音主页作品列表接口带签名（a_bogus），
 * 由页面自己的脚本生成，所以走真实浏览器最稳。
 *
 * 要求：Node 22+（内置全局 WebSocket）、本机装有 Edge 或 Chrome。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { AppError } = require('./errors');

const PROFILE_ROOT = path.join(os.tmpdir(), 'tuxi-browser-profiles');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function runCapture(url, opts) {
  const bin = opts.bin || findBrowser();
  if (!bin) {
    throw new AppError('NO_BROWSER', '本机没有找到 Chrome 或 Edge', {
      hint: '这个功能需要用本机浏览器的无头模式执行抖音网页脚本。装好 Edge / Chrome 后重试；也可用环境变量 BROWSER_PATH 指定浏览器 exe。',
      status: 501,
    });
  }
  if (typeof WebSocket === 'undefined') {
    throw new AppError('NO_BROWSER', '当前 Node 版本不支持内置 WebSocket', {
      hint: '主页作品功能需要 Node 22 及以上（node -v 查看版本）。',
      status: 501,
    });
  }

  const port = await freePort();
  // 每次抓取都用全新的临时配置目录：冷启动（无历史 Cookie）时抖音才会走客户端接口拿作品列表；
  // 复用旧配置会命中“整页 SSR 直出”的版本，作品 JSON 不再走 XHR，反而截不到。
  const profileDir = path.join(PROFILE_ROOT, `p${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  try {
    fs.mkdirSync(profileDir, { recursive: true });
  } catch {
    /* ignore */
  }
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--mute-audio',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1440,1000',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];
  const proc = spawn(bin, args, { stdio: 'ignore', windowsHide: true });
  proc.on('error', () => {});
  let ws = null;

  const timeout = opts.timeout || 32000;

  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(() => {
        try {
          if (opts.onTimeout) {
            const fallback = opts.onTimeout();
            if (fallback) return finish(resolve, fallback);
          }
        } catch {
          /* ignore */
        }
        finish(
          reject,
          new AppError('TIMEOUT', opts.timeoutMessage || '用无头浏览器加载页面超时', {
            hint: opts.timeoutHint || '网络较慢或页面被拦截，稍后重试。',
          })
        );
      }, timeout);

      (async () => {
        // 等 DevTools 端口就绪
        let wsUrl = '';
        for (let i = 0; i < 64 && !wsUrl && !settled; i++) {
          try {
            const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
            const page = list.find((t) => t.type === 'page');
            if (page) wsUrl = page.webSocketDebuggerUrl;
          } catch {
            /* 还没起来 */
          }
          if (!wsUrl) await sleep(250);
        }
        if (!wsUrl) {
          return finish(
            reject,
            new AppError('NO_BROWSER', '浏览器启动失败或被提前关闭', {
              hint: '可能有残留的 msedge / chrome 无头进程占用配置目录，稍后重试或重启电脑；也可以用 BROWSER_PATH 指定一个干净的浏览器路径。',
            })
          );
        }

        ws = new WebSocket(wsUrl);
        const pend = new Map();
        let seq = 0;
        const send = (method, params = {}) =>
          new Promise((res, rej) => {
            const id = ++seq;
            pend.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
          });

        ws.addEventListener('message', (ev) => {
          let m;
          try {
            m = JSON.parse(ev.data);
          } catch {
            return;
          }
          if (m.id && pend.has(m.id)) {
            const p = pend.get(m.id);
            pend.delete(m.id);
            if (m.error) p.rej(new Error(m.error.message || 'cdp error'));
            else p.res(m.result);
            return;
          }
          if (m.method === 'Network.responseReceived' && opts.match && opts.match.test(m.params.response.url)) {
            const { requestId, response } = m.params;
            (async () => {
              try {
                const body = await send('Network.getResponseBody', { requestId });
                let json = null;
                try {
                  json = JSON.parse(body.body);
                } catch {
                  return;
                }
                if (settled) return;
                const r = await opts.onResponse({ url: response.url, status: response.status, json });
                if (r !== undefined && r !== null) finish(resolve, r);
              } catch {
                /* 响应体可能已被浏览器回收，忽略这一次 */
              }
            })();
          }
        });

        await new Promise((res, rej) => {
          ws.addEventListener('open', res, { once: true });
          ws.addEventListener('error', () => rej(new Error('DevTools WebSocket 连接失败')), { once: true });
        });
        await send('Page.enable');
        await send('Runtime.enable');
        await send('Network.enable');
        // 关键：禁用缓存。否则复访时作品列表可能直接走浏览器缓存，Network.responseReceived 不触发，截不到 JSON
        try {
          await send('Network.setCacheDisabled', { cacheDisabled: true });
        } catch {
          /* ignore */
        }
        await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
        try {
          await send('Page.addScriptToEvaluateOnNewDocument', {
            source: "Object.defineProperty(navigator, 'webdriver', { get: () => undefined });",
          });
        } catch {
          /* 不影响主流程 */
        }
        // 可选：页面脚本加载前注入的初始化脚本（如请求日志 / 调试钩子）
        if (opts.initScript) {
          try {
            await send('Page.addScriptToEvaluateOnNewDocument', { source: String(opts.initScript) });
          } catch {
            /* ignore */
          }
        }
        // 可选：自定义 UA（小红书需要普通桌面 UA，无头 UA 容易被要求验证）
        if (opts.userAgent) {
          try {
            await send('Emulation.setUserAgentOverride', { userAgent: opts.userAgent, acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.6', platform: 'Win32' });
          } catch {
            /* ignore */
          }
        }
        // 可选：把用户配置的登录 Cookie 注入无头浏览器（用它自己的账号登录态抓主页/加载更多）
        if (opts.cookie && Array.isArray(opts.cookieDomains) && opts.cookieDomains.length) {
          const pairs = String(opts.cookie)
            .split(';')
            .map((s) => s.trim())
            .filter((s) => s.includes('='))
            .map((s) => ({ name: s.slice(0, s.indexOf('=')).trim(), value: s.slice(s.indexOf('=') + 1).trim() }))
            .filter((c) => /^[A-Za-z0-9_\-.]+$/.test(c.name) && c.value);
          for (const domain of opts.cookieDomains) {
            try {
              await send('Network.setCookies', {
                cookies: pairs.map((c) => ({ name: c.name, value: c.value, domain, path: '/', secure: true, httpOnly: false, sameSite: 'None' })),
              });
            } catch {
              /* Cookie 注入失败不阻断（页面会按未登录处理） */
            }
          }
        }
        await send('Page.navigate', { url });

        const every = opts.pollInterval || 1000;
        let tick = 0;
        const loop = setInterval(async () => {
          if (settled) {
            clearInterval(loop);
            return;
          }
          tick++;
          try {
            let value;
            if (opts.probe) {
              const r = await send('Runtime.evaluate', { expression: opts.probe, returnByValue: true, awaitPromise: true });
              value = r && r.result ? r.result.value : undefined;
              if (opts.onProbe) {
                const out = opts.onProbe(value, tick);
                if (out && out.done) return finish(resolve, out.value);
                if (out && out.error) return finish(reject, out.error);
              }
            }
            if (opts.onTick) {
              const out = await opts.onTick(tick, send, value);
              if (out && out.done) return finish(resolve, out.value);
              if (out && out.error) return finish(reject, out.error);
            }
          } catch {
            /* 页面跳转中 evaluate 可能失败，下一拍再试 */
          }
        }, every);
        if (loop.unref) loop.unref();
      })().catch((err) => finish(reject, err));
    });
  } finally {
    try {
      if (ws) ws.close();
    } catch {
      /* ignore */
    }
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
    // 稍等再清掉本次的临时配置目录（Windows 上进程退出前文件可能还被占用，删不掉就留给系统临时目录清理）
    setTimeout(() => {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }, 1200).unref();
  }
}

/** 串行队列：无头浏览器共用同一个用户数据目录，不能并发启动两个 */
let queue = Promise.resolve();

/**
 * @param {string} url 要打开的页面
 * @param {{
 *   match?: RegExp, timeout?: number, pollInterval?: number, probe?: string,
 *   onResponse?: (info: {url:string,status:number,json:any}) => any,
 *   onProbe?: (value:any, tick:number) => ({done:boolean,value?:any}|{error:Error}|null|undefined|false),
 *   onTick?: (tick:number, send:Function, value:any) => Promise<any>,
 *   onTimeout?: () => any, timeoutMessage?: string, timeoutHint?: string, bin?: string
 * }} opts
 */
function capturePage(url, opts) {
  const run = () => runCapture(url, opts);
  const p = queue.then(run, run);
  queue = p.then(
    () => {},
    () => {}
  );
  return p;
}

module.exports = { capturePage, findBrowser, PROFILE_ROOT };
