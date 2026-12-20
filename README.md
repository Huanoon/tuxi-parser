# 图析 · 抖音 / 小红书图文解析下载

本地运行的网页应用：粘贴抖音或小红书作品链接（整段分享文案也行），解析出作者、标题文案、全部图片与实况图；支持逐张预览、单张下载、实况图转 MP4，以及一键打包成 ZIP。粘贴**抖音 / 小红书主页链接**还会列出博主资料和最新作品 / 笔记，视频直接下载 MP4、图文点开拿原图。

- 技术栈：Node.js，**零第三方依赖**（不用 `npm install`），前端原生 HTML / CSS / JS，无构建步骤
- 默认只监听本机 `http://localhost:8787`；所有文件、Cookie 都留在本机，不上传
- 仅用于公开内容 / 本人可见内容的个人备份与学习，版权归原作者所有

## 功能

| 能力 | 说明 |
| --- | --- |
| 链接识别 | 抖音 `v.douyin.com` 短链、`douyin.com`、`iesdouyin.com`；小红书 `xhslink.com` 短链、`xiaohongshu.com/explore/…`、`xiaohongshu.com/user/profile/…`（主页）；支持整段分享文案、不带 `https://` 的链接 |
| 作品解析 | 作者头像 / 昵称 / 账号、发布时间、IP 属地、点赞评论收藏分享、标题、完整文案（自动折叠）、话题标签 |
| 图片预览 | 网格展示，点开灯箱大图，支持 `←` `→` 翻页、`Esc` 关闭、相邻图片预加载 |
| 图片下载 | **下载格式可选 JPG / PNG / 视频**（结果卡片操作栏的「下载格式」开关）：JPG / PNG 保存图片，平台返回的 WebP / AVIF / SVG 等自动转成所选格式、绝不存成 WebP；「视频」把实况图存成 MP4，普通图片仍按 JPG。可单张下载、打包下载（浏览器端生成 ZIP） |
| 实况图 | 单独列出，可单段下载 MP4（无水印播放地址）、单下封面原图，或整包打成 ZIP；格子右下角的 ▶ 按钮、灯箱里的「下载实况视频（MP4）」、以及「下载格式 = 视频」三种入口都能存视频 |
| 视频作品 | 直接下载 MP4 |
| 抖音主页 | 粘贴 `douyin.com/user/MS4w…` 或主页分享短链，列出博主资料（作品 / 粉丝 / 获赞 / 关注）与最新一批作品卡片：视频直接下载，图文进详情拿原图，或按所选格式直接打包该组原图；右上角可配置「抖音 Cookie」使用自己的登录态 |
| 小红书主页 | 粘贴 `xiaohongshu.com/user/profile/…` 或主页分享短链，列出博主资料（笔记 / 粉丝 / 获赞与收藏 / 关注）与笔记卡片（首屏约 60 篇，可「加载更多」每页 30 篇）：视频可解析后下载 MP4，图文解析后按所选格式保存或打包；带本机保存的小红书 Cookie 抓取与翻页 |
| 异常提示 | 无效链接、不支持的平台、作品不存在、内容不可访问、需要登录/验证、超时、无媒体内容，各有独立文案与下一步建议 |
| 其他 | 解析历史（localStorage，最多 6 条）、复制文案、深色模式、移动端自适应 |

内置示例（不依赖外网）：首页示例按钮，或 `/?demo=douyin`、`/?demo=xhs`、`/?demo=home`、`/?demo=xhshome`、`/?demo=err:notfound` / `err:blocked` / `err:timeout` / `err:empty`。

## 快速开始

要求：Node.js ≥ 18（**主页作品**功能需要 Node ≥ 22 且本机装有 Edge 或 Chrome）。

### Windows 一键启动

