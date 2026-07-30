# TROUBLESHOOTING

> 构建中踩的坑，防以后重犯。每条 = 症状 → 根因 → 修法/怎么避开。**只增不删**（历史账）。

## 认证类（大概率最先撞的坑）

- **症状**：Gmail IMAP 登录报 `[AUTHENTICATIONFAILED] Invalid credentials`。
  **根因**：Google 早已关闭「低安全性应用」的明文密码登录；普通账号密码连 IMAP 必失败。
  **修法**：账号开 2FA → 生成 16 位**应用专用密码**填 `GMAIL_APP_PASSWORD`；或走 OAuth2/XOAUTH2。

- **症状**：Outlook/Office365 IMAP 登录失败或提示 basic auth 被禁。
  **根因**：微软在多数租户上**关掉了 IMAP 基础认证**，只认 OAuth2(XOAUTH2)。
  **修法**：走 `MS_OAUTH_*` 那条 OAuth2 路；消费级 Outlook.com 若还允许应用密码，可先用 `MS_PASS`。

## 实现类（2026-07-29 首轮搭建时定的坑与对策）

- **症状**：Gmail 拉「全部文件夹」时每封邮件出现多次。
  **根因**：Gmail 每封信在多个 Label 下各显示一次，而每个 Label 是独立 IMAP 文件夹；`[Gmail]/All Mail` 才是每封只含一次（Spam/Trash 除外）。
  **修法**：CLI 默认按 `Message-ID` 跨文件夹去重（`--no-dedupe` 可关）。要「真·全部含垃圾/已删」就遍历全部文件夹 + 去重；只要正文一份可只拉 `[Gmail]/All Mail`。

- **症状**：重度轮询下 Gmail 的 IMAP `SEARCH {since}` 返空（邮件明明在）。
  **根因**：Gmail 对高频 SEARCH 限流（sibling `mail-apppassword-imap` 2026-06 铁证）。
  **修法**：`fetchAll`（无 since）走**按序号** fetch（`1:*` 或 `total-N+1:total`），不碰 SEARCH；`fetchSince` 才用一次性 SEARCH（单次不触发限流，仅重度轮询才会）。

- **症状**：应用专用密码登录失败，密码看着没错。
  **根因**：Google/微软展示 app-password 常带空格（`abcd efgh ijkl mnop`），IMAP 要连续串。
  **修法**：`util.cleanPass` 统一 `replace(/\s+/g,'')`。

- **症状**：`.env.example` 直接 `cp` 成 `.env` 只填了一家，另外两家也被当成已配置去连（撞占位符登录失败）。
  **根因**：占位符值（`you@…` / `your-…`）非空，天真判断会误判为已配置。
  **修法**：`util.isPlaceholder` 过滤 `you@`/`your-` 开头；provider `fromEnv` 占位符视同未配置返回 null。

- **症状**：微软 IMAP OAuth 令牌能拿到但 IMAP 仍拒。
  **根因**：scope 不对——微软 IMAP 必须要 `https://outlook.office365.com/IMAP.AccessAsUser.All`（外加 `offline_access` 才有 refresh_token）。
  **修法**：`oauth.microsoftAccessToken` 写死该 scope；公有/原生客户端不要传 `client_secret`（只机密客户端传）。imapflow 侧用 `auth:{ user, accessToken }`，SASL XOAUTH2 串它自己拼。

- **症状**：某些邮箱 TLS 连接因证书链/主机名不匹配握手失败。
  **根因**：部分 provider 出中间证书/名不符。
  **修法**：`tls:{ rejectUnauthorized:false }`（对齐 sibling）。注意这是放宽校验，够用但不是最严格；如需严格可后续按 provider 收紧。

- **症状**：本项目 `require(...)` 报 `ERR_REQUIRE_ESM` 或 `import` 不认。
  **根因**：本仓是 ESM（`package.json` `"type":"module"`），sibling 是 CommonJS——不能照抄 `require`。
  **修法**：一律 `import`；用 `import.meta.url`+`fileURLToPath` 求目录；Node 18+ 有内置 `fetch`，不必装 axios。

- **症状**：导出 JSON 时文件巨大 / 附件二进制乱入。
  **根因**：归一化后的 `attachments[].content` 是 Buffer（原始字节），直接 `JSON.stringify` 会把字节全序列化进去。
  **修法**：导出/打印前用 `normalize.stripContent(msg)` 去掉 `content`，只留 `filename/contentType/size/contentId`；要落盘用 `--save-attachments <dir>`。

## 服务化类（2026-07-29 建 HTTP 服务时踩的）

