# inbox-fetcher 交接文档（handover）

> 活的交接快照，让新会话 30 秒上手。改动后更新对应段、删过时的，保持当前。

## 1. 基础信息

- **是什么**（2026-07-29 组长澄清后的真目标）：一个**像 `https://ms.lqqq.cc/` 的按需收信服务**——**按 `email_type` 每次请求传凭据、直接拉邮件、统一 JSON 返回**。支持 mail.com / 微软(Outlook/Hotmail/Live) / 谷歌(Gmail·新增) 三类。不是从 `.env` 读固定账号的 CLI（CLI 仍保留为次要入口）。详见 memory [[inbox-fetcher-scope-and-fields]]。
- **技术栈**：Node.js **v22**（ESM）。**`imapflow`**（IMAP 传输/XOAUTH2/流式）**+ `mailparser`**（RFC822→统一结构含附件）。HTTP 服务用 Node 内置 `http`，OAuth 用内置 `fetch`——**零额外依赖**（仅 imapflow+mailparser）。对齐同组 `mail-apppassword-imap`。
- **这个 agent 负责**：从零实现这个收件服务本身。
- **两种入口**：
  - **HTTP 服务（主）**：`npm install` → `npm run serve`（默认 `:8787`，`PORT` 可改）。端点：`GET /`(网页表单) `GET /health` `GET /api/types`(每种所需字段) `GET /api/<email>----<secret>?email_type=<type>`(复刻 ms.lqqq.cc 的 drop-in) `GET|POST /api/mail`(干净 JSON API，POST body 传凭据不进 URL) `POST /api/check`(**批量验号**：`{email_type,text:"email pw\n..."}` 或 `{accounts:[...]}` → `{total,alive,dead,results[{email,ok,inbox|error}]}`，并发 10、单请求≤200)。旋钮：`folder`(默认 INBOX，`all`=全部)、`limit`(默认 20，`0`/`all`=不限)、`since`(ISO 或 7d/24h/30m)、`with_attachments=1`。**`/api/mail` 返回按时间倒序(newest first)**。
  - **CLI（次）**：① `.env` 模式 `npm start`（读固定账号；`--provider/--folder/--since/--limit/--json/--out/--save-attachments/--list-folders/--no-dedupe`）。② **命令行直取**（不走 .env/不起服务，给外部集成用）：`node src/index.js fetch --type gmail --email x --secret <app_pw> [--folder INBOX|all --limit 20 --since 7d --json]`；微软 OAuth 用 `--refresh-token --client-id`。冒烟 `npm run smoke -- gmail`。
  - **集成文档**：`docs/API.md`（HTTP API + 命令行 + 当库 import 三种，含 curl/Node/Python/Go 示例）——给 n1 之类外部项目调用。
- **部署（线上·公网·开源·无鉴权，2026-07-29 上线）**：
  - **域名（主入口）**：**https://inbox.omggrow.com**（Cloudflare Tunnel + HTTPS；备用裸 IP `http://149.88.68.193:8787`）。
  - **跑在 hk13** = `ecs2366442859`（公网 `149.88.68.193`，ssh 别名 `hk13`，Alibaba ECS，`/root/inbox-fetcher/`）。**为什么必须 hk13**：三家 IMAP 都走 993，**只有 hk13 出站 993 通**——hk14/hk16(64.90.22.236) 出站 993 全被云厂商封、hk15 无解析。所以 serving 只能落 hk13（组长要"挪出 hk13"因 993 限制暂做不到，除非 hk16 serving + SOCKS 中继 hk13 出站，会引入脆弱隧道，未采用）。
  - **两个 systemd 服务**（`Restart=always`，重启/崩溃自动拉起）：`inbox-fetcher.service`（node `src/server.js`，PORT=8787）+ `inbox-fetcher-tunnel.service`（`cloudflared tunnel run --protocol http2`）。管理：`systemctl restart/status inbox-fetcher`、`journalctl -u inbox-fetcher-tunnel -f`。
  - **Cloudflare Tunnel**：tunnel name `inbox-fetcher`，id `cc1c76ba-ddc4-42a4-b995-46b7bb1b256f`，remotely-managed config（ingress `inbox.omggrow.com→http://localhost:8787`），DNS CNAME `inbox`→`<id>.cfargotunnel.com`(proxied)。**关键坑：hk13 出站 QUIC/UDP 7844 被封 → cloudflared 默认 QUIC 连不上（error 1033）→ 必须 `--protocol http2`**（走 TCP）。run token 在 `hk13:/root/.cf-inbox-tunnel-token` + `.env`（root-only 600，**不入库**）。CF API token = 组长给的，见对话/组长处，别写进任何文件。zone=omggrow.com（account `2d4d5549…`）。
  - **更新代码**：本机 `rsync -az --delete --exclude .git --exclude .env --exclude desktop ./ hk13:/root/inbox-fetcher/` → `ssh hk13 systemctl restart inbox-fetcher`。**必须 `--exclude desktop`**（否则会把 electron 的 `desktop/node_modules`+`dist` 几百 MB 推上去把 rsync 卡死）。**别用 `pkill -f server.js` 重启——会匹配到自己的 ssh 命令自杀**（改 systemctl 或按端口 kill）。
  - **无鉴权**（组长定：开源公网无密码）；代码内置可选 Bearer 门（`INBOX_FETCHER_TOKEN` 设了才生效，现未设）。ufw 已 `allow 8787`。
