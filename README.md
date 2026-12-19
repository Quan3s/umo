# umo-claim

Tool claim instance **UMOCloud** (`app.umocloud.com`, h5app v2) + API pool PostgreSQL.

- Đăng ký account mới bằng mail tạm (**Cloudflare Email Worker** của user, fallback **inboxkitten**, rồi **mail.tm**), giải **captcha ảnh bằng OCR** (tesseract).
- Login, gọi `receive-instance` (trial), đọc instance từ `subscribe-page` và lưu pool.
- Nhận instance cho account có sẵn (`email|userId|token`) mà không cần đăng ký lại.
- API + dashboard nhẹ, tích hợp sẵn với repo `autobuy` (`/claim`, `/register`, `/health`).

## Cấu trúc

```
config.json              cấu hình mặc định
umo-claim.mjs            entry CLI (autobuy gọi entry này)
server.mjs               entry API server
src/
  config.mjs             load config.json + merge default, đọc env
  util.mjs               encode kiểu Java, parse account, OTP, validate tên bảng
  logbus.mjs             ring buffer log cho dashboard
  api.mjs                UmoApi: sign, call, captcha OCR, send-code, login, receive-instance
  mailbox.mjs            CloudflareMailbox + InboxKittenBox + MailTmBox
  db.mjs                 UmoPool (PostgreSQL)
  claim.mjs              claimOne / claimExisting
  dashboard.mjs          HTML dashboard
  server.mjs             express API
  cli.mjs                CLI claim
test/                    unit test (node --test)
research/                script browser cũ để điều tra flow (không dùng trong production)
```

## Cài đặt

```bash
cd umo
npm install
# OCR captcha cần tesseract trong PATH
which tesseract
```

`node_modules` của repo này đang symlink sang `/app/vmos/node_modules` trên máy hiện tại.

## Chạy API server

```bash
# cần PostgreSQL nếu muốn dùng pool
export DATABASE_URL="postgres://user:pass@127.0.0.1:5432/umo"
node server.mjs
```

| Endpoint | Việc |
|---|---|
| `GET /` | dashboard (pool + log) |
| `GET /health` | trạng thái pool, proxy, uptime |
| `GET /logs?lines=150` | log gần đây (cần API key) |
| `POST /claim` | claim 1 account mới, hoặc nhận instance cho account có sẵn |
| `POST /share` | tạo share code (hoặc share thẳng cho account nhận) từ account đã claim |
| `GET /register` | lấy account ready cũ nhất khỏi pool, trả `email\|userId\|token` |

Auth: header `x-api-key`, hoặc `?apikey=` / `?token=`. Key lấy từ `API_KEY`/`API_KEYS` (env) hoặc `server.apiKeys` trong config.

```bash
# claim account mới
curl -X POST http://localhost:3001/claim \
  -H 'Content-Type: application/json' -H 'x-api-key: sk-asynctas' \
  -d '{"proxy":"socks5://ip:1080"}'

# nhận instance cho account có sẵn (không reg mới)
curl -X POST http://localhost:3001/claim \
  -H 'Content-Type: application/json' -H 'x-api-key: sk-asynctas' \
  -d '{"account":"email@x.com|62202793|TOKEN"}'

# lấy account ra khỏi pool
curl -H 'x-api-key: sk-asynctas' http://localhost:3003/register
# => email@x.com|62202793|TOKEN

# share máy cho user khác bằng share code (hours bỏ trống = share hết hạn còn lại)
curl -X POST http://localhost:3003/share \
  -H 'Content-Type: application/json' -H 'x-api-key: sk-asynctas' \
  -d '{"account":"email@x.com|62202793|TOKEN","hours":12}'
# => { "ok": true, "shares": [{ "instanceCode": "...", "shareCode": "...", "shareEndTime": "..." }] }

# hoặc share thẳng cho account UMO nhận
curl -X POST http://localhost:3003/share \
  -H 'Content-Type: application/json' -H 'x-api-key: sk-asynctas' \
  -d '{"account":"email@x.com|62202793|TOKEN","receiverAccount":"acct-nhan","hours":12}'
```

`POST /claim` trả record đã claim:

```json
{
  "ok": true,
  "email": "...",
  "userId": "...",
  "token": "...",
  "instanceId": "...",
  "instanceCode": "...",
  "spuName": "...",
  "expiresAt": "2026-...",
  "receive": { "code": 0 }
}
```

## Chạy CLI