- **症状**：IMAP 登录明明被服务器拒（密码错），但代码里 `err.message` 只是 `"Command failed"`，按 message 判断 auth 失败判不出来，误当成可重试的临时错（在服务里错映射成 502 而非 401）。
  **根因**：imapflow 把认证失败的真信号放在 **`err.authenticationFailed===true` / `err.serverResponseCode==='AUTHENTICATIONFAILED'` / `err.responseText`**（如 `Invalid credentials (Failure)`），**不在 `err.message`**（message 恒为 "Command failed"）。
  **修法**：`imap-provider.connect` 的 catch 里综合判 `authenticationFailed || serverResponseCode==='AUTHENTICATIONFAILED' || AUTH_FATAL.test(responseText)`；错误消息取 `responseText` 更可读。实测(假 Gmail 号)：Gmail 回 `Invalid credentials (Failure)`、mail.com 回 `authentication failed`。

- **症状**：`connect()` 失败后进程挂着不退出（`timeout` 才杀掉）。
  **根因**：imapflow `connect()` 抛错后**不会自动关 socket**，留了打开的句柄。
  **修法**：catch 里 `try { client.close(); } catch {}`（`close()` 是立即关，区别于优雅的 `logout()`）。

- **症状**：起服务报 `EADDRINUSE`，或"验证"到的 401 其实来自**别的服务**。
  **根因**：端口被占。我曾把服务起在 `:8800`——但那口被一个**无关 python 服务**占着，curl 打过去得到的 401 根本不是本服务的（差点误判"验证通过"）。Node 默认对 `listen` 的 `error` 不处理会**未捕获异常崩溃**（带一坨栈）。
  **修法**：① `server.on('error')` 捕获 EADDRINUSE，打人话提示换 `PORT` 后 `process.exit(1)`，别裸崩。② 验证前先 `ss -ltn | grep :<port>` 确认口是空的，且先 `curl /health` 确认响应里是本服务（`{"service":"inbox-fetcher"}`）再继续。

- **症状**：drop-in URL `/api/<email>----<secret>?email_type=` 里 secret 含 `/`（如 Google refresh_token `1//0g…`）时路径被拆坏。
  **根因**：`/` 在 URL path 里是分隔符；未编码的 token 会把 pathname 切成多段。
  **修法**：① 路由用**未解码的 `url.pathname`**，只对 `/api/` 后的 blob 单独 `decodeURIComponent` 再按 `----` 切 → 客户端把 secret 百分号编码即可。② **带 token 的 OAuth 一律走 `POST /api/mail`**（JSON body），别塞 URL。

- **症状**：本工作站里前台 `sleep` 命令被拦（Bash 报错/退出码异常）。
  **根因**：harness 禁前台 `sleep`。
  **修法**：等端口就绪别用 `sleep`，改 `for i in $(seq 1 40); do curl -s -o /dev/null host/health && break; done` 轮询。

## 部署类（2026-07-29 上公网时踩的）

- **症状**：服务部署到 hk14 公网,`/health`、`/api/types` 都通,但一 `/api/mail` 拉信就 **504 超时**（本机开发时同样代码秒回）。
  **根因**：**hk14 出站 993(IMAP over SSL) 被云厂商封**。实测 `ssh hk14 'bash -c "echo >/dev/tcp/imap.gmail.com/993"'` → 超时;gmail/mail.com/outlook 993 全 BLOCKED,而出站 443 通、本地 iptables OUTPUT 是 ACCEPT 空表 → 是**云厂商 egress 封邮件端口**（很多 VPS 默认封 25/465/587/993 防垃圾邮件）。
  **修法**：换一台**出站 993 通**的机子。实测 **hk13(149.88.68.193) 出站 993 通** → 部署到 hk13。诊断口诀：`for h in imap.gmail.com imap.mail.com; do timeout 8 bash -c "echo >/dev/tcp/$h/993" && echo OPEN || echo BLOCKED; done`。

- **症状**：服务在 hk13 本地 `curl localhost:8787/health` 通,但外网 `curl 149.88.68.193:8787` → `HTTP 000`(连不上)。
  **根因**：hk13 本地 **ufw active**(policy DROP),只放行了 22/80/443,没放 8787。
  **修法**：`ssh hk13 'ufw allow 8787/tcp'` → 立刻通。⚠ 若是**云安全组**(Alibaba ECS 那种)挡的,ufw 放了也没用,得去云控制台开——先 `ufw allow` 试,不通再看是不是云 SG(hk13 这次是纯 ufw,放了就通)。

- **症状**：`ssh hk14 'pkill -f "src/server.js"; ... node src/server.js &'` 起服务,exit 255,服务没起来,`&` 后的东西全没执行。
  **根因**：**`pkill -f "src/server.js"` 把自己那条 ssh 远程命令给杀了**——远程 shell 的 cmdline 里就含 "src/server.js" 这串,pkill -f 全命令行匹配 → 自杀（sibling TROUBLESHOOTING 早记过"pkill 匹配自身 ssh 自杀"）。
  **修法**：**别用 `pkill -f` 带服务名重启**;**按端口杀**：`PID=$(ss -ltnp|grep :8787|grep -oP 'pid=\K[0-9]+'|head -1); kill $PID`（只匹配监听端口的进程,不碰命令行）。