- **测试**：`npm test`（离线：归一化 + 凭据解析两套单测）。
- **仓库**：`liang-senbei/inbox-fetcher`（**公开仓**，已开源推送）。

## 2. 进度

- **已完成（本会话，全部实现 + 联网验证）** `src/` 结构：
  - `account.js` **按需凭据解析**（服务核心）：`email_type` 别名解析、`----` 卡格式解析（含微软 basic-vs-OAuth 按字段自动判定）、query/JSON 参数 → 统一 account 描述；`TYPES` 是「每种所需字段」的唯一真源（`/api/types` 与 README 表都来自它）。
  - `server.js` **HTTP 服务**（Node 内置 http，零依赖）：drop-in URL + 干净 JSON API + 网页表单 + `/api/types` + EADDRINUSE 优雅退出。
  - `imap-provider.js` **通用 IMAP 传输**（三家纯 IMAP，只 host/port/auth 不同）：`connect/listFolders/fetchAll/fetchSince` + 流式 `messages()/streamAll()`（大邮箱逐封，不全量入内存）；auth 失败按 imapflow 的 `authenticationFailed/serverResponseCode` 精确判定为 fatal(→401)。
  - `oauth.js` XOAUTH2 令牌铸造（Google + Microsoft refresh_token grant，内置 fetch）。
  - `normalize.js` mailparser → `{provider,folder,uid,messageId,from,to,cc,subject,date(ISO),text,html,attachments[],addresses}`。
  - `providers/{mailcom,microsoft,gmail}.js`（三家 env 实现，供 CLI）+ `config.js`；`index.js` CLI（选号→流式拉全部→摘要/JSONL/导出/存附件，Message-ID 去重治 Gmail 标签重复）；`env.js`/`util.js`。
- **认证三家两路都通**：Gmail app_password(去空格 basic) / mail.com password(basic) / 微软 password(basic) 或 refresh_token+client_id(OAuth XOAUTH2)。
- **测试全绿**：离线 `npm test`（归一化 + 凭据解析两套单测）；**联网端到端已验**（用假号打真 IMAP，证明整条链路通）：
  - Gmail → 真 imap.gmail.com，假 app_password → **401 `Invalid credentials (Failure)`**（drop-in URL 与 POST 两路都验）。
  - mail.com → 真 imap.mail.com，假密码 → **401 `authentication failed`**（basic 可达）。
  - 微软 OAuth → 真 login.microsoftonline.com，假 refresh_token → MS 返 `AADSTS9002313` → **401**（令牌铸造代码确实在跟微软对话）。