- 双击 **`启动图析.bat`**：自动找 Node（PATH、常见安装目录、部分集成环境自带 Node）→ 启动服务（最小化的控制台窗口，标题 `TuxiServer - close this window to stop`）→ 健康检查通过后自动打开 `http://localhost:8787/`。服务已在运行则直接打开页面。
- 停止：关掉那个最小化窗口，或双击 **`停止图析.bat`**（只结束 8787～8789 上 `/api/health` 响应含 `tuxi` 的进程）。
- 启动器会自动探测 `PATH`、项目目录、`Program Files` / `%LOCALAPPDATA%` 下的 nodejs、nvm、scoop、volta 等位置的 `node.exe`；设 `TUXI_NOOPEN=1` 可只启动不弹浏览器（调试用），`BROWSER_PATH` 可指定浏览器 exe。

### 手动启动（Windows / macOS / Linux）

```bash
node server.js
# 打开 http://localhost:8787
```

- 端口被占用会自动顺延（8788、8789…），以终端输出为准；也可 `PORT=9000 node server.js` 指定。
- 本地只监听 `127.0.0.1`；如果注入了 `PORT` 环境变量（云平台托管），自动改为监听 `0.0.0.0`。

## 下载格式（JPG / PNG / 视频）

- 结果卡片操作栏有「下载格式」开关：`JPG`（默认，体积小）/ `PNG`（无损，保留透明区域）/ `视频`。选择记在 `localStorage['tuxi.imgFormat.v1']`，下次打开保持。
- **「视频」只作用于实况图**：实况图在格子下载按钮、灯箱主按钮、打包下载里都改为保存 MP4（实况视频流，不重新编码）；普通图片仍按 JPG 保存，不会出现 WebP。
- 实况图还有脱离格式开关的独立视频入口：
  - 格子右下角红色 ▶ 按钮（`data-act="video"`）：不管当前格式，直接存这张的实况 MP4；
  - 灯箱里：JPG / PNG 模式下同时显示「下载实况视频（MP4）」与「下载这张原图」；视频模式下主按钮直接是「下载实况视频（MP4）」，不重复显示两个；
  - 「实况图」分区：`下载视频` / `封面原图` / `打包下载实况视频`；其中「封面原图」无论什么格式模式都只存封面图片（视频模式下按 JPG）。
- 打包下载（浏览器端 ZIP）：
  - JPG / PNG 模式：`{前6字}_图片_{JPG|PNG}.zip`，逐张转换后打包；
  - 视频模式：`{前6字}_实况MP4.zip`，实况图放 `.mp4`、其余放 `.jpg`（没有实况图时命名 `{前6字}_图片_JPG.zip`）；「实况视频 (n)」按钮打成 `{前6字}_实况视频.zip`；主页「打包下载本页视频」打成 `{前6字}_主页视频.zip`；
  - 任一文件失败不影响其它，失败项写入 `_未下载成功清单.txt`，不会退回保存 WebP。
- 文件命名：统一为 `标题前6个字_序号.扩展名`（例：`今天上午黄山_001.jpg`）。取标题（没有标题用文案、主页视频用主页昵称）去掉文件名非法字符、`#` 和空白后按字符取前 6 个；序号 3 位从 `001` 起：图片按顺序 `_001`、`_002`…，实况视频沿用对应图片的序号（第 3 张的实况 → `xxx_003.mp4`），单个视频用 `_001.mp4`，主页逐个视频按钮用该视频在列表里的序号，打包视频按视频顺序 `_001.mp4`… 不再带作者名和长标题。
- 转换在**浏览器端 canvas** 完成：原图已是目标格式（JPEG→JPG、PNG→PNG）就直接保存原始字节；WebP / AVIF / SVG 等则 `createImageBitmap`（失败回退 `<img>`）→ canvas → `toBlob`。JPG 质量 0.92 且先铺白底，PNG 原样无损。
- 图片打包在浏览器端生成 ZIP（store 不压缩、UTF-8 文件名）；服务端 `/api/zip` 仅用于实况视频批量打包（`实况视频 (n)` / 主页「打包下载本页视频」）。