```bash
# claim 1 account, ghi accounts.txt
node umo-claim.mjs --count 1 --out accounts.txt

# claim 3 account, lưu PostgreSQL
node umo-claim.mjs --count 3 --pool --database-url "postgres://..."

# dùng proxy
node umo-claim.mjs --count 1 --proxy socks5://ip:1080
```

| Flag | Mặc định | Ý nghĩa |
|---|---|---|
| `--count N` | `1` | số account claim |
| `--out FILE` | `accounts.txt` | file ghi `email\|userId\|token[|instanceCode\|spuName\|expiresAt]` |
| `--pool` / `--no-pool` | off | lưu kết quả vào PostgreSQL (hoặc `UMO_POOL=1`) |
| `--database-url URL` | `DATABASE_URL` | connection string |
| `--table T` | `umo_pool` | tên bảng pool |
| `--proxy P` | `UMO_PROXY` | proxy cho request (fetch thường, curl khi có proxy) |
| `--otp-timeout ms` | `180000` | chờ OTP |
| `--config FILE` | `config.json` | file cấu hình |

## config.json

| Khoá | Ý nghĩa |
|---|---|
| `baseUrl` | API base (`https://app.umocloud.com`) |
| `salt` | salt ký request của app |
| `client.*` | tham số client gửi kèm request (`cid`, `chnl`, `cver`, `clientCode`, `tenantId`…) |
| `captcha.ocr` | bật OCR captcha (tắt để chỉ thử thủ công) |
| `captcha.maxRounds` | số lần refresh captcha trước khi bỏ |
| `captcha.tesseract` / `captcha.psm` | binary OCR và các chế độ thử |
| `mailbox.cloudflareDomain` | domain nhận mail qua Cloudflare Email Worker (ưu tiên nếu có) |
| `mailbox.cloudflareWsUrl` | WebSocket hub worker đẩy mail mới (`wss://.../ws?key=...`) |
| `mailbox.cloudflareMailFiles` | file jsonl logger ghi mail (đọc thêm ngoài WS) |
| `mailbox.inboxkittenApiBase` / `mailbox.inboxkittenDomain` | mail tạm fallback |
| `mailbox.mailtmApiBase` | fallback mail.tm |
| `mailbox.otpPattern` | regex đọc OTP trong mail |
| `mailbox.otpTimeoutMs` | timeout chờ OTP |
| `database.connectionString` / `database.table` | PostgreSQL pool |
| `server.port` / `server.apiKeys` / `server.proxy` | API server |

Env thắng config: `PORT`, `DATABASE_URL`, `API_KEY`/`API_KEYS`, `UMO_PROXY`, `UMO_DB_TABLE`.

## Pool PostgreSQL

Bảng tự tạo (`database.table`, mặc định `umo_pool`):

```sql
CREATE TABLE IF NOT EXISTS umo_pool (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  user_id       TEXT,
  token         TEXT,
  instance_id   TEXT,
  instance_code TEXT,
  spu_name      TEXT,
  expires_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  taken_at      TIMESTAMPTZ,
  status        TEXT DEFAULT 'ready'
);
```

- `/register` lấy account `ready` **cũ nhất** (`ORDER BY created_at ASC`), chưa hết hạn, đánh dấu `taken` rồi trả ra.
- Account hết hạn (`expires_at < NOW()`) bị xoá định kỳ mỗi 10 phút.

## Tích hợp autobuy

Repo `autobuy` gọi:

- `POST /claim` (`CT_UMO_URL`, mặc định `http://127.0.0.1:3003`) body `{ account, proxy }`;
- reg nền: `node umo-claim.mjs --count N --pool --out FILE`;
- `GET /register` để lấy account từ pool.

Vì vậy `umo-claim.mjs` và `server.mjs` ở root chỉ là wrapper mỏng import từ `src/`.

## Test

```bash
npm test              # node --test test/
node --check src/api.mjs
```

Unit test không gọi mạng: sign/encode, parse account, OTP, validate tên bảng, chuẩn hoá record, khởi tạo mailbox/pool.

## Lưu ý

- Captcha là ảnh chữ/số; OCR có thể sai, code sẽ thử nhiều đáp án trên cùng session `cuid` rồi refresh.
- UMO hay chặn IP datacenter → dùng proxy cho claim.
- Mail OTP: ưu tiên domain Cloudflare của user (mail đi qua Email Worker, đọc bằng WebSocket hub hoặc file jsonl); khi bị UMO từ chối thì tự chuyển inboxkitten rồi mail.tm.
- `CloudflareMailbox` mở WS trước khi gửi mã để không lỡ mail, local-part dạng `bmh` + 7 ký tự ngẫu nhiên.
