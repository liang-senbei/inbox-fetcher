# inbox-fetcher

[English](README.md) · **中文**

通过 IMAP 收取 **mail.com**、**微软**（Outlook / Hotmail / Live）和 **谷歌**（Gmail）
邮箱的**全部**邮件——**每次请求传入凭据**，以统一的结构返回每一封邮件。参考 `ms.lqqq.cc`
这类服务实现，并额外加了 Gmail 收信。

三种使用方式：

- **桌面应用**（Windows / macOS / Linux）——从
  [Releases](https://github.com/liang-senbei/inbox-fetcher/releases) 下载；一个套在
  在线收信器外面的原生小窗口。
- **HTTP 服务**（`npm run serve`）——在请求里给它一个账号的凭据，它把邮件以 JSON 返回。
  服务端无需任何配置。
- **命令行**（`npm start`）——从本地 `.env` 读固定账号，打印 / 导出。

**已上线：** 在线服务运行于 **https://inbox.omggrow.com**。
**程序化集成**（HTTP API / 命令行 / 库）→ 见 [docs/API.md](docs/API.md)。

## 它做什么

- 通过 **IMAP** 连接（当邮箱不再允许明文密码时走 **OAuth2 / XOAUTH2**），读取收件箱或所有
  文件夹的邮件。
- 无论来自哪家，都把每封邮件归一化成同一个对象——`from`、`to`、`subject`、`date`、
  `text`、`html`、`attachments`。
- 大邮箱逐封流式处理，不会一次性全部加载进内存。

## 支持的类型与所需字段

每种 `email_type` 需要特定的字段才能读取邮箱：

| `email_type` | 必填字段 | 卡片格式（drop-in URL） | IMAP 主机 |
| --- | --- | --- | --- |
| `gmail` | `email` + `app_password`（16 位，需开两步验证；空格自动去除） | `email----app_password` | `imap.gmail.com:993` |
| `ms_imap` | `email` + `password`（基础认证）**或** `email` + `password` + `refresh_token` + `client_id`（OAuth2） | `email----password[----refresh_token----client_id]` | `outlook.office365.com:993` |
| `mail_com` | `email` + `password` | `email----password` | `imap.mail.com:993` |

> **认证须知：** 谷歌要求**应用专用密码**（需开两步验证）或 OAuth2——明文密码一律被拒。
> 微软在 2022 年底已对多数租户禁用 IMAP 基础认证；商业账号「卡」走 **OAuth2**
> （`refresh_token` + `client_id`），个人账号仍可用应用专用密码。mail.com 支持基础认证。
> 实时字段清单随时可查：`GET /api/types`。

## 状态

🟢 **可用——已对真实 IMAP 端点验证。** 三家、两条认证路径（密码 + OAuth2/XOAUTH2）、
归一化、流式、HTTP 服务与命令行均已完成并测试。请求 → 解析 → IMAP/OAuth → 响应 的整条链路
已用真实的 `imap.gmail.com`、`imap.mail.com` 与微软 OAuth 端点端到端验证（含成功收信与
认证拒绝两条路）。

## 桌面应用

一个精简、加固的 Electron 客户端（`desktop/`），在原生窗口里打开在线收信器——收信仍在
服务端进行，所以在任何网络环境下都能用。从
[Releases](https://github.com/liang-senbei/inbox-fetcher/releases) 下载安装包：Windows
`…-Setup.exe` / 免安装 `.exe`，macOS `.dmg`，Linux `.AppImage` / `.deb`。

本地构建（或交给 CI 打全平台——推 `vX.Y.Z` 标签触发
`.github/workflows/desktop-release.yml`）：

```bash
cd desktop
npm install
npm run dist:linux     # 或 dist:win / dist:mac（dmg 只能在 macOS 上打）
```

## HTTP 服务

```bash
npm install
npm run serve            # 监听 http://localhost:8787（用 PORT 覆盖）
```

端点：

| 方法与路径 | 用途 |
| --- | --- |
| `GET /` | 极简网页表单 |
| `GET /health` | 存活检查 |
| `GET /api/types` | 每种 `email_type` 的所需字段（JSON） |
| `GET /api/<email>----<secret>?email_type=<type>` | **drop-in**（兼容 ms.lqqq.cc）收信 |
| `GET` 或 `POST /api/mail` | 干净的 JSON API（POST body 传凭据，不进 URL） |

查询 / body 参数：`folder`（默认 `INBOX`；`all` = 所有文件夹）、`limit`（默认每个文件夹
最新 20 封；`0`/`all` = 不限）、`since`（ISO 日期或 `7d`/`24h`/`30m`）、
`with_attachments=1`（附带 base64 字节）。

```bash
# Gmail —— drop-in 卡片 URL（INBOX 最新 20 封）
curl "http://localhost:8787/api/you@gmail.com----abcdefghijklmnop?email_type=gmail"

# Gmail —— 干净 JSON API（POST；OAuth token / 密钥推荐用它）
curl -X POST http://localhost:8787/api/mail -H 'Content-Type: application/json' \
  -d '{"email_type":"gmail","email":"you@gmail.com","app_password":"abcd efgh ijkl mnop","folder":"all","limit":50}'

# 微软 —— OAuth2（email + password + refresh_token + client_id）
curl -X POST http://localhost:8787/api/mail -H 'Content-Type: application/json' \
  -d '{"email_type":"ms_imap","email":"you@outlook.com","password":"…","refresh_token":"…","client_id":"…"}'

# mail.com
curl "http://localhost:8787/api/you@mail.com----yourpassword?email_type=mail_com"

# 每种类型需要哪些字段？
curl http://localhost:8787/api/types
```

**成功** → `200`：

```json
{ "ok": true, "provider": "gmail", "email": "you@gmail.com", "folder": "INBOX", "count": 12,
  "messages": [
    { "provider": "gmail", "folder": "INBOX", "uid": 42, "messageId": "<…>",
      "from": "Alice <alice@example.com>", "to": "bob@…", "cc": "",
      "subject": "…", "date": "2026-07-28T10:15:00.000Z", "text": "…", "html": "…",
      "attachments": [ { "filename": "note.txt", "contentType": "text/plain", "size": 16 } ] } ] }
```

**错误** → `400` 请求有误（body 含所需字段清单）、`401` 认证失败、`404` 未找到、
`502` 连接错误、`504` 超时：

```json
{ "ok": false, "error": "IMAP login failed for Google Gmail (you@gmail.com): Invalid credentials (Failure)", "hint": "Check credentials / account status for this email_type." }
```

## 命令行（备用，基于 `.env`）

```bash
cp .env.example .env      # 填入一个或多个邮箱的凭据
npm start                 # 收取所有已配置账号的全部文件夹
npm start -- --provider gmail --since 7d
npm start -- --list-folders
npm start -- --json --out mail.jsonl
npm run smoke -- gmail    # 单家连通性冒烟测试（读 .env）
```

| 参数 | 含义 |
| --- | --- |
| `--provider <name>` | `mailcom` \| `microsoft` \| `gmail` \| `all` |
| `--folder <path>` | 只收单个文件夹（默认：所有文件夹） |
| `--since <spec>` | 只收某 ISO 日期或 `7d` / `24h` / `30m` 之后的邮件 |
| `--limit <n>` | 每个文件夹最多收几封 |
| `--list-folders` | 只列出文件夹后退出 |
| `--json` / `--out <file>` | JSONL 打到 stdout / 追加到文件 |
| `--save-attachments <dir>` | 把附件字节写到 `<dir>/<provider>/` |
| `--no-dedupe` | 保留跨文件夹的重复（默认按 Message-ID 去重） |

## 测试

```bash
npm test                 # 离线：归一化 + 凭据解析 两套单测
```

## 配置与安全

HTTP 服务每次请求传凭据，无需任何配置（只有 `PORT`）。命令行读本地 `.env`
（从 [`.env.example`](.env.example) 复制）。**`.env` 已被 git 忽略，绝不可提交**——见
[`.gitignore`](.gitignore)。任何抓取到的邮件或凭据都不会写进仓库。

## 许可

MIT——见 [LICENSE](LICENSE)。
