# WeRSS Stale Account Diagnosis Report

**Generated**: 2026-05-07 02:45 UTC+8  
**Server**: http://150.158.112.193:8001  
**API Version**: /api/v1/wx, Core v1.5.2, Docker 1.0.20260417.2145

---

## 1. Authentication

Logged in via `POST /api/v1/wx/auth/login` with `username=admin&password=admin@123` (OAuth2 password grant). Received a JWT bearer token with `expires_in=259200` (3 days). Config shows `token_expire_minutes=4320`.

## 2. Account Overview

| Metric | Value |
|--------|-------|
| Total accounts | 155 |
| Active (status=1) | 155 |
| API token expiry | 259200s (3 days) from login |

## 3. Staleness Distribution

All 155 accounts have a `sync_time` (Unix timestamp). Distribution relative to current time (2026-05-07 02:44):

| Last Synced | Count | Percentage |
|-------------|-------|------------|
| < 1 day ago | 110 | 71.0% |
| 1-3 days ago | 1 | 0.6% |
| 3-7 days ago | 9 | 5.8% |
| 7-12 days ago | 27 | 17.4% |
| 12+ days ago | 8 | 5.2% |
| **Total stale (>1 day)** | **45** | **29.0%** |

## 4. Top 5 Most Stale Accounts (Refreshed)

These 5 accounts were identified as the most stale and have been manually refreshed:

| # | Account Name | MP ID | Last Sync (UTC+8) | Days Stale | Refresh Result |
|---|-------------|-------|-------------------|------------|----------------|
| 1 | 水墨书声 | MP_WXS_3624872895 | 2026-04-25 00:22:08 | 12.1 | Success, 0 new articles |
| 2 | 理想星环OS | MP_WXS_3990317195 | 2026-04-25 00:46:08 | 12.1 | Success, 0 new articles |
| 3 | 芯迹笔谈 | MP_WXS_3191196399 | 2026-04-25 01:22:09 | 12.1 | Success, 0 new articles |
| 4 | AUTO世代 | MP_WXS_3930346186 | 2026-04-25 01:33:48 | 12.0 | Success, 0 new articles |
| 5 | 水轻言 | MP_WXS_3230145660 | 2026-04-25 02:08:11 | 12.0 | Success, 0 new articles |

**Refresh API used**: `GET /api/v1/wx/mps/update/{mp_id}` with Bearer token auth.  
All 5 returned `{"code":0,"message":"success"}` with `list:[]` (no new articles found).

### Additional accounts that are also very stale (12+ days):

| Account Name | MP ID | Last Sync | Days Stale |
|-------------|-------|-----------|------------|
| 一名汽车电子硬件工程师 | MP_WXS_3526704248 | 2026-04-25 02:24 | 12.0 |
| Autosar智能座舱 | MP_WXS_3275176131 | 2026-04-25 02:27 | 12.0 |
| 嵌入式实战派 | MP_WXS_3700141924 | 2026-04-25 02:38 | 12.0 |
| Cyberloafer | MP_WXS_3990088568 | 2026-04-25 02:51 | 12.0 |

## 5. Manual Refresh Trigger Calls

```
GET /api/v1/wx/mps/update/MP_WXS_3624872895  -> 200, code=0, time_span=1045503s
GET /api/v1/wx/mps/update/MP_WXS_3990317195  -> 200, code=0, time_span=1044065s
GET /api/v1/wx/mps/update/MP_WXS_3191196399  -> 200, code=0, time_span=1041906s
GET /api/v1/wx/mps/update/MP_WXS_3930346186  -> 200, code=0, time_span=1041209s
GET /api/v1/wx/mps/update/MP_WXS_3230145660  -> 200, code=0, time_span=1039149s
```

All returned `time_span` values ~1M seconds (~12 days), confirming the gap.

## 6. Scheduler & Task Queue Status

| Component | Status |
|-----------|--------|
| Scheduler | Running |
| Cron expression | `0 */6 * * *` (every 6 hours, at :00) |
| Next run | 2026-05-07 06:00:00 UTC+8 |
| Main queue | Running, 0 pending tasks |
| Content queue | Running, 0 pending tasks |
| Environment exceptions (today) | 0 |

**Observation**: The single cron job fires every 6 hours and triggers a full account refresh cycle. However, the task history (last 100 entries) only shows 10 unique account names being repeatedly refreshed in the cycle. The stale accounts do NOT appear in the recent task history, suggesting they may have been skipped or their turn in the queue was never reached.

## 7. WeChat Scan Session Expiry

| Field | Value |
|-------|-------|
| Login status | `login: true` |
| WeChat token | `1087989120` |
| **Expiry timestamp** | **1778417761** |
| **Expiry time (UTC+8)** | **2026-05-10 20:56:01** |
| Remaining seconds | ~345,597 (about **4.0 days**) |
| Current timestamp | 1778093279 |
| Active QR code | No (session is already active) |

The WeChat scanning session (cookie-based) will expire on **2026-05-10 20:56:01**. After this point:
- The scheduled refresh tasks will fail due to invalid WeChat credentials.
- A new QR code scan will be required (via the frontend or `GET /api/v1/wx/auth/qr/code` + `GET /api/v1/wx/auth/qr/status` polling).
- The JWT API token (3-day expiry) is separate and will not auto-renew unless the `/api/v1/wx/auth/refresh` endpoint is called.

## 8. Conclusions & Recommendations

### Root cause of stale accounts
The automatic refresh cycle (every 6 hours) processes accounts sequentially. For reasons yet unclear, approximately 45 accounts (29%) are being skipped in this cycle. The 5 most stale accounts have not been refreshed in 12 days. All 5 were manually refreshed successfully.

### Recommended actions
1. **Monitor after next cron run** (2026-05-07 06:00) to verify the freshly-triggered refreshes are picked up and the stale accounts are now in rotation.
2. **Re-scan WeChat QR code before 2026-05-10 20:56** to avoid service interruption. The session expiry will cause ALL refresh tasks to fail.
3. **Consider investigating** why the queue skips certain accounts. The env-exception stats show 0 errors, but the history only covers 10 unique accounts out of 155. This could be a queue ordering issue or a bug in the refresh dispatching logic.

### API endpoints used
| Endpoint | Purpose |
|----------|---------|
| `POST /api/v1/wx/auth/login` | Authentication |
| `GET /api/v1/wx/mps?limit=100` | List accounts (2 pages) |
| `GET /api/v1/wx/mps/{mp_id}` | Get account detail (sync_time) |
| `GET /api/v1/wx/mps/update/{mp_id}` | Trigger manual refresh |
| `GET /api/v1/wx/sys/info` | System info (includes wx expiry) |
| `GET /api/v1/wx/auth/qr/status` | QR session status |
| `GET /api/v1/wx/task-queue/status` | Queue health |
| `GET /api/v1/wx/task-queue/scheduler/status` | Scheduler status |
| `GET /api/v1/wx/task-queue/scheduler/jobs` | Cron job list |
| `GET /api/v1/wx/task-queue/history` | Task execution history |
| `GET /api/v1/wx/env-exception/stats` | Error stats |
| `GET /api/v1/wx/configs` | System configuration |
| `GET /api/v1/wx/sys/resources` | System resources |