- **症状**：`ssh host 'setsid node server.js >log 2>&1 & echo ok'` 打印了 ok 但 **ssh 挂住不返回**（我这次卡到 120s 被移到后台）。
  **根因**：ssh 等远程 channel 关闭,后台 daemon 即使重定向了 std流,ssh 有时仍等；`setsid` 分离进程但 ssh 会话本身可能不退。
  **修法**：给启动 ssh 套 **`timeout 12 ssh ...`**——`setsid` 已把 server 脱离,ssh 被 timeout 杀掉不影响 server 继续跑;再用**另一条** ssh 做健康检查。别把 launch 和 health-check 放同一条 ssh。

## 桌面 app / 发布类（2026-07-30 打包 Electron 时踩的）

- **症状**：cloudflared 隧道起不来,日志刷 `failed to dial to edge with quic: timeout: no recent network activity`,`error code 1033`(Cloudflare 找不到 origin)。
  **根因**：cloudflared 默认走 **QUIC(UDP 7844)**,hk13 出站 UDP 7844 被封。
  **修法**：`cloudflared tunnel run --protocol http2`(走 TCP)。systemd unit 里已带。

- **症状**：CI/electron-builder 打 **deb** 失败:`Please specify project homepage / author 'email' / Linux .deb package maintainer`。（AppImage 能过,deb 卡住 → 整个 job 失败）。
  **根因**：fpm 打 deb 要这三样元数据,缺了就报错。
  **修法**：`desktop/package.json` 加 `homepage` + `author:{name,email}`;`electron-builder.yml` 的 `linux.maintainer`。

- **症状**：CI 成功、release 有全部产物,但用户在 Releases 页看不到 / 下载链接 404。
  **根因**：**electron-builder 建的 GitHub Release 默认是 draft(草稿)**,不公开。
  **修法**：`electron-builder.yml` 的 `publish.releaseType: release`(直接公开);或事后 `gh release edit <tag> --draft=false`。

- **症状**：本机(root)`xvfb-run electron .` 启动报 D-Bus 错 / sandbox 拒绝。
  **根因**：root 跑 Electron 要 `--no-sandbox`;headless 无 D-Bus(报错但无害)。
  **修法**：本机冒烟用 `--no-sandbox --disable-gpu`;真机(非 root)不受影响。别据此判 app 坏了。

- **坑**：electron-builder 生成的 Linux 可执行文件名 = package.json 的 **`name`**(`inbox-fetcher-desktop`),不是 `productName`。已用 `executableName: inbox-fetcher` 覆盖。别拿 `productName` 去 find 二进制（会找不到/误匹配 .so）。

## 运营/功能类（2026-07-30 用户实测反馈时定的）

- **症状**：用户在网页填号"取不了邮件"/批量验号大批 ❌，怀疑是 bug。
  **根因**：**不是工具的问题**——是 Gmail 账号本身被 Google 拒登：账号被封/challenge、应用专用密码失效或填错、没开两步验证、或填的是占位符(如 `specificpassword`)。Gmail 回 `Invalid credentials (AUTHENTICATIONFAILED)`。批量买/注册的 Gmail 死亡率高(实测用户给的 37 个 → 32 活 5 死)。
  **判定/修法**：同一服务用**已知活号**(如 [[cc-mail-apppassword]] 的 heanghoch0)能成功收信 → 证明服务正常，问题在账号。让用户换活号(2FA 开 + 重生成 app 密码 + 账号没被封)。诊断可直接 `POST /api/check` 批量验。

- **症状**：邮件列表**旧的在前、新的在后**。
  **根因**：IMAP 按**序号升序**返回(序号小=旧邮件)，没排序就是旧→新。
  **修法**：`server.js fetchMail` 收集后 `sort` by `date` 降序(缺 date 用 uid 兜底) → newest first。

- **症状**：批量验号账号一多，请求超时/被切断(524)。
  **根因**：单个 `/api/check` 请求账号太多 → 耗时超 **Cloudflare 100s 超时**；且服务端设了单请求 ≤200。
  **修法**：**客户端每 50 个自动分批**顺序发(`src/index.html` check-go)，绕开 200 上限也避开 CF 超时；每批快返回 + 实时进度。

- **症状**：担心邮件 HTML 正文里的脚本/追踪像素在页面执行。
  **根因**：邮件 html 直接 `innerHTML` = XSS/隐私风险。
  **修法**：详情面板 html 放 **`<iframe sandbox>`**(不加 `allow-scripts`/`allow-same-origin`) + `srcdoc`，脚本跑不了也碰不到父页面；纯文本回退 `<pre>`。

- **症状**：微软号批量验号大批失败(即使密码对)。
  **根因**：微软多数租户**禁了 IMAP basic auth** → `email----password` 登不进。
  **修法**：微软要用 **OAuth 卡**(`email----password----refresh_token----client_id`)才验得过；纯 basic 大概率 dead，这是微软限制非工具问题。

（后续踩到新坑往下追加。）