## 主页作品（抖音 / 小红书，无头浏览器模式）

两个平台的主页都靠本机已安装的 **Edge / Chrome 无头模式**打开页面，由页面脚本完成签名 / 渲染，再通过 DevTools 协议读取数据（不装 Playwright，Node 22 自带 WebSocket 直连）。每次抓取使用全新的临时配置目录（系统临时目录下，用完清理），并禁用缓存；不读取日常浏览器的登录状态。

- **抖音**：截 `aweme/v1/web/aweme/post/` 的 JSON → 完整归一化；整页直出截不到接口时从已渲染的作品卡片抽列表（封面 / 标题 / 类型 / 置顶 / 点赞），点开单个作品再解析详情。滚动容器是页面内的 `route-scroll-container` / `douyin-navigation`（不是 window），「加载更多」会逐个滚到底触发下一页。未登录时抖音网页不请求下一页接口：点「加载更多」若没配置「抖音 Cookie」会直接弹出配置层（保存后自动继续加载）；配置后带登录态滚动续页。DOM 兜底时列表先显示页面卡片，之后的页由接口补齐。
- **小红书**：先读页面 SSR 状态 `window.__INITIAL_STATE__.user` 的首屏笔记（含 `xsec_token`、类型、封面、点赞、发布时间）与博主资料（昵称 / 头像 / 小红书号 / 简介 / IP 属地 / 粉丝 / 获赞与收藏 / 关注），同时截页面自动发出的第一页 `user_posted` 接口（带下一段 cursor / `has_more`），首屏约 60 篇；没有 SSR 数据时退回接口或 DOM 卡片兜底。点「加载更多笔记」会重新打开主页并自动下滑，触发下一页 `user_posted`（每页 30 篇，实测 papi酱主页 60 → 90 → …）。首屏不足 30 篇时判定没有更多，不显示按钮。
- 一次约 3～12 秒；自动识别验证码 / 登录墙（`BLOCKED`）、私密账号（`UNAVAILABLE`）、已注销 / 不存在（`NOT_FOUND`）。
- 主页卡片点开会再走单作品解析：小红书笔记用 `pageUrl` 里的 `xsec_token` 取详情；小红书新版视频流（`mediaV2`、`master_url`、`EF*` 编号）和实况图流（`livePhoto` + JSON 字符串 `stream`）都已兼容，自动挑清晰度最高的流。
- 抖音主页未登录常见限制：单作品分享页被风控时也能靠主页方式拿到列表与详情。

## Cookie 登录态（小红书 / 抖音）

两个平台都可以配置自己浏览器的登录态，Cookie 只保存在本机：

1. 点页面右上角「小红书 Cookie：未配置」或「抖音 Cookie：未配置」（解析失败的错误面板里也有对应的「配置…Cookie」按钮）。
2. Chrome / Edge 打开对应网站并登录 → `F12` → **Network** → 刷新 → 点第一条 `document` 请求（小红书 `explore` / `homefeed`，抖音主页或首页）→ 右键 **Copy → Copy as cURL (bash)**，把整段粘进弹层即可自动提取；或手动在 **Request Headers** 里复制 `cookie:` 那一行（**别复制 Response Headers / 响应标头**）。
3. 保存后自动重试刚才失败的链接（主页会按配置的登录态重新抓取）。

细节：

