/* 图析 · 前端逻辑（原生 JS，无构建步骤） */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  const el = {
    form: $('#parseForm'),
    input: $('#linkInput'),
    parseBtn: $('#parseBtn'),
    pasteBtn: $('#pasteBtn'),
    clearBtn: $('#clearBtn'),
    samples: $('#samples'),
    history: $('#history'),
    stage: $('#stage'),
    lightbox: $('#lightbox'),
    lbImg: $('#lbImg'),
    lbCap: $('#lbCap'),
    lbCount: $('#lbCount'),
    lbPrev: $('#lbPrev'),
    lbNext: $('#lbNext'),
    lbDownload: $('#lbDownload'),
    lbVideo: $('#lbVideo'),
    toasts: $('#toasts'),
    cookieBtn: $('#cookieBtn'),
    cookieDot: $('#cookieDot'),
    cookieBtnText: $('#cookieBtnText'),
    douyinCookieBtn: $('#douyinCookieBtn'),
    douyinDot: $('#douyinDot'),
    douyinCookieBtnText: $('#douyinCookieBtnText'),
    cookieModal: $('#cookieModal'),
    cookieTitle: $('#cookieTitle'),
    cookieDesc: $('#cookieDesc'),
    cookieSteps: $('#cookieSteps'),
    cookieInput: $('#cookieInput'),
    cookieStatus: $('#cookieStatus'),
    cookieError: $('#cookieError'),
    cookieClearBtn: $('#cookieClearBtn'),
    cookieSaveBtn: $('#cookieSaveBtn'),
    cookieSaveText: $('#cookieSaveText'),
  };

  const STEPS = ['识别链接与平台', '请求作品页面', '提取图片与实况地址'];
  const MIN_LOADING = 560;
  const HIST_KEY = 'tuxi.history.v1';

  const state = {
    loading: false,
    result: null,
    error: null,
    query: null,
    home: null,
    homeDetail: null,
    moreBusy: false,
    retryMoreHome: false,
    zipBusy: false,
    stepTimers: [],
    cookies: { xhs: null, douyin: null },
    cookieMode: 'xhs',
    lb: { open: false, index: 0 },
  };

  /* ------------------------------------------------------------------ */
  /* 小工具                                                              */
  /* ------------------------------------------------------------------ */

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ESC_MAP[c]);
  }

  function fmtCount(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    if (n >= 1e8) return (n / 1e8).toFixed(1).replace(/\.0$/, '') + '亿';
    if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
    return String(n);
  }

  function fmtDate(ts) {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function fmtClock(ts) {
    const d = new Date(ts || Date.now());
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /** 视频时长（秒）→ m:ss */
  function fmtVideoDuration(sec) {
    if (!sec || sec <= 0) return '';
    const s = Math.round(sec);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function assetSrc(url, ref) {
    if (!url) return '';
    if (String(url).startsWith('/demo-assets/')) return url;
    return `/api/asset?url=${encodeURIComponent(url)}${ref ? '&ref=' + encodeURIComponent(ref) : ''}`;
  }

  function buildQuery(params) {
    return Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
      .join('&');
  }

  /** 下载文件名前缀：取标题前 6 个字（去掉换行 / 文件名非法字符与空白），没有标题就用文案，再没有就「作品」 */
  function fileBase(data) {
    const rawTitle = (data && (data.title || data.desc || data.profile && data.profile.nickname)) || '作品';
    const seg = String(rawTitle)
      .replace(/[\\/:*?"<>|\r\n\t#]/g, '')
      .replace(/\s+/g, '');
    let s = Array.from(seg).slice(0, 6).join('');
    s = s.replace(/^\.+/, '').replace(/[. ]+$/, '');
    return s || '作品';
  }

  /** 序号：001、002…（3 位） */
  function seqNo(n) {
    return String(Math.max(1, Number(n) || 1)).padStart(3, '0');
  }

  function imageItems(data) {
    const base = fileBase(data);
    return data.images.map((im, i) => ({
      url: im.url,
      kind: 'image',
      name: `${base}_${seqNo(i + 1)}.jpg`,
      ref: data.pageUrl,
      live: im.live || null,
    }));
  }

  function liveItemAt(data, imageIndex) {
    const im = data.images[imageIndex];
    if (!im || !im.live) return null;
    const base = fileBase(data);
    return {
      url: im.live.url,
      kind: 'video',
      // 实况视频沿用对应图片的序号：第 3 张图 → xxx_003.mp4
      name: `${base}_${seqNo(im.index != null ? im.index : imageIndex + 1)}.mp4`,
      ref: data.pageUrl,
    };
  }

  function liveItems(data) {
    return data.images.map((im, i) => (im.live ? liveItemAt(data, i) : null)).filter(Boolean);
  }

  function shortName(name) {
    const s = String(name || '');
    return s.length > 26 ? s.slice(0, 12) + '…' + s.slice(-10) : s;
  }

  /* ------------------------------------------------------------------ */
  /* Toast                                                               */
  /* ------------------------------------------------------------------ */

  let toastSeq = 0;

  function iconFor(kind) {
    if (kind === 'loading') return '<span class="spinner"></span>';
    const id = kind === 'ok' ? 'i-check' : kind === 'err' ? 'i-alert' : 'i-info';
    return `<svg class="ico"><use href="#${id}"/></svg>`;
  }

  function dismissToast(node, ms) {
    clearTimeout(node._timer);
    node._timer = setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => node.remove(), 240);
    }, ms);
  }

  function toast(text, kind = 'info', duration = 3200) {
    const node = document.createElement('div');
    node.className = `toast ${kind}`;
    node.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    node.innerHTML = `${iconFor(kind)}<span>${esc(text)}</span>`;
    el.toasts.appendChild(node);
    while (el.toasts.children.length > 4) el.toasts.firstElementChild.remove();
    if (duration > 0) dismissToast(node, duration);
    return node;
  }

  function updateToast(node, text, kind = 'ok', duration = 3400) {
    if (!node || !node.isConnected) return toast(text, kind, duration);
    node.className = `toast ${kind}`;
    node.innerHTML = `${iconFor(kind)}<span>${esc(text)}</span>`;
    dismissToast(node, duration);
    return node;
  }

  /* ------------------------------------------------------------------ */
  /* 下载                                                                */
  /* ------------------------------------------------------------------ */

  function filenameFromCD(cd) {
    if (!cd) return '';
    let m = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (m) {
      try {
        return decodeURIComponent(m[1].trim().replace(/^"|"$/g, ''));
      } catch {
        /* ignore */
      }
    }
    m = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
    return m ? m[1].trim() : '';
  }

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'download';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function errorMessageOf(res) {
    try {
      const json = await res.json();
      if (json && json.error) {
        return json.error.hint ? `${json.error.message}（${json.error.hint}）` : json.error.message || '请求失败';
      }
    } catch {
      /* ignore */
    }
    return `请求失败（HTTP ${res.status}）`;
  }

  async function fetchBinary(url) {
    let res;
    try {
      res = await fetch(url);
    } catch {
      throw new Error('连接本地服务失败');
    }
    if (!res.ok) throw new Error(await errorMessageOf(res));
    const type = res.headers.get('content-type') || '';
    if (type.includes('application/json')) {
      // 理论上不会发生；兜底把服务端错误信息带出来
      throw new Error(await errorMessageOf(res));
    }
    const blob = await res.blob();
    const filename = filenameFromCD(res.headers.get('content-disposition'));
    return { blob, filename };
  }

  /* ------------------------------------------------------------------ */
  /* 下载格式（图片 JPG / PNG；实况图可选「视频」存 MP4）：浏览器端转换 + 客户端 ZIP */
  /* ------------------------------------------------------------------ */

  const IMG_FORMAT_KEY = 'tuxi.imgFormat.v1';
  const IMG_FORMATS = {
    jpg: { key: 'jpg', mime: 'image/jpeg', ext: '.jpg', label: 'JPG', quality: 0.92 },
    png: { key: 'png', mime: 'image/png', ext: '.png', label: 'PNG' },
    video: { key: 'video', mime: 'video/mp4', ext: '.mp4', label: '视频', quality: 0 },
  };

  function getImgFormat() {
    try {
      const v = localStorage.getItem(IMG_FORMAT_KEY);
      return v === 'png' || v === 'video' ? v : 'jpg';
    } catch {
      return 'jpg';
    }
  }

  /** 「视频」只作用于实况图：普通图片仍按 JPG 保存，避免出现 WebP 或无法保存的情况 */
  function stillImageFormat(fmtKey) {
    return fmtKey === 'png' ? 'png' : 'jpg';
  }

  /** 「打包下载」按钮文案：视频模式下说明实况图（MP4）与普通图（JPG）各存什么 */
  function zipButtonLabel(fmtKey, total, live) {
    if (fmtKey === 'video') {
      return live ? `打包下载 · ${live} 段实况MP4 + ${total - live} 张 JPG` : `打包下载 · ${total} 张 JPG（无实况）`;
    }
    return `打包下载 · ${total} 张 ${IMG_FORMATS[fmtKey].label}`;
  }

  /** 切换下载格式，并同步结果区按钮文案与灯箱 */
  function setImgFormat(key) {
    const next = key === 'png' || key === 'video' ? key : 'jpg';
    try {
      localStorage.setItem(IMG_FORMAT_KEY, next);
    } catch {
      /* 隐私模式下可能写不了，忽略 */
    }
    $$('.fmt-opt', el.stage).forEach((b) => {
      const on = b.dataset.fmt === next;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const zipBtn = $('[data-global="zip-images"]', el.stage);
    const zipLabel = zipBtn && zipBtn.querySelector('[data-zip-label]');
    if (zipLabel) {
      zipLabel.textContent = zipButtonLabel(next, Number(zipBtn.dataset.count) || 0, Number(zipBtn.dataset.live) || 0);
    }
    if (state.lb.open) syncLightbox();
  }

  function stripExt(name) {
    const s = String(name || '');
    const dot = s.lastIndexOf('.');
    return dot > 0 ? s.slice(0, dot) : s;
  }

  function formatBytes(n) {
    return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  function mimeLabel(type) {
    const map = { 'image/webp': 'WebP', 'image/avif': 'AVIF', 'image/png': 'PNG', 'image/jpeg': 'JPG', 'image/jpg': 'JPG', 'image/svg+xml': 'SVG', 'image/gif': 'GIF', 'image/heic': 'HEIC' };
    return map[type] || type || '未知格式';
  }

  async function decodeImageBlob(blob) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(blob);
        if (bmp && (bmp.width || bmp.height)) return bmp;
      } catch {
        /* SVG 等情况交给 <img> 兜底 */
      }
    }
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('浏览器无法解码这张图片，转换失败'));
      };
      img.src = url;
    });
  }

  async function encodeImageBlob(decoded, fmt) {
    const w = decoded.width || decoded.naturalWidth;
    const h = decoded.height || decoded.naturalHeight;
    if (!w || !h) throw new Error('图片尺寸异常，无法转换格式');
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持图片转换');
    if (fmt.mime === 'image/jpeg') {
      // JPEG 没有透明通道，先铺白底，避免透明区域变黑
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(decoded, 0, 0, w, h);
    if (decoded && typeof decoded.close === 'function') decoded.close();
    const out = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), fmt.mime, fmt.quality));
    canvas.width = 0;
    canvas.height = 0;
    if (!out) throw new Error('图片转换失败（画布为空）');
    return out;
  }

  /**
   * 取原图并确保输出为所选格式：
   * - 原图已经是目标格式（JPG→JPEG、PNG→PNG）直接保存原始字节，不重新压缩
   * - WebP / AVIF / SVG 等一律用浏览器 canvas 转成 JPG 或 PNG，绝不把 WebP 存给用户
   */
  async function buildImageFile(item, fmtKey) {
    // 这里的 fmtKey 只接受 jpg / png；调用方传 'video' 时普通图片按 JPG 兜底
    const fmt = IMG_FORMATS[stillImageFormat(fmtKey)] || IMG_FORMATS.jpg;
    const url = '/api/download?' + buildQuery({ url: item.url, name: 'source.bin', kind: 'image', ref: item.ref });
    const { blob: original } = await fetchBinary(url);
    const type = (original.type || '').split(';')[0].trim().toLowerCase();
    const base = stripExt(item.name);
    if (type === fmt.mime || (fmt.key === 'jpg' && type === 'image/jpg')) {
      return { blob: original, name: base + fmt.ext, converted: false, sourceType: type };
    }
    const decoded = await decodeImageBlob(original);
    const converted = await encodeImageBlob(decoded, fmt);
    return { blob: converted, name: base + fmt.ext, converted: true, sourceType: type };
  }

  async function downloadImageWithToast(item, btn, opts = {}) {
    if (!item || !item.url) {
      toast('没有可下载的地址', 'err');
      return;
    }
    const fmtKey = getImgFormat();
    // 选了「视频」且这张是实况图：直接保存实况视频 MP4（「封面原图」按钮传 imageOnly 时不走这里）
    if (!opts.imageOnly && fmtKey === 'video' && item.live && item.live.url) {
      downloadWithToast({ url: item.live.url, kind: 'video', name: `${stripExt(item.name)}.mp4`, ref: item.ref }, btn);
      return;
    }
    const stillKey = stillImageFormat(fmtKey);
    const fmt = IMG_FORMATS[stillKey];
    if (btn) btn.disabled = true;
    const pending = toast(`正在准备 ${stripExt(shortName(item.name))}${fmt.ext}…`, 'loading', 0);
    try {
      const { blob, name, converted, sourceType } = await buildImageFile(item, stillKey);
      saveBlob(blob, name);
      const note = converted ? `，已从 ${mimeLabel(sourceType)} 转为 ${fmt.label}` : '';
      updateToast(pending, `已保存：${name}（${formatBytes(blob.size)}${note}）`, 'ok', 4000);
    } catch (err) {
      updateToast(pending, `下载失败：${err.message || '未知错误'}`, 'err', 4800);
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /** 浏览器端生成 ZIP（仅存储、不压缩，UTF-8 文件名），用于打包转换后的图片 */
  function buildZipBlob(entries) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const now = new Date();
    const time = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() / 2) & 0x1f);
    const day = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

    for (const entry of entries) {
      const nameBuf = enc.encode(entry.name);
      const data = entry.data;
      const crc = crc32(data);

      const local = new Uint8Array(30);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, time, true);
      lv.setUint16(12, day, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBuf.length, true);
      lv.setUint16(28, 0, true);
      parts.push(local, nameBuf, data);

      const cen = new Uint8Array(46);
      const cv = new DataView(cen.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, time, true);
      cv.setUint16(14, day, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBuf.length, true);
      cv.setUint32(42, offset, true);
      central.push(cen, nameBuf);

      offset += local.length + nameBuf.length + data.length;
    }

    const centralSize = central.reduce((n, p) => n + p.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  /** 打包下载全部内容：图片按所选格式转换；选了「视频」时实况图抓 MP4、普通图按 JPG → 浏览器端打 ZIP */
  async function downloadImagesZip(data, btn) {
    if (state.zipBusy) return;
    const fmtKey = getImgFormat();
    const isVideoMode = fmtKey === 'video';
    const stillKey = stillImageFormat(fmtKey);
    const fmt = IMG_FORMATS[stillKey];
    const items = imageItems(data);
    if (!items.length) {
      toast('没有可打包的图片', 'info');
      return;
    }
    const liveTotal = items.filter((it) => it.live && it.live.url).length;
    const modeText = isVideoMode ? '实况 MP4 / 普通图 JPG' : fmt.label;
    state.zipBusy = true;
    const orig = btn ? btn.innerHTML : '';
    const setBtnText = (text) => {
      if (!btn || !btn.isConnected) return;
      const label = btn.querySelector('span:last-child');
      if (label) label.textContent = text;
    };
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner"></span><span>打包中 · 0 / ${items.length}</span>`;
    }
    const pending = toast(`正在打包 0 / ${items.length}（${modeText}）…`, 'loading', 0);
    try {
      const enc = new TextEncoder();
      const entries = [];
      const failures = [];
      let okLive = 0;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const takeVideo = isVideoMode && item.live && item.live.url;
        try {
          if (takeVideo) {
            // 实况图 → 直接取 MP4 原视频（不经过图片格式转换）
            const url = '/api/download?' + buildQuery({ url: item.live.url, name: 'live.mp4', kind: 'video', ref: item.ref });
            const { blob } = await fetchBinary(url);
            entries.push({ name: `${stripExt(item.name)}.mp4`, data: new Uint8Array(await blob.arrayBuffer()) });
            okLive += 1;
          } else {
            const { blob, name } = await buildImageFile(item, stillKey);
            entries.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
          }
        } catch (err) {
          failures.push(`${String(i + 1).padStart(2, '0')}  ${stripExt(item.name)}${takeVideo ? '.mp4' : fmt.ext}  原因：${err.message || '转换失败'}`);
        }
        const step = `正在打包 ${i + 1} / ${items.length}（${modeText}）…`;
        updateToast(pending, step, 'loading', 0);
        setBtnText(`打包中 · ${i + 1} / ${items.length}`);
        // 让出主线程，进度文案和按钮状态才能刷新
        await delay(0);
      }
      if (!entries.length) throw new Error(failures[0] || '全部内容打包失败');
      if (failures.length) {
        const note = `以下 ${failures.length} 项没有打包成功（共 ${items.length} 项）：\r\n\r\n${failures.join('\r\n')}\r\n\r\n重新解析作品后再试。\r\n`;
        entries.push({ name: '_未下载成功清单.txt', data: enc.encode('\ufeff' + note) });
      }
      const zipBlob = buildZipBlob(entries);
      const okCount = items.length - failures.length;
      const zipName = isVideoMode
        ? `${fileBase(data)}_${liveTotal ? '实况MP4' : '图片' + '_' + fmt.label}.zip`
        : `${fileBase(data)}_图片_${fmt.label}.zip`;
      saveBlob(zipBlob, zipName);
      const summary = isVideoMode
        ? `${okCount} 项（实况 MP4 ${okLive} 段 + 普通图 JPG ${okCount - okLive} 张）`
        : `${okCount} 张 ${fmt.label}`;
      updateToast(pending, `打包完成：${zipName}（${summary}，${formatBytes(zipBlob.size)}）`, 'ok', 4400);
    } catch (err) {
      updateToast(pending, `打包失败：${err.message || '未知错误'}`, 'err', 5200);
    } finally {
      state.zipBusy = false;
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    }
  }

  async function downloadWithToast(item, btn) {
    if (!item || !item.url) {
      toast('没有可下载的地址', 'err');
      return;
    }
    if (btn) btn.disabled = true;
    const pending = toast(`正在下载 ${shortName(item.name)}…`, 'loading', 0);
    try {
      const url = '/api/download?' + buildQuery({ url: item.url, name: item.name, kind: item.kind, ref: item.ref });
      const { blob, filename } = await fetchBinary(url);
      const finalName = filename || item.name;
      saveBlob(blob, finalName);
      updateToast(pending, `已保存：${finalName}`, 'ok');
    } catch (err) {
      updateToast(pending, `下载失败：${err.message || '未知错误'}`, 'err', 4600);
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  async function runZip(items, zipName, btn) {
    if (state.zipBusy) return;
    if (!items || !items.length) {
      toast('没有可打包的文件', 'info');
      return;
    }
    state.zipBusy = true;
    const orig = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner"></span><span>打包中 · ${items.length} 个文件</span>`;
    }
    const pending = toast(`正在打包 ${items.length} 个文件，请稍候…`, 'loading', 0);
    try {
      let res;
      try {
        res = await fetch('/api/zip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: zipName, items }),
        });
      } catch {
        throw new Error('连接本地服务失败');
      }
      if (!res.ok) throw new Error(await errorMessageOf(res));
      const blob = await res.blob();
      const filename = filenameFromCD(res.headers.get('content-disposition')) || `${zipName}.zip`;
      saveBlob(blob, filename);
      const sizeText = blob.size >= 1048576 ? (blob.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(blob.size / 1024)) + ' KB';
      updateToast(pending, `打包完成：${filename}（${sizeText}）`, 'ok', 4200);
    } catch (err) {
      updateToast(pending, `打包失败：${err.message || '未知错误'}`, 'err', 5000);
    } finally {
      state.zipBusy = false;
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    }
  }

  async function copyText(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
      return ok;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 灯箱预览                                                            */
  /* ------------------------------------------------------------------ */

  function syncLightbox() {
    const data = state.result;
    if (!data) return;
    const list = data.images;
    const i = state.lb.index;
    const im = list[i];
    if (!im) return;
    el.lbImg.src = assetSrc(im.url, data.pageUrl);
    el.lbImg.alt = `第 ${i + 1} 张图片`;
    const size = im.width && im.height ? ` · ${im.width}×${im.height}` : '';
    el.lbCap.textContent = `${data.author.nickname} · 第 ${i + 1} 张${im.live ? '（实况图）' : ''}${size}`;
    el.lbCount.textContent = `${i + 1} / ${list.length}`;
    el.lbPrev.disabled = list.length < 2;
    el.lbNext.disabled = list.length < 2;
    // 实况图：灯箱里同时给出「下载实况视频（MP4）」按钮；下载格式选「视频」时主按钮也存 MP4（此时不重复显示第二个视频按钮）
    const fmtKey = getImgFormat();
    const isLive = !!(im.live && im.live.url);
    if (el.lbVideo) el.lbVideo.hidden = !isLive || fmtKey === 'video';
    el.lbDownload.innerHTML = isLive && fmtKey === 'video'
      ? '<svg class="ico"><use href="#i-play"/></svg>下载实况视频（MP4）'
      : `<svg class="ico"><use href="#i-download"/></svg>下载这张原图（${IMG_FORMATS[stillImageFormat(fmtKey)].label}）`;
    // 预加载相邻两张
    [i + 1, i - 1].forEach((k) => {
      if (list[k]) {
        const pre = new Image();
        pre.src = assetSrc(list[k].url, data.pageUrl);
      }
    });
  }

  function openLightbox(index) {
    const data = state.result;
    if (!data || !Array.isArray(data.images) || !data.images.length) return;
    const n = data.images.length;
    state.lb.open = true;
    state.lb.index = ((Number(index) || 0) % n + n) % n;
    el.lightbox.hidden = false;
    document.body.classList.add('no-scroll', 'lb-open');
    syncLightbox();
    el.lbNext.focus({ preventScroll: true });
  }

  function closeLightbox() {
    if (!state.lb.open) return;
    state.lb.open = false;
    el.lightbox.hidden = true;
    document.body.classList.remove('no-scroll', 'lb-open');
    el.lbImg.removeAttribute('src');
  }

  function stepLightbox(delta) {
    const data = state.result;
    if (!data || !data.images || !data.images.length) return;
    const n = data.images.length;
    if (n < 2) return;
    state.lb.index = (state.lb.index + delta + n) % n;
    syncLightbox();
  }

  el.lbPrev.addEventListener('click', () => stepLightbox(-1));
  el.lbNext.addEventListener('click', () => stepLightbox(1));
  el.lbDownload.addEventListener('click', () => {
    const data = state.result;
    if (!data) return;
    const item = imageItems(data)[state.lb.index];
    downloadImageWithToast(item, el.lbDownload);
  });
  if (el.lbVideo) {
    el.lbVideo.addEventListener('click', () => {
      const data = state.result;
      if (!data) return;
      const item = imageItems(data)[state.lb.index];
      if (item && item.live && item.live.url) {
        downloadWithToast({ url: item.live.url, kind: 'video', name: `${stripExt(item.name)}.mp4`, ref: item.ref }, el.lbVideo);
      }
    });
  }
  el.lightbox.addEventListener('click', (e) => {
    if (e.target.closest('[data-lb-close]')) closeLightbox();
  });
  el.lbImg.addEventListener('error', () => {
    if (state.lb.open) toast('这张图加载失败，可以试试下一张', 'err', 2600);
  });

  document.addEventListener('keydown', (e) => {
    if (!state.lb.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeLightbox();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepLightbox(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepLightbox(1);
    }
  });

  /* ------------------------------------------------------------------ */
  /* 加载 / 错误 / 结果 渲染                                              */
  /* ------------------------------------------------------------------ */

  function platformHintFor(input) {
    if (/xiaohongshu|xhslink/i.test(input || '')) return '小红书 · 正在读取笔记页面';
    if (/douyin/i.test(input || '')) return '抖音 · 正在读取作品页面';
    return '自动识别链接所属平台';
  }

  function loadingLabel(query) {
    if (query.demo === 'douyin') return '抖音示例 · 模拟读取作品页面';
    if (query.demo === 'xhs') return '小红书示例 · 模拟读取笔记页面';
    if (query.demo) return '异常场景演示 · 模拟平台返回';
    return platformHintFor(query.input);
  }

  function renderLoading(query) {
    el.stage.innerHTML = `
      <div class="panel loading" role="status" aria-label="正在解析">
        <div class="loading-head">
          <span class="loading-ring" aria-hidden="true"></span>
          <div>
            <div class="loading-title">正在解析作品…</div>
            <div class="loading-sub">${esc(loadingLabel(query))}</div>
          </div>
        </div>
        <ol class="steps">
          ${STEPS.map((s, i) => `
            <li class="step" data-step="${i}" data-state="${i === 0 ? 'active' : 'pending'}">
              <span class="step-dot"><svg class="ico"><use href="#i-check"/></svg></span><span>${esc(s)}</span>
            </li>`).join('')}
        </ol>
        <div class="sk-head">
          <div class="sk sk-avatar"></div>
          <div class="sk-lines"><div class="sk sk-line w40"></div><div class="sk sk-line w65"></div></div>
        </div>
        <div class="sk-grid">${'<div class="sk sk-tile"></div>'.repeat(4)}</div>
        <div class="loading-note"><svg class="ico"><use href="#i-info"/></svg>正在访问平台公开页面；超过 15 秒没有响应会自动提示超时。</div>
      </div>`;
  }

  function markStep(n) {
    $$('.step', el.stage).forEach((node) => {
      const i = Number(node.dataset.step);
      node.dataset.state = i < n ? 'done' : i === n ? 'active' : 'pending';
    });
  }

  function stopStepTimers() {
    state.stepTimers.forEach(clearTimeout);
    state.stepTimers = [];
  }

  function startStepTimers() {
    stopStepTimers();
    state.stepTimers.push(setTimeout(() => markStep(1), 380));
    state.stepTimers.push(setTimeout(() => markStep(2), 1050));
  }

  const ERROR_KIND = {
    EMPTY_INPUT: 'warn', INVALID_LINK: 'warn', UNSUPPORTED_PLATFORM: 'warn', NO_MEDIA: 'warn',
    UNAVAILABLE: 'warn', BLOCKED: 'warn', TIMEOUT: 'warn', NETWORK: 'warn', BAD_DOWNLOAD: 'warn',
  };

  function renderError() {
    const e = state.error || {};
    const kind = ERROR_KIND[e.code] || 'error';
    const query = state.query || {};
    const canRetry = !!(query.demo || query.input);
    const isXhs = e.platform === 'xhs' || /xiaohongshu|xhslink/i.test(`${query.input || ''} ${query.demo || ''}`);
    const isDouyin = !isXhs && (e.platform === 'douyin' || /douyin|iesdouyin/i.test(`${query.input || ''} ${query.demo || ''}`));
    // 小红书出错一般都给 Cookie 入口；抖音在需要验证、不可访问或解析主页时给
    const showDouyinCookie = isDouyin && (e.code === 'BLOCKED' || e.code === 'UNAVAILABLE' || /\/user\//i.test(query.input || ''));
    const cookieMode = isXhs ? 'xhs' : showDouyinCookie ? 'douyin' : '';
    const cookieReady = !!(cookieMode && state.cookies[cookieMode] && state.cookies[cookieMode].configured);
    const cookieName = cookieMode === 'douyin' ? '抖音' : '小红书';
    const cookieBtnHtml = cookieMode
      ? `<button type="button" class="btn ${e.code === 'BLOCKED' ? 'primary' : 'soft'}" data-global="open-cookie" data-mode="${cookieMode}"><svg class="ico"><use href="#i-lock"/></svg><span>${cookieReady ? '更换' : '配置'}${cookieName} Cookie</span></button>`
      : '';
    const retryClass = cookieMode && e.code === 'BLOCKED' ? 'ghost' : 'primary';
    el.stage.innerHTML = `
      <section class="panel error-panel" data-kind="${kind}" role="alert">
        <div class="err-icon"><svg class="ico"><use href="#i-alert"/></svg></div>
        <div class="err-body">
          <span class="err-code">${esc(e.code || 'ERROR')}</span>
          <h2>${esc(e.title || '解析失败')}</h2>
          <p class="err-msg">${esc(e.message || '没有拿到作品数据。')}</p>
          ${e.hint ? `<p class="err-hint"><svg class="ico"><use href="#i-info"/></svg><span>${esc(e.hint)}</span></p>` : ''}
          ${e.detail ? `<details class="err-detail"><summary>技术细节（排查问题时看这里）</summary><code>${esc(e.detail)}</code></details>` : ''}
          <div class="err-actions">
            ${cookieBtnHtml}
            ${canRetry ? `<button type="button" class="btn ${retryClass}" data-global="retry"><svg class="ico"><use href="#i-refresh"/></svg>重试</button>` : ''}
            <button type="button" class="btn ghost" data-global="clear-input">${query.input ? '换一个链接' : '清空输入'}</button>
            ${query.demo ? `<button type="button" class="btn ghost" data-demo="douyin">看一个正常示例</button>` : ''}
          </div>
        </div>
      </section>`;
  }

  function tileHtml(im, i, data) {
    const ratio = im.width && im.height ? `${im.width} / ${im.height}` : '3 / 4';
    const idx = String(i + 1).padStart(2, '0');
    return `
      <figure class="tile" data-type="image" data-index="${i}" style="aspect-ratio:${ratio};animation-delay:${Math.min(i * 40, 280)}ms" tabindex="0" role="button" aria-label="预览第 ${i + 1} 张图片">
        <img src="${esc(assetSrc(im.url, data.pageUrl))}" alt="第 ${i + 1} 张图片" loading="lazy" draggable="false" data-fallback="tile">
        <span class="tile-idx">${idx}</span>
        ${im.live ? '<span class="tile-badge live"><svg class="ico"><use href="#i-live"/></svg>实况</span>' : ''}
        <div class="tile-shade"></div>
        <figcaption class="tile-actions">
          <button type="button" class="icon-btn" data-act="preview" data-index="${i}" title="预览" aria-label="预览第 ${i + 1} 张"><svg class="ico"><use href="#i-eye"/></svg></button>
          ${im.live ? `<button type="button" class="icon-btn video-btn" data-act="video" data-index="${i}" title="下载实况视频 (MP4)" aria-label="下载第 ${i + 1} 张的实况视频"><svg class="ico"><use href="#i-play"/></svg></button>` : ''}
          <button type="button" class="icon-btn" data-act="download" data-index="${i}" title="${im.live ? '下载这张图（按所选下载格式）' : '下载原图'}" aria-label="下载第 ${i + 1} 张原图"><svg class="ico"><use href="#i-download"/></svg></button>
        </figcaption>
        <div class="tile-broken"><svg class="ico"><use href="#i-alert"/></svg><span>原图加载失败，点一下重试</span></div>
      </figure>`;
  }

  function liveCardHtml(im, i, data) {
    const dur = im.live.duration ? `<span class="live-dur">${(im.live.duration / 1000).toFixed(1)}s</span>` : '';
    return `
      <div class="live-card">
        <div class="live-poster" data-type="image" data-index="${i}" role="button" tabindex="0" aria-label="预览第 ${i + 1} 张实况图">
          <img src="${esc(assetSrc(im.url, data.pageUrl))}" alt="实况图封面 ${i + 1}" loading="lazy" draggable="false" data-fallback="tile">
          <span class="tile-badge live"><svg class="ico"><use href="#i-live"/></svg>实况</span>
          ${dur}
        </div>
        <div class="live-actions">
          <button type="button" class="btn primary sm" data-act="live-video" data-index="${i}"><svg class="ico"><use href="#i-download"/></svg>下载视频</button>
          <button type="button" class="btn ghost sm" data-act="live-cover" data-index="${i}" title="下载这张实况图的封面原图">封面原图</button>
        </div>
      </div>`;
  }

  /** 下载格式切换控件（结果卡片与主页作品共用）：JPG / PNG 存图片，视频存实况图 MP4 */
  function fmtSwitchHtml() {
    const fmtKey = getImgFormat();
    return `<div class="fmt-switch" role="radiogroup" aria-label="下载格式" title="JPG / PNG：保存图片（WebP 自动转换）；视频：实况图保存为 MP4，普通图片仍按 JPG">
        <span class="fmt-label">下载格式</span>
        <button type="button" role="radio" class="fmt-opt ${fmtKey === 'jpg' ? 'on' : ''}" aria-checked="${fmtKey === 'jpg'}" data-fmt="jpg" title="JPG：体积小、兼容性最好">JPG</button>
        <button type="button" role="radio" class="fmt-opt ${fmtKey === 'png' ? 'on' : ''}" aria-checked="${fmtKey === 'png'}" data-fmt="png" title="PNG：无损画质，透明区域保留，体积更大">PNG</button>
        <button type="button" role="radio" class="fmt-opt ${fmtKey === 'video' ? 'on' : ''}" aria-checked="${fmtKey === 'video'}" data-fmt="video" title="视频：实况图保存为 MP4 视频；普通图片仍按 JPG">视频</button>
      </div>`;
  }

  function renderResult() {
    const data = state.result;
    if (!data) return;
    const imgs = data.images || [];
    const lives = imgs.map((im, i) => ({ im, i })).filter((x) => x.im.live);
    const isVideo = data.type === 'video' && data.video;
    const nickname = (data.author && data.author.nickname) || (data.platform === 'xhs' ? '小红书用户' : '抖音用户');
    const initial = esc(nickname.trim().slice(0, 1) || '图');
    const avatarHtml = data.author && data.author.avatar
      ? `<img class="avatar" src="${esc(assetSrc(data.author.avatar, data.pageUrl))}" alt="${esc(nickname)} 的头像" data-fallback="avatar" data-initial="${initial}">`
      : `<span class="avatar-fallback">${initial}</span>`;
    const platformBadge = data.platform === 'xhs'
      ? '<span class="badge xhs">小红书</span>'
      : '<span class="badge douyin">抖音</span>';

    const metaBits = [];
    if (data.author && data.author.handle) metaBits.push(`${data.platform === 'xhs' ? '小红书号' : '抖音号'} ${esc(data.author.handle)}`);
    if (data.publishedAt) metaBits.push(`发布于 ${esc(fmtDate(data.publishedAt))}`);
    if (data.ipLocation) metaBits.push(`IP 属地 ${esc(data.ipLocation)}`);
    if (data.demo) metaBits.push('内置示例数据');
    const metaHtml = metaBits.map((b, i) => `${i ? '<span class="sep">·</span>' : ''}<span>${b}</span>`).join('');

    const statDefs = [['点赞', data.stats && data.stats.likes], ['评论', data.stats && data.stats.comments], ['收藏', data.stats && data.stats.collects], ['分享', data.stats && data.stats.shares], ['播放', data.stats && data.stats.plays]];
    const statsHtml = statDefs
      .filter(([, v]) => typeof v === 'number' && isFinite(v))
      .map(([label, v]) => `<span class="stat"><b>${esc(fmtCount(v))}</b>${label}</span>`)
      .join('');
    const signatureHtml = data.author && data.author.signature
      ? `<div class="meta-line" style="margin-top:8px"><span>${esc(data.author.signature)}</span></div>`
      : '';

    const descText = data.desc || data.title || '';
    const tagsHtml = (data.tags || []).filter(Boolean).map((t) => `<span class="tag">#${esc(t)}</span>`).join('');

    let actionsHtml = `<button type="button" class="btn ghost" data-global="copy"><svg class="ico"><use href="#i-copy"/></svg>复制文案</button>`;
    let mediaHtml = '';

    if (isVideo) {
      const v = data.video;
      const ratio = v.width && v.height ? `${v.width} / ${v.height}` : '3 / 4';
      actionsHtml += `<button type="button" class="btn primary" data-global="dl-video"><svg class="ico"><use href="#i-download"/></svg>下载视频</button>`;
      mediaHtml = `
        <section class="media">
          <div class="media-head"><h3>视频 <span class="count">1 个</span></h3><span class="media-sub">原作品是视频，不是图文</span></div>
          <div class="video-card">
            <figure class="tile video-cover" style="aspect-ratio:${ratio};${v.cover ? '' : 'background:linear-gradient(135deg,#2a2433,#4a3f5c)'}">
              ${v.cover ? `<img src="${esc(assetSrc(v.cover, data.pageUrl))}" alt="视频封面" loading="lazy" draggable="false" data-fallback="tile">` : ''}
              <span class="play-badge"><svg class="ico"><use href="#i-play"/></svg></span>
              <span class="tile-badge video">视频</span>
              <div class="tile-broken"><svg class="ico"><use href="#i-alert"/></svg><span>封面加载失败</span></div>
            </figure>
            <div class="video-side">
              <h4>视频作品${v.duration ? ` · 时长 ${esc(fmtVideoDuration(v.duration))}` : ''}</h4>
              <p>${v.width && v.height ? `${v.width}×${v.height} · ` : ''}下载保存为 MP4，解析用的是无水印播放地址。</p>
              <button type="button" class="btn primary" data-global="dl-video"><svg class="ico"><use href="#i-download"/></svg>下载视频 (MP4)</button>
            </div>
          </div>
        </section>`;
    } else {
      const fmtKey = getImgFormat();
      actionsHtml = fmtSwitchHtml() + actionsHtml;
      actionsHtml += `<button type="button" class="btn primary" data-global="zip-images" data-count="${imgs.length}" data-live="${lives.length}"><svg class="ico"><use href="#i-zip"/></svg><span data-zip-label>${esc(zipButtonLabel(fmtKey, imgs.length, lives.length))}</span></button>`;
      if (lives.length) {
        actionsHtml += `<button type="button" class="btn soft" data-global="zip-live"><svg class="ico"><use href="#i-download"/></svg>实况视频 (${lives.length})</button>`;
      }
      mediaHtml = `
        <section class="media">
          <div class="media-head">
            <h3>图片 <span class="count">${imgs.length} 张${lives.length ? ` · 含 ${lives.length} 张实况` : ''}</span></h3>
            <span class="media-sub">点图片放大预览 · 悬停可单张下载</span>
          </div>
          <div class="grid">${imgs.map((im, i) => tileHtml(im, i, data)).join('')}</div>
        </section>
        ${lives.length ? `
        <section class="lives">
          <div class="media-head">
            <h3>实况图 <span class="count">${lives.length} 段 · 可选转成 MP4 视频</span></h3>
            <button type="button" class="btn soft sm" data-global="zip-live"><svg class="ico"><use href="#i-zip"/></svg>打包下载实况视频</button>
          </div>
          <div class="live-list">${lives.map(({ im, i }) => liveCardHtml(im, i, data)).join('')}</div>
        </section>` : ''}`;
    }

    const footBits = [`解析于 ${esc(fmtClock(data.fetchedAt))}`];
    if (data.demo) footBits.push('当前为内置示例数据，粘贴真实链接即可解析实际作品');
    else footBits.push('图片版权归原作者所有，仅供个人备份使用');

    const backBar = state.homeDetail
      ? `<div class="back-bar"><button type="button" class="btn ghost sm" data-global="back-home"><svg class="ico"><use href="#i-left"/></svg>返回主页作品</button><span>正在查看「${esc(state.homeDetail.profile.nickname)}」主页里的作品</span></div>`
      : '';

    el.stage.innerHTML = `
      <article class="panel result">
        ${backBar}
        <header class="res-head">
          <div class="author">
            <div class="avatar-wrap">${avatarHtml}</div>
            <div class="author-meta">
              <div class="author-line"><h2 class="nick" title="${esc(nickname)}">${esc(nickname)}</h2>${platformBadge}</div>
              <div class="meta-line">${metaHtml}</div>
              ${signatureHtml}
            </div>
          </div>
          <div class="res-actions">${actionsHtml}</div>
        </header>
        ${statsHtml ? `<div class="stats">${statsHtml}</div>` : ''}
        <div class="text-block">
          <h3 class="work-title">${esc(data.title || '未命名作品')}</h3>
          ${descText ? `<p class="desc" id="descText">${esc(descText)}</p>` : ''}
          <button type="button" class="link-btn" data-global="toggle-desc" hidden>展开全部文案</button>
          ${tagsHtml ? `<div class="tags">${tagsHtml}</div>` : ''}
        </div>
        ${mediaHtml}
        <footer class="res-foot">${footBits.map((b) => `<span>${esc(b)}</span>`).join('')}</footer>
      </article>`;

    // 文案不超过 3 行时不显示“展开”
    const descEl = $('#descText', el.stage);
    const toggle = $('[data-global="toggle-desc"]', el.stage);
    if (descEl && toggle) {
      requestAnimationFrame(() => {
        toggle.hidden = descEl.scrollHeight <= descEl.clientHeight + 4;
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 抖音主页作品                                                         */
  /* ------------------------------------------------------------------ */

  function workCoverUrl(w) {
    if (!w) return '';
    if (w.cover) return w.cover;
    if (w.type === 'video') return (w.video && w.video.cover) || '';
    return (w.images && w.images[0] && w.images[0].url) || '';
  }

  function workBadge(w) {
    const ready = w.detailReady !== false;
    if (w.type === 'video') return '视频';
    if (!ready) return w.platform === 'xhs' ? '笔记' : '图文';
    const n = (w.images || []).length;
    return w.liveCount ? `图文 · ${n} 张 · 实况 ${w.liveCount}` : `图文 · ${n} 张`;
  }

  function workCardHtml(w, i, home) {
    const ref = home.pageUrl;
    const cover = workCoverUrl(w);
    const ready = w.detailReady !== false;
    const isVideo = w.type === 'video';
    const isDemoAsset = cover.startsWith('/demo-assets/');
    const dur =
      isVideo && ready && w.video && w.video.duration
        ? `<span class="live-dur">${esc(fmtVideoDuration(w.video.duration))}</span>`
        : '';
    const likes =
      w.stats && typeof w.stats.likes === 'number'
        ? `<span class="work-likes"><svg class="ico"><use href="#i-like"/></svg>${esc(fmtCount(w.stats.likes))}</span>`
        : '';
    const topTag = w.isTop ? '<span class="work-top">置顶</span>' : '';
    const fallbackBg = isVideo ? 'background:linear-gradient(135deg,#2a2433,#4a3f5c)' : 'background:linear-gradient(135deg,#ffd3c4,#ffc5d3)';
    let actions;
    if (!ready) {
      actions = `<button type="button" class="btn primary sm block" data-act="work-open" data-index="${i}"><svg class="ico"><use href="#i-download"/></svg>${isVideo ? '解析并下载视频' : '解析原图'}</button>`;
    } else if (isVideo) {
      actions = `<button type="button" class="btn primary sm block" data-act="work-video" data-index="${i}"><svg class="ico"><use href="#i-download"/></svg>下载视频</button>`;
    } else {
      actions =
        `<button type="button" class="btn soft sm grow" data-act="work-open" data-index="${i}"><svg class="ico"><use href="#i-eye"/></svg>查看原图 · ${(w.images || []).length}</button>` +
        `<button type="button" class="btn ghost sm icon-only" data-act="work-zip" data-index="${i}" title="直接打包下载这组图片（按所选下载格式；视频模式实况存 MP4）" aria-label="打包下载第 ${i + 1} 个作品的原图"><svg class="ico"><use href="#i-zip"/></svg></button>`;
    }

    return `
      <figure class="work-card">
        <div class="work-cover${cover ? '' : ' work-cover-fallback'}" data-act="work-open" data-index="${i}" style="aspect-ratio:3/4;${cover ? '' : fallbackBg}" role="button" tabindex="0" aria-label="打开第 ${i + 1} 个作品：${esc(w.title || '')}">
          ${cover ? `<img src="${esc(isDemoAsset ? cover : assetSrc(cover, ref))}" alt="" loading="lazy" draggable="false" data-fallback="tile">` : `<span class="work-cover-glyph"><svg class="ico"><use href="#${isVideo ? 'i-play' : 'i-image'}"/></svg></span>`}
          <span class="work-badge ${isVideo ? 'video' : 'images'}">${esc(workBadge(w))}</span>
          ${topTag}${dur}${likes}
        </div>
        <figcaption class="work-info">
          <p class="work-desc" title="${esc(w.title || '')}">${esc(w.title || '未命名作品')}</p>
          <div class="work-actions">${actions}</div>
        </figcaption>
      </figure>`;
  }

  function renderHomepage() {
    const home = state.home;
    if (!home) return;
    const p = home.profile || {};
    const works = home.works || [];
    const isXhs = home.platform === 'xhs';
    const plat = isXhs ? '小红书' : '抖音';
    const noun = isXhs ? '笔记' : '作品';
    const initial = esc((p.nickname || plat[0]).trim().slice(0, 1) || plat[0]);
    const avatarHtml = p.avatar
      ? `<img class="avatar avatar-lg" src="${esc(assetSrc(p.avatar, home.pageUrl))}" alt="" data-fallback="avatar" data-initial="${initial}">`
      : `<span class="avatar-fallback avatar-lg">${initial}</span>`;
    const verifyHtml = p.verify ? `<span class="verify-tag" title="${esc(p.verify)}">${esc(p.verify)}</span>` : '';

    const stat = (label, val) =>
      typeof val === 'number' && isFinite(val) ? `<span class="stat"><b>${esc(fmtCount(val))}</b>${label}</span>` : '';
    const metaBits = [];
    if (p.handle) metaBits.push(`${isXhs ? '小红书号' : '抖音号'} ${esc(p.handle)}`);
    if (p.ipLocation) metaBits.push(`IP 属地 ${esc(p.ipLocation)}`);
    if (home.demo) metaBits.push('内置示例数据');
    const metaHtml = metaBits.map((b, i) => `${i ? '<span class="sep">·</span>' : ''}<span>${b}</span>`).join('');

    const videoItems = works
      .filter((w) => w.type === 'video' && w.video && w.video.url)
      .map((w, i) => ({ url: w.video.url, kind: 'video', name: `${fileBase(w)}_${seqNo(i + 1)}.mp4`, ref: w.pageUrl }));

    const noteText = home.domFallback
      ? `这个${plat}主页没有直接返回${noun}详情接口，列表是从页面卡片里读的（封面 / 标题 / 点赞${isXhs ? '' : ' / 置顶'}）。点开${isXhs ? '笔记' : '图文作品'}时会再解析它的${isXhs ? '图片 / 视频' : '原图列表'}；视频${noun}会解析后再下载。`
      : isXhs
        ? '点笔记卡片的「解析原图 / 解析并下载视频」会打开该笔记详情（带你的小红书登录态解析）：图片按所选下载格式保存或打包，视频可直接下载 MP4；实况图在详情里选「视频」可存成 MP4。'
        : '视频卡片可直接下载 MP4；图文卡片点「查看原图」进入详情，按所选下载格式保存或打包：JPG / PNG 存图片，「视频」把实况图存成 MP4（普通图片仍按 JPG）；实况图在格子上点 ▶ 也能单独下视频，右侧 ZIP 按钮可直接打包这组图。';

    const moreHint = isXhs
      ? '会带上你的小红书 Cookie 打开主页并自动下滑读取下一页（约 5～10 秒）'
      : home.cursor
        ? '会带上你的抖音 Cookie 打开主页、滚到底触发下一页（约 10 秒）'
        : '抖音加载更多需要登录态：请先在右上角配置「抖音 Cookie」，再点这里读取下一页';

    el.stage.innerHTML = `
      <article class="panel result home">
        <header class="home-head">
          <div class="avatar-wrap">${avatarHtml}</div>
          <div class="home-meta">
            <div class="author-line"><h2 class="nick" title="${esc(p.nickname || '')}">${esc(p.nickname || `${plat}用户`)}</h2>${isXhs ? '<span class="badge xhs">小红书主页</span>' : '<span class="badge douyin">抖音主页</span>'}${verifyHtml}</div>
            <div class="meta-line">${metaHtml}</div>
            ${p.signature ? `<p class="home-sign">${esc(p.signature)}</p>` : ''}
          </div>
        </header>
        <div class="stats home-stats">
          ${stat(isXhs ? '笔记' : '作品', p.awemeCount)}${stat('粉丝', p.followerCount)}${stat(isXhs ? '获赞与收藏' : '获赞', p.totalFavorited)}${stat('关注', p.followingCount)}
          <span class="stat stat-soft"><b>${works.length}</b>本次读取</span>
        </div>
        <div class="home-bar">
          <div class="media-head" style="margin:0"><h3>主页${noun} <span class="count">${works.length} ${isXhs ? '篇' : '个'} · 按主页顺序</span></h3></div>
          <div class="res-actions">
            ${fmtSwitchHtml()}
            ${videoItems.length ? `<button type="button" class="btn primary" data-global="zip-home-videos"><svg class="ico"><use href="#i-zip"/></svg>打包下载本页视频 (${videoItems.length})</button>` : ''}
          </div>
        </div>
        <p class="home-note"><svg class="ico"><use href="#i-info"/></svg><span>${esc(noteText)}</span></p>
        <div class="work-grid">${works.map((w, i) => workCardHtml(w, i, home)).join('')}</div>
        <div class="home-more">
          ${home.hasMore
            ? `<button type="button" class="btn ghost" data-global="home-more"><svg class="ico"><use href="#i-refresh"/></svg>加载更多${noun}</button><span>${esc(moreHint)}</span>`
            : `<span>已显示 ${works.length} 个${noun}${home.domFallback ? '（页面卡片里能读到的全部）' : ''}</span>`}
        </div>
        <footer class="res-foot">
          <span>解析于 ${esc(fmtClock(home.fetchedAt))}</span>
          ${home.demo ? '<span>当前为内置示例数据，粘贴真实主页链接即可读取实际作品</span>' : '<span>作品版权归原作者所有，仅供个人备份使用</span>'}
        </footer>
      </article>`;
  }

  /** 主页卡片 → 作品详情（已带详情的直接本地打开；精简列表走单作品解析） */
  function openHomeWork(index) {
    const home = state.home;
    if (!home) return;
    const w = home.works[index];
    if (!w) return;
    if (w.detailReady === false) {
      runParse({ input: w.pageUrl });
      return;
    }
    state.homeDetail = home;
    state.home = null;
    state.result = w;
    state.error = null;
    renderResult();
    scrollToStage(true);
  }

  function backToHome() {
    if (!state.homeDetail) return;
    state.home = state.homeDetail;
    state.homeDetail = null;
    state.result = null;
    renderHomepage();
    scrollToStage(true);
  }

  async function loadMoreHome(btn) {
    const home = state.home;
    if (!home || !home.hasMore || state.moreBusy) return;
    const isXhsHome = home.platform === 'xhs';
    const noun = isXhsHome ? '笔记' : '作品';
    // 抖音主页（DOM 兜底 / 未带分页位置）第一次加载更多前先要有登录态：没配置就直接引导去配置
    if (!isXhsHome && !home.cursor && !(state.cookies.douyin && state.cookies.douyin.configured)) {
      state.retryMoreHome = true;
      toast('抖音加载更多需要登录态：请先配置「抖音 Cookie」，保存后会自动继续加载', 'info', 3800);
      openCookieModal('douyin');
      return;
    }
    state.moreBusy = true;
    const orig = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner"></span><span>正在读取更多${noun}…</span>`;
    }
    const pending = toast(`正在读取下一页${noun}（会打开一次无头浏览器，约 10 秒）…`, 'loading', 0);
    try {
      let res;
      try {
        res = await fetch('/api/user-more', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            platform: home.platform || 'douyin',
            secUid: home.secUid || home.userId || '',
            userId: home.userId || home.secUid || '',
            cursor: home.cursor,
          }),
        });
      } catch {
        throw new Error('连接本地服务失败');
      }
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || !json.ok) {
        throw new Error((json && json.error && (json.error.message || json.error.hint)) || `请求失败（HTTP ${res.status}）`);
      }
      const d = json.data || {};
      const have = new Set(home.works.map((w) => w.id));
      const fresh = (d.works || []).filter((w) => !have.has(w.id));
      if (fresh.length) {
        for (const w of fresh) {
          if (!w.author) w.author = { nickname: home.profile.nickname, avatar: home.profile.avatar, handle: home.profile.handle };
          if (w.detailReady !== false) {
            w.cover = w.cover || (w.type === 'video' ? (w.video && w.video.cover) || '' : (w.images[0] && w.images[0].url) || '');
          }
        }
        home.works = home.works.concat(fresh);
        home.cursor = d.cursor || '';
        home.hasMore = !!d.hasMore;
        const y = window.scrollY;
        renderHomepage();
        window.scrollTo(0, y);
        updateToast(pending, `又加载了 ${fresh.length} 篇${noun}（现在共 ${home.works.length} 篇）`, 'ok', 3600);
      } else {
        home.hasMore = false;
        const y = window.scrollY;
        renderHomepage();
        window.scrollTo(0, y);
        const msg = isXhsHome
          ? `这次没有读到更多笔记（可能已经到底，或小红书限制了翻页）；当前共 ${home.works.length} 篇`
          : `这次没有读到更多作品（可能已经到底；如果主页显示还有更多，先在右上角配置「抖音 Cookie」登录后再点）；当前共 ${home.works.length} 个`;
        updateToast(pending, msg, 'info', 5200);
      }
    } catch (err) {
      updateToast(pending, `加载更多失败：${err.message || '未知错误'}`, 'err', 4600);
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = orig;
      }
    } finally {
      state.moreBusy = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 解析流程                                                            */
  /* ------------------------------------------------------------------ */

  function setBusy(busy) {
    if (busy) {
      el.parseBtn.dataset.orig = el.parseBtn.innerHTML;
      el.parseBtn.innerHTML = '<span class="btn-inner"><span class="spinner"></span><span>解析中…</span></span>';
      el.parseBtn.disabled = true;
      $$('.chip', el.samples).forEach((c) => { c.disabled = true; });
    } else {
      if (el.parseBtn.dataset.orig) el.parseBtn.innerHTML = el.parseBtn.dataset.orig;
      el.parseBtn.disabled = false;
      $$('.chip', el.samples).forEach((c) => { c.disabled = false; });
    }
  }

  function scrollToStage(force) {
    const rect = el.stage.getBoundingClientRect();
    const outOfView = rect.top > window.innerHeight - 140 || rect.bottom < 80;
    if (force || outOfView) {
      el.stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  async function runParse(query) {
    if (state.loading) return;
    query = query || {};

    if (!query.demo) {
      const input = String(query.input == null ? '' : query.input).trim();
      if (!input) {
        showInputError('请先粘贴抖音或小红书作品链接');
        return;
      }
      query = { input };
    } else {
      query = { demo: String(query.demo) };
    }

    state.query = query;
    state.loading = true;
    state.error = null;
    setBusy(true);
    renderLoading(query);
    startStepTimers();
    scrollToStage(false);

    const started = performance.now();
    let json = null;
    let netErr = null;
    try {
      const res = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(query.demo ? { demo: query.demo } : { input: query.input }),
      });
      json = await res.json().catch(() => null);
      if (!json) {
        netErr = {
          code: 'UPSTREAM',
          title: '本地服务响应异常',
          message: `解析接口返回了非 JSON 内容（HTTP ${res.status}）`,
          hint: '双击项目文件夹里的「启动图析.bat」重新启动（会自动打开页面），再重试；启动器的黑窗里或手动 node server.js 的终端里会显示具体报错。',
        };
      }
    } catch {
      netErr = {
        code: 'NETWORK',
        title: '无法连接本地解析服务',
        message: '浏览器没有收到本地服务的响应',
        hint: '双击项目文件夹里的「启动图析.bat」启动服务（会自动打开本页面），再点“重试”；也可以在项目目录手动运行 node server.js。',
      };
    }

    const wait = MIN_LOADING - (performance.now() - started);
    if (wait > 0) await delay(wait);
    stopStepTimers();
    state.loading = false;
    setBusy(false);

    if (netErr) {
      state.result = null;
      state.home = null;
      state.homeDetail = null;
      state.error = netErr;
      renderError();
      scrollToStage(true);
      return;
    }

    if (json && json.ok && json.data) {
      state.error = null;
      const isHome = json.data.type === 'homepage';
      if (isHome) {
        state.home = json.data;
        state.result = null;
        state.homeDetail = null;
        if (!query.demo || query.demo === 'home') pushHistory(json.data, query);
        renderHomepage();
      } else {
        state.home = null;
        state.homeDetail = null;
        state.result = json.data;
        if (!query.demo || query.demo === 'douyin' || query.demo === 'xhs') pushHistory(json.data, query);
        renderResult();
      }
      scrollToStage(true);
      if (json.data.demo) toast('这是内置示例数据，粘贴真实链接即可解析实际作品', 'info', 4200);
      return;
    }

    state.result = null;
    state.home = null;
    state.homeDetail = null;
    state.error = (json && json.error) || { code: 'INTERNAL', title: '解析失败', message: '没有拿到作品数据', hint: '稍后重试，或换一个公开的作品链接。' };
    renderError();
    scrollToStage(true);
  }

  function showInputError(msg) {
    el.input.focus();
    const card = el.form;
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
    toast(msg, 'err', 2600);
  }

  function resetInput() {
    el.input.value = '';
    autoGrow();
    el.input.focus();
  }

  /* ------------------------------------------------------------------ */
  /* 输入区事件                                                          */
  /* ------------------------------------------------------------------ */

  function autoGrow() {
    const ta = el.input;
    ta.style.height = 'auto';
    ta.style.height = Math.min(Math.max(ta.scrollHeight, 58), 190) + 'px';
    el.clearBtn.hidden = !ta.value;
  }

  el.input.addEventListener('input', autoGrow);
  el.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!state.loading) el.form.requestSubmit();
    }
  });

  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.loading) return;
    const value = el.input.value.trim();
    if (!value) {
      showInputError('请先粘贴抖音或小红书作品链接');
      return;
    }
    runParse({ input: value });
  });

  el.clearBtn.addEventListener('click', resetInput);

  el.pasteBtn.addEventListener('click', async () => {
    if (state.loading) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        toast('剪贴板里没有文字内容', 'info', 2200);
        el.input.focus();
        return;
      }
      el.input.value = text.trim();
      autoGrow();
      el.input.focus();
      toast('已粘贴剪贴板内容，按 Enter 即可解析', 'ok', 2400);
    } catch {
      el.input.focus();
      toast('浏览器未授权读取剪贴板，请直接按 Ctrl+V 粘贴', 'info', 2800);
    }
  });

  el.samples.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-demo]');
    if (!chip || chip.disabled || state.loading) return;
    runParse({ demo: chip.dataset.demo });
  });

  /* ------------------------------------------------------------------ */
  /* 结果区事件（事件委托）                                               */
  /* ------------------------------------------------------------------ */

  el.stage.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn) {
      const fmtBtn = btn.closest('[data-fmt]');
      if (fmtBtn) {
        setImgFormat(fmtBtn.dataset.fmt);
        return;
      }
      if (btn.dataset.demo) {
        runParse({ demo: btn.dataset.demo });
        return;
      }
      const g = btn.dataset.global;
      if (g === 'retry') {
        if (state.query) runParse(state.query);
        return;
      }
      if (g === 'clear-input') {
        resetInput();
        state.error = null;
        state.result = null;
        state.home = null;
        state.homeDetail = null;
        el.stage.innerHTML = '';
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (g === 'open-cookie') {
        openCookieModal(btn.dataset.mode || 'xhs');
        return;
      }
      if (g === 'back-home') {
        backToHome();
        return;
      }
      if (g === 'toggle-desc') {
        const descEl = $('#descText', el.stage);
        if (!descEl) return;
        const open = descEl.classList.toggle('open');
        btn.textContent = open ? '收起文案' : '展开全部文案';
        return;
      }

      // ---------- 主页作品卡片上的按钮 ----------
      const home = state.home;
      if (home) {
        const act = btn.dataset.act;
        const idx = Number(btn.dataset.index);
        if (act === 'work-open') {
          openHomeWork(idx);
          return;
        }
        if (act === 'work-video') {
          const w = home.works[idx];
          if (w && w.video && w.video.url) {
            const vNo = home.works.slice(0, idx + 1).filter((x) => x.type === 'video' && x.video && x.video.url).length;
            downloadWithToast({ url: w.video.url, kind: 'video', name: `${fileBase(w)}_${seqNo(vNo)}.mp4`, ref: w.pageUrl }, btn);
          } else if (w) {
            runParse({ input: w.pageUrl });
          }
          return;
        }
        if (act === 'work-zip') {
          const w = home.works[idx];
          if (w) downloadImagesZip(w, btn);
          return;
        }
        if (g === 'home-more') {
          loadMoreHome(btn);
          return;
        }
        if (g === 'zip-home-videos') {
          const items = home.works
            .filter((w) => w.type === 'video' && w.video && w.video.url)
            .map((w, i) => ({ url: w.video.url, kind: 'video', name: `${fileBase(w)}_${seqNo(i + 1)}.mp4`, ref: w.pageUrl }));
          const homeBase = fileBase({ title: (home.profile && home.profile.nickname) || '主页' });
          if (items.length) runZip(items, `${homeBase}_主页视频`, btn);
          return;
        }
        return;
      }

      const data = state.result;
      if (!data) return;
      const act = btn.dataset.act;
      if (act === 'preview') {
        openLightbox(Number(btn.dataset.index));
        return;
      }
      if (act === 'video') {
        // 格子上实况图的 ▶ 按钮：不管当前下载格式是什么，都直接保存实况视频 MP4
        const item = imageItems(data)[Number(btn.dataset.index)];
        if (item && item.live && item.live.url) {
          downloadWithToast({ url: item.live.url, kind: 'video', name: `${stripExt(item.name)}.mp4`, ref: item.ref }, btn);
        }
        return;
      }
      if (act === 'download') {
        downloadImageWithToast(imageItems(data)[Number(btn.dataset.index)], btn);
        return;
      }
      if (act === 'live-video') {
        downloadWithToast(liveItemAt(data, Number(btn.dataset.index)), btn);
        return;
      }
      if (act === 'live-cover') {
        // 「封面原图」永远保存封面图片（视频模式下也按 JPG 存图，不会误下成视频）
        downloadImageWithToast(imageItems(data)[Number(btn.dataset.index)], btn, { imageOnly: true });
        return;
      }
      if (g === 'copy') {
        const text = data.desc || data.title || '';
        copyText(text).then((ok) => toast(ok ? '文案已复制到剪贴板' : '复制失败，请手动选中文案复制', ok ? 'ok' : 'err', 2400));
        return;
      }
      if (g === 'zip-images') {
        downloadImagesZip(data, btn);
        return;
      }
      if (g === 'zip-live') {
        runZip(liveItems(data), `${fileBase(data)}_实况视频`, btn);
        return;
      }
      if (g === 'dl-video') {
        if (!data.video) return;
        downloadWithToast({ url: data.video.url, kind: 'video', name: `${fileBase(data)}_001.mp4`, ref: data.pageUrl }, btn);
        return;
      }
      return;
    }

    // 主页作品封面：点开详情
    const homeCover = e.target.closest('.work-cover');
    if (homeCover && state.home) {
      openHomeWork(Number(homeCover.dataset.index));
      return;
    }

    const tile = e.target.closest('.tile[data-type="image"], .live-poster[data-type="image"]');
    if (tile) {
      if (tile.classList.contains('broken')) {
        retryTileImage(tile);
        return;
      }
      openLightbox(Number(tile.dataset.index));
    }
  });

  el.stage.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target;
    if (target.matches && target.matches('.work-cover[data-act="work-open"]')) {
      e.preventDefault();
      openHomeWork(Number(target.dataset.index));
      return;
    }
    if (target.matches && target.matches('.tile[data-type="image"], .live-poster[data-type="image"]')) {
      e.preventDefault();
      if (target.classList.contains('broken')) retryTileImage(target);
      else openLightbox(Number(target.dataset.index));
    }
  });

  function retryTileImage(host) {
    const img = host.querySelector('img');
    if (!img) return;
    img.dataset.fallback = 'tile';
    host.classList.remove('broken');
    const base = img.dataset.src || img.getAttribute('src') || '';
    img.dataset.src = base;
    if (!base) return;
    img.src = base + (base.includes('?') ? '&' : '?') + '_r=' + Date.now();
  }

  /* 图片加载失败降级（error 事件不冒泡，用捕获阶段统一处理） */
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const fb = img.dataset.fallback;
    if (fb === 'avatar') {
      const span = document.createElement('span');
      span.className = 'avatar-fallback';
      span.textContent = img.dataset.initial || '图';
      img.replaceWith(span);
    } else if (fb === 'hist') {
      const span = document.createElement('span');
      span.className = 'hist-avatar-fallback';
      span.textContent = img.dataset.initial || '图';
      img.replaceWith(span);
    } else if (fb === 'tile') {
      const host = img.closest('.tile, .live-poster, .work-cover');
      if (host) host.classList.add('broken');
    }
  }, true);

  /* ------------------------------------------------------------------ */
  /* 最近解析记录                                                        */
  /* ------------------------------------------------------------------ */

  function loadHistory() {
    try {
      const list = JSON.parse(localStorage.getItem(HIST_KEY) || '[]');
      return Array.isArray(list) ? list.filter((x) => x && typeof x.key === 'string').slice(0, 6) : [];
    } catch {
      return [];
    }
  }

  function saveHistory(list) {
    try {
      localStorage.setItem(HIST_KEY, JSON.stringify(list.slice(0, 6)));
    } catch {
      /* 隐私模式下可能写不了，忽略 */
    }
  }

  function pushHistory(data, query) {
    const key = query.demo ? `demo:${query.demo}` : query.input;
    const isHome = data.type === 'homepage';
    const profile = isHome ? data.profile || {} : {};
    const entry = {
      key,
      demo: query.demo || '',
      platform: data.platform,
      title: isHome ? `${profile.nickname || '抖音用户'}的主页` : data.title || '未命名作品',
      author: isHome ? profile.nickname || '' : (data.author && data.author.nickname) || '',
      avatar: isHome ? profile.avatar || '' : (data.author && data.author.avatar) || '',
      pageUrl: data.pageUrl || '',
      ts: Date.now(),
    };
    const list = loadHistory().filter((x) => x.key !== key);
    list.unshift(entry);
    saveHistory(list);
    renderHistory();
  }

  function renderHistory() {
    const list = loadHistory();
    if (!list.length) {
      el.history.hidden = true;
      el.history.innerHTML = '';
      return;
    }
    el.history.hidden = false;
    el.history.innerHTML = '<span class="history-title">最近解析</span>' + list.map((entry) => {
      const initial = esc((entry.author || entry.title || '图').trim().slice(0, 1) || '图');
      const avatar = entry.avatar
        ? `<img src="${esc(assetSrc(entry.avatar, entry.pageUrl))}" alt="" data-fallback="hist" data-initial="${initial}">`
        : `<span class="hist-avatar-fallback">${initial}</span>`;
      return `<button type="button" class="hist-chip ${entry.platform === 'xhs' ? 'xhs' : ''}" data-key="${esc(entry.key)}" data-demo="${esc(entry.demo || '')}" title="${esc(entry.title)}">${avatar}<i class="pdot"></i><span class="hist-label">${esc(entry.title)}</span></button>`;
    }).join('') + '<button type="button" class="hist-clear" id="histClear">清空记录</button>';
  }

  el.history.addEventListener('click', (e) => {
    if (state.loading) return;
    if (e.target.closest('#histClear')) {
      saveHistory([]);
      renderHistory();
      return;
    }
    const chip = e.target.closest('.hist-chip');
    if (!chip) return;
    if (chip.dataset.demo) {
      runParse({ demo: chip.dataset.demo });
    } else {
      el.input.value = chip.dataset.key;
      autoGrow();
      runParse({ input: chip.dataset.key });
    }
  });

  /* ------------------------------------------------------------------ */
  /* 登录 Cookie 设置（小红书 / 抖音）：都用本机账号的 Cookie 去读主页与作品    */
  /* ------------------------------------------------------------------ */

  const COOKIE_PLATFORMS = {
    xhs: {
      name: '小红书',
      title: '小红书 Cookie（登录态）',
      file: '~/.tuxi-data/xhs-cookie.txt',
      env: 'XHS_COOKIE',
      api: '/api/xhs-cookie',
      statusApi: '/api/xhs-status',
      host: 'xiaohongshu.com',
      placeholder: 'web_session=04…; a1=19…; webId=…; gid=…\n（也可以直接粘贴整段 Copy as cURL (bash) 的内容）',
      desc: '小红书网页版对未登录请求经常要求登录或人机验证，看主页和更多笔记也会被拦。把你浏览器里<strong>已登录小红书</strong>的 Cookie 贴进来，解析时（包括小红书主页作品）会带上它再请求，成功率会高很多。Cookie 只写进这台机器的用户目录 <code>~/.tuxi-data/xhs-cookie.txt</code>（不在网页项目文件夹里，发布代码不会带上它），只会在请求 <code>xiaohongshu.com</code> 时作为请求头发送，不会上传到别处，也不会写进日志。Cookie 相当于登录凭证，别把这个文件或内容发给别人。',
      steps: [
        '用 Chrome 或 Edge 打开 <code>xiaohongshu.com</code> 并登录自己的账号；',
        '按 <kbd>F12</kbd> 打开开发者工具，切到 <b>Network（网络）</b> 面板，刷新页面；',
        '点列表里第一条 <code>explore</code> 或 <code>homefeed</code> 请求（类型是 <code>document</code>，不是 <code>xhr</code> 的 <code>ds</code> 接口）；',
        '<b>最简单</b>：在左侧该请求上点<b>右键 → Copy（复制）→ Copy as cURL (bash)</b>，把整段原样粘到下面，保存时会自动抽出 Cookie；',
        '或者手动：右侧 <b>Headers（标头）</b> 往下滚到 <b>Request Headers（请求标头）</b>，找小写的 <code>cookie:</code> 那一行，复制它的值。<b>不要复制上面的 General / Response Headers（响应标头）</b>——那里面的 <code>access-control-allow-origin</code>、<code>content-length</code> 之类不是 Cookie。',
      ],
    },
    douyin: {
      name: '抖音',
      title: '抖音 Cookie（登录态）',
      file: '~/.tuxi-data/douyin-cookie.txt',
      env: 'DOUYIN_COOKIE',
      api: '/api/douyin-cookie',
      statusApi: '/api/douyin-status',
      host: 'douyin.com',
      placeholder: 'sessionid=xxxx; ttwid=xxxx; passport_csrf_token=xxxx; …\n（也可以直接粘贴整段 Copy as cURL (bash) 的内容）',
      desc: '抖音对未登录访问经常只给第一页作品、甚至弹验证码。把你浏览器里<strong>已登录抖音</strong>的 Cookie 贴进来，主页作品解析、加载更多和单作品解析都会带上你的登录态（只读，不会替你发作品或操作账号）。Cookie 只写进这台机器的用户目录 <code>~/.tuxi-data/douyin-cookie.txt</code>（不在网页项目文件夹里，发布代码不会带上它），只会在请求 <code>douyin.com</code> 时作为请求头发送，不会上传到别处，也不会写进日志。Cookie 相当于登录凭证，别把这个文件或内容发给别人。',
      steps: [
        '用 Chrome 或 Edge 打开 <code>douyin.com</code> 并登录自己的账号；',
        '按 <kbd>F12</kbd> 打开开发者工具，切到 <b>Network（网络）</b> 面板，刷新页面；',
        '点列表里第一条类型是 <code>document</code> 的请求（比如 <code>www.douyin.com/</code> 或某个 <code>/user/…</code> 主页）；',
        '<b>最简单</b>：在该请求上点<b>右键 → Copy（复制）→ Copy as cURL (bash)</b>，把整段原样粘到下面，保存时会自动抽出 Cookie；',
        '或者手动：右侧 <b>Headers（标头）</b> → <b>Request Headers（请求标头）</b>，找小写的 <code>cookie:</code> 那一行复制（通常含 <code>sessionid</code>、<code>ttwid</code>、<code>passport_csrf_token</code>）。<b>不要复制 Response Headers（响应标头）</b>。',
      ],
    },
  };

  function isPlatformQuery(query, mode) {
    if (!query) return false;
    if (query.demo) return query.demo === mode || (mode === 'douyin' && query.demo === 'home') || /^err:/.test(query.demo);
    return mode === 'xhs' ? /xiaohongshu|xhslink/i.test(query.input || '') : /douyin|iesdouyin/i.test(query.input || '');
  }
  function isXhsQuery(query) {
    return isPlatformQuery(query, 'xhs');
  }

  function cookieEls(mode) {
    return mode === 'douyin'
      ? { btn: el.douyinCookieBtn, dot: el.douyinDot, text: el.douyinCookieBtnText }
      : { btn: el.cookieBtn, dot: el.cookieDot, text: el.cookieBtnText };
  }

  function renderCookieModalStatus(cur) {
    const mode = state.cookieMode || 'xhs';
    const meta = COOKIE_PLATFORMS[mode];
    if (!meta) return;
    const on = !!(cur && cur.configured);
    if (el.cookieStatus) {
      if (on) {
        const src = cur.source === 'env' ? `环境变量 ${meta.env}` : `本机 ${meta.file}`;
        const kb = Math.max(1, Math.round((cur.length || 0) / 102.4) / 10);
        el.cookieStatus.textContent = `当前状态：已保存 ${cur.pairs} 项 Cookie（${src}，约 ${kb} KB）`;
      } else {
        el.cookieStatus.textContent = '当前状态：未配置';
      }
      el.cookieStatus.classList.toggle('on', on);
    }
    if (el.cookieClearBtn) {
      const fromEnv = on && cur.source === 'env';
      el.cookieClearBtn.disabled = !on || fromEnv;
      el.cookieClearBtn.title = fromEnv ? `当前来自环境变量 ${meta.env}，需移除该环境变量后重启服务` : '';
    }
  }

  function applyCookieStatus(st, mode = 'xhs') {
    const meta = COOKIE_PLATFORMS[mode];
    if (!meta) return;
    state.cookies[mode] = st || { configured: false };
    const cur = state.cookies[mode];
    const on = !!cur.configured;
    const pairs = Number(cur.pairs) || 0;
    const dom = cookieEls(mode);
    if (dom.text) dom.text.textContent = on ? `${meta.name} Cookie：已配置（${pairs} 项）` : `${meta.name} Cookie：未配置`;
    if (dom.dot) dom.dot.classList.toggle('off', !on);
    if (dom.btn) {
      dom.btn.title = on
        ? `来源：${cur.source === 'env' ? '环境变量 ' + meta.env : '本机 ' + meta.file}，仅保存在本机`
        : `点此配置${meta.name}登录态 Cookie（可选，仅保存在本机）`;
    }
    // 错误面板里对应平台的按钮文案随状态更新
    const cookieActionBtn = $(`.error-panel [data-global="open-cookie"][data-mode="${mode}"]`, el.stage);
    if (cookieActionBtn) {
      const label = cookieActionBtn.querySelector('span');
      if (label) label.textContent = on ? `更换${meta.name} Cookie` : `配置${meta.name} Cookie`;
    }
    if (state.cookieMode === mode) renderCookieModalStatus(cur);
  }

  async function refreshOneCookieStatus(mode) {
    const meta = COOKIE_PLATFORMS[mode];
    try {
      const res = await fetch(meta.statusApi);
      const json = await res.json();
      if (json && json.ok) applyCookieStatus(json, mode);
    } catch {
      /* 本地服务没起来时保持默认“未配置” */
    }
  }

  async function refreshCookieStatus() {
    await Promise.all([refreshOneCookieStatus('xhs'), refreshOneCookieStatus('douyin')]);
  }

  /** 在弹层里就地显示保存失败原因（比一闪而过的 toast 更容易看清） */
  function setCookieError(error) {
    const box = el.cookieError;
    if (!box) return;
    if (!error) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const title = error.title || '保存失败';
    const lines = [];
    if (error.message && error.message !== title) lines.push(error.message);
    if (error.hint) lines.push(error.hint);
    box.hidden = false;
    box.innerHTML = `<strong>${esc(title)}</strong>${esc(lines.join(' '))}`;
  }

  function fillCookieModal(mode) {
    const meta = COOKIE_PLATFORMS[mode];
    if (!meta || !el.cookieModal) return;
    if (el.cookieTitle) el.cookieTitle.textContent = meta.title;
    if (el.cookieDesc) el.cookieDesc.innerHTML = meta.desc;
    if (el.cookieSteps) el.cookieSteps.innerHTML = meta.steps.map((s) => `<li>${s}</li>`).join('');
    if (el.cookieInput) el.cookieInput.placeholder = meta.placeholder;
  }

  function openCookieModal(mode = 'xhs') {
    if (!COOKIE_PLATFORMS[mode]) mode = 'xhs';
    state.cookieMode = mode;
    const query = state.query || {};
    const retryAfterSave = !!(state.error && state.query && isPlatformQuery(query, mode));
    el.cookieModal.hidden = false;
    document.body.classList.add('modal-open');
    fillCookieModal(mode);
    if (el.cookieSaveText) el.cookieSaveText.textContent = retryAfterSave ? '保存并重试' : '保存';
    if (el.cookieInput) el.cookieInput.value = '';
    setCookieError(null);
    renderCookieModalStatus(state.cookies[mode] || { configured: false });
    refreshOneCookieStatus(mode);
    setTimeout(() => {
      if (el.cookieInput) el.cookieInput.focus({ preventScroll: true });
    }, 30);
  }

  function closeCookieModal() {
    el.cookieModal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  function openCookieModalFromEvent(e) {
    const btn = e.currentTarget;
    const mode = btn && btn.dataset && btn.dataset.mode ? btn.dataset.mode : 'xhs';
    openCookieModal(mode);
  }
  if (el.cookieBtn) {
    el.cookieBtn.dataset.mode = 'xhs';
    el.cookieBtn.addEventListener('click', openCookieModalFromEvent);
  }
  if (el.douyinCookieBtn) {
    el.douyinCookieBtn.dataset.mode = 'douyin';
    el.douyinCookieBtn.addEventListener('click', openCookieModalFromEvent);
  }
  if (el.cookieModal) {
    el.cookieModal.addEventListener('click', (e) => {
      if (e.target.closest('[data-cookie-close]')) closeCookieModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.cookieModal && !el.cookieModal.hidden) {
      e.preventDefault();
      closeCookieModal();
    }
  });

  if (el.cookieInput) {
    el.cookieInput.addEventListener('input', () => setCookieError(null));
  }

  if (el.cookieSaveBtn) {
    el.cookieSaveBtn.addEventListener('click', async () => {
      const cookie = el.cookieInput.value.trim();
      if (!cookie) {
        setCookieError({ title: '还没有粘贴内容', message: '先把浏览器的 Cookie 或整段 Copy as cURL (bash) 的内容粘贴进来。' });
        el.cookieInput.focus();
        return;
      }
      el.cookieSaveBtn.disabled = true;
      setCookieError(null);
      const mode = state.cookieMode || 'xhs';
      const meta = COOKIE_PLATFORMS[mode];
      try {
        const res = await fetch(meta.api, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cookie }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json || !json.ok) {
          const err = (json && json.error) || { title: '保存失败', message: `本地服务返回 HTTP ${res.status}` };
          setCookieError(err);
          toast(err.message || '保存失败', 'err', 2600);
          return;
        }
        setCookieError(null);
        applyCookieStatus(json, mode);
        el.cookieInput.value = '';
        closeCookieModal();
        const converted = json.converted ? '（已自动从粘贴的整段内容里提取 Cookie）' : '';
        toast(`${meta.name} Cookie 已保存到本机（${json.pairs} 项）${converted}，仅用于请求 ${meta.host}`, 'ok', 4200);
        if (state.query && state.error) runParse(state.query);
        if (state.retryMoreHome && state.home && state.home.hasMore) {
          state.retryMoreHome = false;
          setTimeout(() => loadMoreHome(null), 320);
        }
      } catch {
        setCookieError({ title: '保存失败', message: '本地服务没有响应', hint: '双击项目文件夹里的「启动图析.bat」启动服务后再保存（或在本目录运行 node server.js）。' });
        toast('保存失败：本地服务没有响应', 'err', 3200);
      } finally {
        el.cookieSaveBtn.disabled = false;
      }
    });
  }

  if (el.cookieClearBtn) {
    el.cookieClearBtn.addEventListener('click', async () => {
      el.cookieClearBtn.disabled = true;
      const mode = state.cookieMode || 'xhs';
      const meta = COOKIE_PLATFORMS[mode];
      try {
        const res = await fetch(meta.api, { method: 'DELETE' });
        const json = await res.json().catch(() => null);
        if (json && json.ok) {
          applyCookieStatus(json, mode);
          toast(`已清除本机保存的${meta.name} Cookie`, 'ok', 2600);
        } else {
          toast('清除失败', 'err', 2600);
        }
      } catch {
        toast('清除失败：本地服务没有响应', 'err', 3000);
      } finally {
        el.cookieClearBtn.disabled = false;
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 初始化                                                              */
  /* ------------------------------------------------------------------ */

  autoGrow();
  renderHistory();
  refreshCookieStatus();

  // 深链支持：
  //   ?demo=douyin / xhs / home / err:blocked  → 直接打开对应示例场景
  //   ?url=<作品或主页链接>&fmt=jpg|png        → 自动填入并解析并预设图片格式（可作书签/快捷方式）
  const demoNames = ['douyin', 'xhs', 'home', 'err:notfound', 'err:blocked', 'err:timeout', 'err:empty'];
  const params = new URLSearchParams(location.search);
  const demoParam = params.get('demo');
  const urlParam = (params.get('url') || '').trim();
  const fmtParam = (params.get('fmt') || '').trim().toLowerCase();
  if (fmtParam === 'png' || fmtParam === 'jpg' || fmtParam === 'video') setImgFormat(fmtParam);
  if (demoParam && demoNames.includes(demoParam)) {
    runParse({ demo: demoParam });
    history.replaceState(null, '', location.pathname);
  } else if (urlParam) {
    el.input.value = urlParam;
    autoGrow();
    runParse({ input: urlParam });
    history.replaceState(null, '', location.pathname);
  }
})();
