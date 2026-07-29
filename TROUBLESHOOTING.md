# TROUBLESHOOTING

> 构建中踩的坑，防以后重犯。每条 = 症状 → 根因 → 修法/怎么避开。**只增不删**（历史账）。

## 认证类（大概率最先撞的坑）

- **症状**：Gmail IMAP 登录报 `[AUTHENTICATIONFAILED] Invalid credentials`。
  **根因**：Google 早已关闭「低安全性应用」的明文密码登录；普通账号密码连 IMAP 必失败。
  **修法**：账号开 2FA → 生成 16 位**应用专用密码**填 `GMAIL_APP_PASSWORD`；或走 OAuth2/XOAUTH2。

- **症状**：Outlook/Office365 IMAP 登录失败或提示 basic auth 被禁。
  **根因**：微软在多数租户上**关掉了 IMAP 基础认证**，只认 OAuth2(XOAUTH2)。
  **修法**：走 `MS_OAUTH_*` 那条 OAuth2 路；消费级 Outlook.com 若还允许应用密码，可先用 `MS_PASS`。

（后续踩到新坑往下追加。）
