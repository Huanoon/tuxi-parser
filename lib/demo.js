'use strict';

/**
 * 内置示例数据：不依赖外网也能把界面所有状态跑通。
 * 示例图片 / 头像由服务端即时生成 SVG，示例实况视频是 public/demo-assets 下的 CC0 短片。
 */
const { AppError } = require('./errors');

const LIVE_VIDEO = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';

/** 示例图片：poster 为编号；ext='webp' 时用 public/demo-assets 下的静态 WebP 图，用来演示下载时自动转换格式 */
function img(index, width, height, poster, live, ext = 'svg') {
  return {
    index,
    url: `/demo-assets/poster-${poster}.${ext}`,
    backups: [],
    width,
    height,
    live: live ? { url: LIVE_VIDEO, backups: [], duration: 5200 } : null,
  };
}

function buildDouyinDemo() {
  const desc =
    '周末去了趟海边，风很大但光线特别好🌊\n全程手机直出，参数放在最后一张，姐妹们自取～\n#海边拍照 #胶片感 #周末去哪儿 #手机摄影';
  const images = [
    img(1, 1080, 1440, 1, false),
    img(2, 1080, 1440, 2, false),
    img(3, 1080, 1440, 3, true),
    img(4, 1080, 1440, 4, false),
  ];
  return {
    platform: 'douyin',
    platformName: '抖音',
    type: 'images',
    id: '7300000000000000101',
    sourceUrl: 'https://v.douyin.com/demoDouyin/',
    pageUrl: 'https://www.douyin.com/note/7300000000000000101',
    title: '周末海边｜胶片感随手拍',
    desc,
    tags: ['海边拍照', '胶片感', '周末去哪儿', '手机摄影'],
    author: {
      nickname: '阿岚的相机包',
      avatar: '/demo-assets/avatar-a.svg',
      handle: 'alan_cam',
      uid: 'demo-uid-a',
      signature: '记录生活的边角料',
    },
    stats: { likes: 128000, comments: 2361, collects: 9820, shares: 1450, plays: null },
    publishedAt: Date.UTC(2026, 10, 2, 2, 24),
    ipLocation: '',
    images,
    video: null,
    liveCount: 1,
    fetchedAt: Date.now(),
    demo: true,
  };
}

function buildXhsDemo() {
  const desc =
    '搬进来第三周，终于把客厅收拾成喜欢的样子啦🕯️\n清单：沙发巾 129 / 落地灯 89 / 地毯 69 / 抱枕 45 / 挂画 38 / 窗帘 98\n全是平价好物，链接放评论区，需要的姐妹自取～\n#租房改造 #奶油风 #小客厅 #平价好物';
  const images = [
    img(1, 1080, 1440, 6, false),
    img(2, 1080, 1440, 5, true),
    img(3, 1440, 1080, 8, false),
    img(4, 1080, 1440, 7, false),
    img(5, 1080, 1440, 9, false),
  ];
  return {
    platform: 'xhs',
    platformName: '小红书',
    type: 'images',
    id: '6700000000000000000000a1',
    sourceUrl: 'https://xhslink.com/a/demoXhs',
    pageUrl: 'https://www.xiaohongshu.com/explore/6700000000000000000000a1',
    title: '租房改造｜500 元搞定奶油风小客厅',
    desc,
    tags: ['租房改造', '奶油风', '小客厅', '平价好物'],
    author: {
      nickname: '栗子酱的日常',
      avatar: '/demo-assets/avatar-b.svg',
      handle: '954321876',
      uid: 'demo-uid-b',
      signature: '一人两猫，租房也要好好生活',
    },
    stats: { likes: 23000, comments: 642, collects: 8712, shares: 310, plays: null },
    publishedAt: Date.UTC(2026, 9, 18, 12, 5),
    ipLocation: '浙江',
    images,
    video: null,
    liveCount: 1,
    fetchedAt: Date.now(),
    demo: true,
  };
}