- **成功拉真信已验 ✅**：[[cc-mail-apppassword]] 给的一个 alive Gmail 测试号，经**公网 hk13 端点** `POST /api/mail`（INBOX + folder=all）真拉到信（200，含附件识别）。三家链路 + Gmail 成功路全通。（测试号具体值不入库，见 [[cc-mail-apppassword]] 的 mail-credentials.json）
- **UI 功能全清单 ✅**（`src/index.html`，server 从文件读，非内联；桌面 app 瘦客户端自动获得）：
  - Threads/Telegram 风格；**中英文切换**(中/EN，localStorage 记忆)；明暗主题切换。
  - **收件**：分段类型选择器、卡密一键解析(粘贴 `email----secret...` → 按邮箱域名自动判类型+拆字段填表)、示例 hover 提示、**最近 3 个邮箱记忆**(localStorage，**只存邮箱+类型不存密码**)、渐变头像消息流。
  - **点邮件看详情**：右侧滑入阅读面板，HTML 正文放 **sandbox iframe**(禁脚本防 XSS)，纯文本回退，附件 chips。数据来自列表请求(含 text/html)，点击零延迟。
  - **批量验号 tab**：三类型(gmail/outlook/mail.com)、粘贴多行、**客户端每 50 个自动分批**(绕 200 上限)、**进度条+实时行**、**导出可用/失效为 TXT/CSV**。
  - 认证失败(401/Invalid credentials)显示中英文友好提示(2FA/应用密码/封号)。
- **邮件排序 ✅**：`/api/mail` 按 date 降序(newest first)返回，UI/API 一致(IMAP 原始是序号升序=旧在前，已修)。
- **命令行直取 + 集成文档 ✅**：`node src/index.js fetch --type --email --secret ...`(不走 .env/不起服务)；`docs/API.md`(HTTP/CLI/库 三种接入 + curl/Node/Python/Go 示例)。
- **已上线 ✅**：**https://inbox.omggrow.com**（Cloudflare Tunnel + HTTPS，systemd 持久化，见 §1 部署）。
- **桌面 app 已做 ✅**（组长定：把 inbox-fetcher 打成桌面 app）：`desktop/` = 轻客户端 Electron（`contextIsolation/sandbox/nodeIntegration:false`，只 loadURL 首方 https，外链走系统浏览器）——**故意做成瘦客户端**：收信在服务端(hk13)做，用户本机网络封 993 也不影响。图标 `desktop/build/icon.png`（组长给的图，从 dfhz 取的，转 1024² png，electron-builder 生成各平台图标）。版本号 `desktop/package.json` `version`，窗口标题显示 `v1.0.0`。构建：`cd desktop && npm i && npm run dist:linux|dist:win|dist:mac`（**dmg 只能在 mac 上打**）。**多平台发布 = GitHub Actions**（`.github/workflows/desktop-release.yml`，push `v*` tag 触发，在 ubuntu/windows/macos 三 runner 上打 exe/dmg/AppImage+deb → GitHub Releases）。已推 `v1.0.0` tag 触发首发。本地已验 Linux AppImage(104M) 打出 + 启动不崩。
- **待办**：
  1. 视需要：`temp_api` 临时邮箱类型、超大邮箱增量游标(last-UID)、附件落盘规整、公网加限流、桌面 app 改自包含（本机跑 server，需本机 993 通）。

## 3. 读写信息在哪

- **`.env`**（凭据，**只读、gitignore、绝不入库**）：三家的用户名/密码/应用密码/OAuth client&refresh token。模板见 `.env.example`。
- **`.gitignore`**：已把 `.env` / `credentials*.json` / `token*.json` / `accounts*.json` / 附件下载目录全挡在库外——**公开仓，任何真实邮箱凭据/来信内容都不许提交**。
- 抓下来的邮件正文/附件如需落盘，落 gitignore 的 `mail-dump/` 或 `attachments/`，别进库。

## 4. GitHub 耦合

- **对应仓**：`liang-senbei/inbox-fetcher`（公开）。
- **同组可复用**：`browser/mail-apppassword-imap`（同样 Node + IMAP + 应用专用密码，已趟过 mail.com/Gmail 的 app-password 收信）——先看它的 README/TROUBLESHOOTING，别重复踩坑。`browser/gmail_account_saver`、`browser/google_email_security` 也在同组。
- 不依赖 remote-dev-station 代码；组长仅作协调。

## 5. 安全红线（公开仓，务必守）

- **绝不提交**：真实邮箱地址+密码、应用专用密码、OAuth token、抓下来的任何邮件内容/附件。提交前 `git status` + `git diff --cached --name-only` 自查。
- 凭据一律 `.env`（gitignore）；文档/示例里只写占位符（如 `you@gmail.com`）。
- 有疑问用 `hub ask cc-remote-dev-station "…"` 问组长。
