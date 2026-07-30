# inbox-fetcher — 取件 API / CLI 集成指南

面向程序化调用（如 n1）。三种接入方式：**HTTP API**、**命令行直取**、**当库 import**。

- 线上服务：`https://inbox.omggrow.com`
- 自建：`npm run serve`（默认 `http://localhost:8787`，`PORT` 可改）

---

## 一、HTTP API（推荐，任何语言都能调）

### 端点

| 方法 & 路径 | 用途 |
| --- | --- |
| `GET /api/types` | 每种 `email_type` 需要哪些字段（JSON） |
| `POST /api/mail` | **推荐**：JSON body 传凭据，收件返回 JSON |
| `GET /api/mail?...` | 同上，参数走 query（凭据会进 URL，慎用） |
| `GET /api/<email>----<secret>?email_type=<type>` | drop-in（兼容 ms.lqqq.cc）；secret 含 `/` 时请改用 POST |
| `GET /health` | 存活检查 |

### 字段（`email_type`）

| `email_type` | 必填 | 说明 |
| --- | --- | --- |
| `gmail` | `email` + `app_password` | 16 位应用专用密码，需开两步验证；空格自动去除 |
| `ms_imap` | `email` + `password` **或** `email`+`password`+`refresh_token`+`client_id` | 微软多数租户禁基础认证 → 用 OAuth2 |
| `mail_com` | `email` + `password` | 基础认证 |

### 可选参数（query 或 body）

- `folder`：默认 `INBOX`，`all` = 所有文件夹（跨文件夹按 Message-ID 去重）
- `limit`：默认每文件夹最新 20 封；`0` / `all` = 不限
- `since`：ISO 日期或相对 `7d` / `24h` / `30m`
- `with_attachments=1`：附件带 base64 字节（默认只给元数据）

### 返回

成功 `200`：

```json
{
  "ok": true,
  "provider": "gmail",
  "email": "x@gmail.com",
  "folder": "INBOX",
  "count": 12,
  "messages": [
    {
      "provider": "gmail", "folder": "INBOX", "uid": 42,
      "messageId": "<...>",
      "from": "Alice <alice@example.com>", "to": "...", "cc": "",
      "subject": "...", "date": "2026-07-28T10:15:00.000Z",
      "text": "...", "html": "...",
      "attachments": [ { "filename": "note.txt", "contentType": "text/plain", "size": 16 } ]
    }
  ]
}
```

失败：`400` 字段不全（body 附所需字段）、`401` 认证被拒（账号/应用密码无效或被封）、`404`、`502` 连接失败、`504` 超时。

```json
{ "ok": false, "error": "IMAP login failed for Google Gmail (x@gmail.com): Invalid credentials (Failure)", "hint": "..." }
```

### 调用示例

**curl**

```bash
curl -X POST https://inbox.omggrow.com/api/mail \
  -H 'Content-Type: application/json' \
  -d '{"email_type":"gmail","email":"x@gmail.com","app_password":"abcd efgh ijkl mnop","folder":"INBOX","limit":20}'
```

**Node.js（内置 fetch，Node 18+）**

```js
const res = await fetch('https://inbox.omggrow.com/api/mail', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email_type: 'gmail', email: 'x@gmail.com', app_password: 'abcd efgh ijkl mnop',
    folder: 'INBOX', limit: 20,
  }),
});
const data = await res.json();
if (!data.ok) throw new Error(data.error);
for (const m of data.messages) console.log(m.date, m.from, m.subject);
```

**Python（requests）**

```python
import requests
r = requests.post("https://inbox.omggrow.com/api/mail", json={
    "email_type": "gmail", "email": "x@gmail.com",
    "app_password": "abcd efgh ijkl mnop", "folder": "INBOX", "limit": 20,
}, timeout=60)
data = r.json()
if not data["ok"]:
    raise RuntimeError(data["error"])
for m in data["messages"]:
    print(m["date"], m["from"], m["subject"])
```

**Go**

```go
body, _ := json.Marshal(map[string]any{
    "email_type": "gmail", "email": "x@gmail.com",
    "app_password": "abcd efgh ijkl mnop", "folder": "INBOX", "limit": 20,
})
resp, _ := http.Post("https://inbox.omggrow.com/api/mail", "application/json", bytes.NewReader(body))
defer resp.Body.Close()
// json.Decode(resp.Body) → { ok, messages[...] }
```

**微软 OAuth2 示例**

```bash
curl -X POST https://inbox.omggrow.com/api/mail -H 'Content-Type: application/json' \
  -d '{"email_type":"ms_imap","email":"x@outlook.com","password":"...","refresh_token":"...","client_id":"..."}'
```

---

## 二、命令行直取（不走 .env、不起服务）

```bash
node src/index.js fetch --type gmail --email x@gmail.com --secret <app_password> \
     [--folder INBOX|all] [--limit 20] [--since 7d] [--json]

# 微软 OAuth
node src/index.js fetch --type ms_imap --email x@outlook.com \
     --refresh-token <t> --client-id <id> [--client-secret <s>]
```

- 默认打印单行摘要；`--json` 输出 JSONL（每行一封，便于管道/入库）。
- 退出码：`0` 成功、`1` 连接/认证失败、`2` 参数/字段错误。

管道示例：

```bash
node src/index.js fetch --type gmail --email x@gmail.com --secret <pw> --folder all --limit 0 --json > mail.jsonl
```

---

## 三、当库 import（Node，同进程直接调）

```js
import { accountFromFields } from './src/account.js';
import { ImapProvider } from './src/imap-provider.js';

const account = accountFromFields({ type: 'gmail', email: 'x@gmail.com', password: '<app_password>' });
const p = new ImapProvider(account);
await p.connect();
try {
  for await (const msg of p.messages('INBOX', { limit: 20 })) {
    console.log(msg.subject, msg.from, msg.date);   // 统一结构
  }
} finally {
  await p.disconnect();
}
```

`ImapProvider` 接口：`connect()` / `listFolders()` / `messages(folder,{since,limit})`（流式，大邮箱逐封）/ `fetchAll(folder)` / `fetchSince(date,folder)` / `disconnect()`。