const DEMO_ERRORS = {
  notfound: () =>
    new AppError('NOT_FOUND', '作品不存在或已被删除', {
      hint: '确认链接对应的作品仍然公开，或回到 App 重新复制一次分享链接。',
      detail: 'demo filter_reason=SYSTEM_ITEM_NOT_EXIST',
    }),
  blocked: () =>
    new AppError('BLOCKED', '触发了平台的人机验证', {
      hint: '本机网络被平台临时风控，等几分钟再试，或切换到手机热点等其它网络。',
      detail: 'demo redirect=/website-login/captcha',
    }),
  timeout: () =>
    new AppError('TIMEOUT', '平台响应超时', {
      hint: '网络较慢或平台限流，稍等几秒再试一次。',
    }),
  empty: () =>
    new AppError('NO_MEDIA', '这个作品里没有找到图片或视频', {
      hint: '可能是纯文字作品或直播回放，换一个图文作品试试。',
    }),
};

/** 演示「抖音主页」：3 个作品（2 个图文 + 1 个视频，其中一个图文含实况） */
function buildHomeDemo() {
  const w1 = buildDouyinDemo();
  w1.isTop = true;
  const author = w1.author;
  const w2 = {
    platform: 'douyin',
    platformName: '抖音',
    type: 'video',
    id: '7300000000000000202',
    sourceUrl: 'https://www.douyin.com/user/demo',
    pageUrl: 'https://www.douyin.com/video/7300000000000000202',
    title: '海边日落延时｜几秒钟看完',
    desc: '海边日落延时，风有点大但值得。\n#日落 #延时摄影',
    tags: ['日落', '延时摄影'],
    author,
    stats: { likes: 45210, comments: 318, collects: 1204, shares: 266, plays: null },
    publishedAt: Date.UTC(2026, 9, 26, 9, 10),
    ipLocation: '',
    images: [],
    liveCount: 0,
    video: { url: LIVE_VIDEO, backups: [], cover: '/demo-assets/poster-5.svg', duration: 5, width: 1280, height: 720 },
    fetchedAt: Date.now(),
    demo: true,
  };
  const w3 = {
    platform: 'douyin',
    platformName: '抖音',
    type: 'images',
    id: '7300000000000000303',
    sourceUrl: 'https://www.douyin.com/user/demo',
    pageUrl: 'https://www.douyin.com/note/7300000000000000303',
    title: '巷子口的面馆，藏着小时候的味道',
    desc: '巷子口这家面馆开了二十多年，味道一直没变。\n#街头摄影 #城市记忆 #面馆',
    tags: ['街头摄影', '城市记忆', '面馆'],
    author,
    stats: { likes: 8902, comments: 156, collects: 640, shares: 88, plays: null },
    publishedAt: Date.UTC(2026, 9, 12, 5, 40),
    ipLocation: '',
    images: [img(1, 1080, 1440, 6, false), img(2, 1080, 1440, 7, false), img(3, 1080, 1440, 9, false)],
    video: null,
    liveCount: 0,
    fetchedAt: Date.now(),
    demo: true,
  };
  return {
    platform: 'douyin',
    platformName: '抖音',
    type: 'homepage',
    secUid: 'MS4wLjABAAAAdemoSecUid0000000000000000000000000000',
    sourceUrl: 'https://www.douyin.com/user/demo',
    pageUrl: 'https://www.douyin.com/user/demo',
    profile: {
      secUid: 'MS4wLjABAAAAdemoSecUid0000000000000000000000000000',
      nickname: '阿岚的相机包',
      avatar: '/demo-assets/avatar-a.svg',
      handle: 'alan_cam',
      signature: '记录生活的边角料',
      followerCount: 128000,
      followingCount: 86,
      totalFavorited: 965000,
      awemeCount: 3,
      verify: '',
    },
    works: [w1, w2, w3],
    cursor: '',
    hasMore: false,
    fetchedAt: Date.now(),
    demo: true,
  };
}