- 存储位置：小红书 `~/.tuxi-data/xhs-cookie.txt`，抖音 `~/.tuxi-data/douyin-cookie.txt`（用户目录，**不在项目文件夹里**，分享 / 发布代码不会带上；可用 `TUXI_DATA_DIR` 改位置）；环境变量 `XHS_COOKIE` / `DOUYIN_COOKIE` 可覆盖。
- 支持粘贴：纯 Cookie 值、整行 `cookie: …`、多行请求头片段、整段 cURL（`-H 'cookie: …'` / `-b '…'`）、Copy as fetch 的 `"cookie": "…"`、`Headers["Cookie"]="…"`。只提取 Cookie，其它请求头丢弃。
- 误贴响应头会被拒绝并就地提示「复制错位置了」；每个 `;` 分段必须是 `名字=值` 才通过校验。
- 使用范围：小红书 Cookie 用于笔记页面请求与小红书主页无头浏览器注入（`.xiaohongshu.com`）；抖音 Cookie 用于抖音主页无头浏览器注入（`.douyin.com`）与加载更多。下载图片 / 视频走 CDN，不需要它们。
- Cookie 等于登录凭证，别把文件内容发给别人；不用时可在弹层里「清除已保存的 Cookie」。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/parse` | `{ "input": "链接或整段分享文案" }`；`{ "demo": "douyin" }` 等返回示例 |
| POST | `/api/user-more` | `{ "platform": "douyin", "secUid": "MS4w…", "cursor": "1793…" }` 加载抖音主页下一页（`cursor` 可为空：DOM 兜底首次尝试，此时跳过分页 0 的响应；带抖音 Cookie 才能拿到）；`platform: "xhs"` + `userId` + `cursor` 走小红书主页下一页（滚动触发 `user_posted`，返回 30 篇 + 新 cursor） |
| GET | `/api/asset?url=&ref=` | 代理预览远端图片（仅白名单域名） |
| GET | `/api/download?url=&name=&kind=&ref=` | 单文件下载（视频；图片的格式转换在浏览器端完成） |
| POST | `/api/zip` | `{ "name": "压缩包名", "items": [{url,name,kind,ref}] }`，用于实况 / 视频 MP4 打包 |
| GET | `/api/xhs-status` | 查询本机是否已保存小红书 Cookie（只返回项数 / 长度，不返回明文） |
| POST | `/api/xhs-cookie` | 保存小红书 Cookie（body `{ "cookie": "…" }`） |
| DELETE | `/api/xhs-cookie` | 清除本机保存的小红书 Cookie 文件 |
| GET | `/api/douyin-status` | 查询本机是否已保存抖音 Cookie（只返回项数 / 长度，不返回明文） |
| POST | `/api/douyin-cookie` | 保存抖音 Cookie（body `{ "cookie": "…" }`） |
| DELETE | `/api/douyin-cookie` | 清除本机保存的抖音 Cookie 文件 |
| GET | `/api/health` | 健康检查 |

资源代理 / 下载 / 打包只允许抖音、小红书相关 CDN 域名（`douyinpic.com`、`douyinvod.com`、`byteimg.com`、`xhscdn.com` 等）与本站 `/demo-assets/`，其它地址一律 403，避免成为开放代理。

## 异常码

| code | 触发场景 | HTTP |
| --- | --- | --- |
| `EMPTY_INPUT` | 输入为空 | 400 |
| `INVALID_LINK` | 输入里找不到链接 | 400 |
| `UNSUPPORTED_PLATFORM` | 是链接但不是抖音 / 小红书 | 400 |
| `NOT_FOUND` | 作品 / 账号不存在、已删除、短链失效 | 404 |
| `UNAVAILABLE` | 私密、仅好友可见、审核中、笔记不可浏览（如 `error_code=300031`） | 403 |
| `BLOCKED` | 需要登录或完成人机验证（小红书跳 `/login`、验证码、限流；抖音人机验证） | 429 |
| `TIMEOUT` / `NETWORK` | 平台超时 / 本机连不上平台 | 504 / 502 |
| `PARSE_FAILED` / `UPSTREAM` / `NO_MEDIA` | 页面结构变化、平台 5xx、作品没有图片视频 | 502 |
| `NO_BROWSER` | 主页功能缺 Edge / Chrome 或 Node < 22 | 501 |

## 目录结构

```
启动图析.bat / 停止图析.bat   Windows 一键启动 / 一键停止
server.js                      静态站点 + API（零依赖 Node http 服务）
lib/
  parse.js                     统一解析入口（作品 / 抖音主页 / 小红书主页分流）
  extract.js                   从分享文案中提取链接、识别平台
  douyin.js                    抖音作品：短链 → 作品 ID → 分享页 _ROUTER_DATA → 归一化
  douyin-user.js               抖音主页：主页链接 → sec_uid → 资料 + 作品列表（无头浏览器截接口，可注入抖音 Cookie，DOM 兜底）
  xhs-user.js                  小红书主页：主页链接 → user_id → 无头浏览器读 SSR 状态 / 截接口拿资料 + 笔记列表（可注入小红书 Cookie，DOM 兜底）
  browser.js                   极简无头浏览器抓取（CDP over 内置 WebSocket，自动找 Edge / Chrome，支持注入 UA / Cookie）
  xhs.js                       小红书笔记：短链 → 笔记 ID + xsec_token → __INITIAL_STATE__（容错 JS 字面量）→ 图文 / 实况 / 视频（兼容 mediaV2 视频流）归一化
  xhs-auth.js                  小红书 Cookie 的本机保存（~/.tuxi-data/xhs-cookie.txt）与状态查询
  douyin-auth.js               抖音 Cookie 的本机保存（~/.tuxi-data/douyin-cookie.txt）与状态查询
  http.js                      请求封装（超时、手动重定向、资源域名白名单）
  zip.js                       纯 JS 的 ZIP 打包（store 模式，UTF-8 文件名）
  demo.js                      内置示例数据与示例错误
  text.js / errors.js          文本工具与业务错误
