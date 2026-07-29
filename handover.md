# inbox-fetcher 交接文档（handover）

> 活的交接快照，让新会话 30 秒上手。改动后更新对应段、删过时的，保持当前。

## 1. 基础信息

- **是什么**：一个小工具——直接**收取 mail.com、微软(Outlook/Hotmail/Live)、谷歌(Gmail)三类邮箱的全部来信**，统一成一致的消息结构返回。用户不必再分别登三个网页邮箱。
- **技术栈**：Node.js（对齐同组 `mail-apppassword-imap`）。IMAP 走 `imapflow` 或 `node-imap`+`mailparser`（负责 agent 定，选型写进本段）。微软/谷歌可能要 OAuth2(XOAUTH2)。
- **这个 agent 负责**：从零实现这个收件工具本身。
- **部署在哪**：暂无（本地开发阶段）。跑法见 README「Quick start」。
- **仓库**：`liang-senbei/inbox-fetcher`（**公开仓**）。

## 2. 进度

- **已完成**：项目脚手架（README/handover/TROUBLESHOOTING/.gitignore/.env.example/package.json）+ 公开 GitHub 仓 + 首次提交。组长(cc-remote-dev-station)搭好。
- **进行中**：无。
- **待办（负责 agent 从这里开工）**：
  1. 定型 IMAP 客户端选型（建议 `imapflow`），装依赖。
  2. 抽象一个 provider 接口：`connect() / listFolders() / fetchAll(folder) / fetchSince(date)`；三家各出一个实现（mail.com / microsoft / gmail）。
  3. **认证两条路都要**：① 密码/应用专用密码（mail.com、Gmail 应用密码、部分 Outlook）；② OAuth2/XOAUTH2（微软租户禁了基础认证时、以及 Gmail OAuth）。凭据从 `.env` 读。
  4. 消息归一化：`{from,to,subject,date,text,html,attachments}`，三家输出同一形状。
  5. 大邮箱要分页/流式，别一次性全load进内存。
  6. 一个 CLI 入口（`npm start`）：选账号 → 拉全部 → 打印/导出。
  7. 每家连通性各写一个冒烟测试（用 `.env` 里的真号，本地跑，不进仓）。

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