/** 演示「小红书主页」：3 篇笔记（2 篇图文 + 1 篇视频） */
function buildXhsHomeDemo() {
  const uid = '6700000000000000000000b1';
  const homeUrl = `https://www.xiaohongshu.com/user/profile/${uid}`;
  const w1 = buildXhsDemo();
  w1.sourceUrl = homeUrl;
  w1.isTop = true;
  const author = w1.author;
  const w2 = {
    platform: 'xhs',
    platformName: '小红书',
    type: 'video',
    id: '6700000000000000000000b2',
    sourceUrl: homeUrl,
    pageUrl: 'https://www.xiaohongshu.com/explore/6700000000000000000000b2',
    title: '一人两猫的周末｜擦窗机器人开箱',
    desc: '终于不用爬高擦窗了，两只猫盯着它看了半小时😂\n#独居生活 #擦窗机器人 #开箱',
    tags: ['独居生活', '擦窗机器人', '开箱'],
    author,
    stats: { likes: 6800, comments: 214, collects: 1902, shares: 96, plays: null },
    publishedAt: Date.UTC(2026, 10, 6, 3, 20),
    ipLocation: '浙江',
    images: [],
    liveCount: 0,
    video: { url: LIVE_VIDEO, backups: [], cover: '/demo-assets/poster-5.svg', duration: 5, width: 1280, height: 720 },
    fetchedAt: Date.now(),
    demo: true,
  };
  const w3 = {
    platform: 'xhs',
    platformName: '小红书',
    type: 'images',
    id: '6700000000000000000000b3',
    sourceUrl: homeUrl,
    pageUrl: 'https://www.xiaohongshu.com/explore/6700000000000000000000b3',
    title: '猫窝改造｜纸箱 + 旧毛衣，成本 0 元',
    desc: '把快递纸箱剪了个门，铺上不穿的旧毛衣，俩猫抢着睡。\n#猫咪日常 #猫窝DIY #省钱攻略',
    tags: ['猫咪日常', '猫窝DIY', '省钱攻略'],
    author,
    stats: { likes: 12400, comments: 388, collects: 5210, shares: 410, plays: null },
    publishedAt: Date.UTC(2026, 10, 1, 8, 15),
    ipLocation: '浙江',
    images: [img(1, 1080, 1440, 2, false), img(2, 1080, 1440, 4, false)],
    video: null,
    liveCount: 0,
    fetchedAt: Date.now(),
    demo: true,
  };
  return {
    platform: 'xhs',
    platformName: '小红书',
    type: 'homepage',
    secUid: uid,
    userId: uid,
    sourceUrl: homeUrl,
    pageUrl: homeUrl,
    profile: {
      userId: uid,
      secUid: uid,
      nickname: '栗子酱的日常',
      avatar: '/demo-assets/avatar-b.svg',
      handle: '954321876',
      signature: '一人两猫，租房也要好好生活',
      followerCount: 12800,
      followingCount: 132,
      totalFavorited: 96500,
      awemeCount: 3,
      verify: '',
      ipLocation: '浙江',
    },
    works: [w1, w2, w3],
    cursor: '',
    hasMore: false,
    fetchedAt: Date.now(),
    demo: true,
  };
}

/**
 * @param {string} kind 'douyin' | 'xhs' | 'home' | 'xhshome' | 'err:notfound' | 'err:blocked' | 'err:timeout' | 'err:empty'
 */
function getDemo(kind) {
  const key = String(kind || '').trim().toLowerCase();
  if (key === 'douyin') return buildDouyinDemo();
  if (key === 'xhs') return buildXhsDemo();
  if (key === 'home') return buildHomeDemo();
  if (key === 'xhshome') return buildXhsHomeDemo();
  const m = key.match(/^err:([a-z]+)$/);
  if (m && DEMO_ERRORS[m[1]]) throw DEMO_ERRORS[m[1]]();
  throw new AppError('BAD_REQUEST', '未知的示例类型', { hint: '可用的示例：douyin、xhs、home、xhshome、err:notfound、err:blocked、err:timeout、err:empty' });
}

module.exports = { getDemo };