public/
  index.html  styles.css  app.js
```

## 已知限制（请先看）

1. **只读取平台页面**，不登录平台账号本身、不绕验证码；需要登录态时只使用你自己提供的 Cookie。抖音主页功能靠本机浏览器执行页面脚本；遇到验证码会报 `BLOCKED`，等几分钟或换网络再试。
2. 平台风控因网络环境而异：部分网络下抖音单作品分享页 / 小红书未登录页面可能直接返回不可访问或要求验证，属平台限制；错误面板会给出原因与下一步，技术细节可展开查看。
3. 原图 / 视频地址是平台 CDN 的带签名临时链接，过一段时间失效；失效后重新解析一次即可。
4. 抖音主页未登录通常只有第一页；DOM 兜底模式下作品是精简卡片（封面 / 标题 / 点赞 / 置顶），详情与下载依赖单作品解析。加载更多必须配置「抖音 Cookie」（没配置点按钮会直接弹配置层）；已登录时续页靠滚动触发，若主页本身作品数少于已读数量则不显示按钮。
5. 小红书主页首屏 = SSR 约 30 篇 + 页面自动请求的下一页（约 60 篇）；「加载更多笔记」每页 30 篇，需要带上有效的小红书 Cookie，滚动由程序自动完成（约 5～10 秒/页）。Cookie 过期或网络被风控时会报 `BLOCKED`，重新保存 Cookie 或稍后再试。
6. 抖音图文 / 单图里内嵌的「实况 / 动态图」（页面播放 2～3 秒短视频、带背景音乐）分享接口不返回视频地址：解析这类图文时会额外用无头浏览器打开一次 `/note/{id}` 页面补抓这段视频，挂到第一张图的实况上（可下载 MP4），因此比普通图文多花约 5～7 秒；静态图文没有这段视频，结果仍是普通图片。多图实况暂只补第一张。
7. 仅供个人学习与备份，版权归原作者所有；请勿用于二次搬运或商用。

## 素材说明

- 内置示例的实况 / 视频片段直接引用 MDN 的 CC0 示例短片（`interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4`，公有领域），离线时示例视频下载会失败，其它功能不受影响。
- 示例图片 / 头像：服务端即时生成 SVG，无第三方图片素材。
- 界面里的昵称、文案、账号均为虚构示例。

## 开源协议

[MIT](./LICENSE) © 2026 tuxi-parser contributors
