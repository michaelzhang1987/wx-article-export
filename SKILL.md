---
name: wx-article-export
description: WeRSS (we-mp-rss) 微信公众号订阅助手全功能 API 操作。覆盖文章管理、公众号管理、消息任务/定时刷新、任务队列、系统监控、配置管理、RSS订阅源、认证管理、用户管理、导出工具等全部接口。同时支持通过 Edge + 易微信插件批量导出文章为 Markdown + 图片 ZIP。关键词：微信公众号、文章导出、WeRSS、易微信、Markdown、批量下载、mp.weixin.qq.com、消息任务、定时刷新、任务队列、公众号管理。
user-invocable: true
---

# WeRSS 微信公众号订阅助手 — 全功能 API Skill

## 连接信息

| 项目 | 值 |
|------|-----|
| 网站地址 | `http://150.158.112.193:8001` |
| 登录账号 | `admin` |
| 登录密码 | `admin@123` |
| API 基础路径 | `/api/v1/wx` |
| API 文档 | `http://150.158.112.193:8001/api/docs` |
| 公众号总数 | 161 |
| 文章总数 | ~28,677 (含转载) / ~25,229 (排除转载后) |

## 认证

```bash
# 获取 Token（有效期 259200 秒 = 3 天）
TOKEN=$(curl -s -X POST "http://150.158.112.193:8001/api/v1/wx/auth/login" \
  -d "username=admin&password=admin@123" \
  -H "Content-Type: application/x-www-form-urlencoded" | python -c "import sys,json; print(json.load(sys.stdin)['data']['access_token'])")

# 后续请求携带
curl -s "..." -H "Authorization: Bearer $TOKEN"
```

**注意：** 如果 token 过期返回 401，重新登录即可。账号密码永久有效。

---

## 一、文章管理 `/api/v1/wx/articles`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/articles` | 获取文章列表，支持 `?limit=&offset=&mp_id=&status=` |
| POST | `/articles` | 获取文章列表（POST 方式，body 带筛选条件） |
| GET | `/articles/{article_id}` | 获取文章详情 |
| DELETE | `/articles/{article_id}` | 删除文章 |
| POST | `/articles/{article_id}/refresh` | 刷新单篇文章（重新抓取内容） |
| PUT | `/articles/{article_id}/read` | 标记已读/未读 |
| PUT | `/articles/{article_id}/favorite` | 收藏/取消收藏 |
| GET | `/articles/{article_id}/next` | 下一篇文章 |
| GET | `/articles/{article_id}/prev` | 上一篇文章 |
| DELETE | `/articles/clean` | 清理无效文章（MP_ID 不存在于 Feeds） |
| DELETE | `/articles/clean-old` | 清理指定天数前的旧文章 |
| DELETE | `/articles/clean_duplicate_articles` | 清理重复文章 |
| GET | `/articles/refresh/tasks/{task_id}` | 查询文章刷新任务状态 |

---

## 二、公众号管理 `/api/v1/wx/mps`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/mps` | 获取公众号列表 `?limit=&offset=&kw=` |
| POST | `/mps` | 添加公众号 |
| GET | `/mps/{mp_id}` | 获取公众号详情（含 `sync_time`、`article_count`） |
| PUT | `/mps/{mp_id}` | 更新公众号信息 |
| DELETE | `/mps/{mp_id}` | 删除公众号 |
| GET | `/mps/update/{mp_id}` | **刷新公众号文章**（核心）支持 `?start_page=&end_page=` |
| GET | `/mps/search/{kw}` | 搜索公众号 |
| POST | `/mps/by_article` | 通过文章链接获取公众号详情 |
| POST | `/mps/featured/article` | 添加精选文章 |

### 刷新所有公众号

```bash
# 获取所有公众号 ID 并逐个刷新
for offset in 0 30 60 90 120 150; do
  curl -s "http://150.158.112.193:8001/api/v1/wx/mps?limit=30&offset=$offset" \
    -H "Authorization: Bearer $TOKEN" | \
    python -c "import sys,json;[print(a['id']) for a in json.load(sys.stdin)['data']['list']]"
done | while read mp_id; do
  curl -s "http://150.158.112.193:8001/api/v1/wx/mps/update/$mp_id" \
    -H "Authorization: Bearer $TOKEN" > /dev/null
  echo "refreshed $mp_id"
done
```

---

## 三、消息任务（定时刷新）`/api/v1/wx/message_tasks`

**这是实现定时刷新公众号的核心机制。**

### 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/message_tasks` | 消息任务列表 `?limit=&offset=&status=` |
| POST | `/message_tasks` | 创建消息任务 |
| GET | `/message_tasks/{task_id}` | 获取任务详情 |
| PUT | `/message_tasks/{task_id}` | 更新任务 |
| DELETE | `/message_tasks/{task_id}` | 删除任务 |
| GET | `/message_tasks/{task_id}/run` | **手动执行**一次任务 |
| POST | `/message_tasks/message/test/{task_id}` | 测试消息推送 |
| PUT | `/message_tasks/job/fresh` | **重载调度器**（修改任务后必须调用！） |

### 工作原理

```
cron 触发 → add_job() → 遍历 mps_id 中的公众号 → 加入主队列
  → do_job() → WxGather.get_Articles() → 真正抓取微信文章
  → web_hook() → 发送通知（副作用）
```

- `mps_id: "[]"` （空数组）= 覆盖全部 155 个公众号
- `mps_id: '[{"id":"MP_WXS_xxx","name":"xxx"}]'` = 指定特定公众号
- 每个公众号增量检查耗时约 **5-20 秒**
- 全部 155 个完成一轮约 **30 分钟**

### 创建定时刷新任务

```bash
# 创建任务
curl -s -X POST "http://150.158.112.193:8001/api/v1/wx/message_tasks" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "定时刷新全部公众号",
    "message_type": 1,
    "message_template": "{\"msg\":\"refresh\"}",
    "web_hook_url": "http://127.0.0.1:8001/api/v1/wx/sys/article/refresh",
    "mps_id": "[]",
    "cron_exp": "0 */8 * * *",
    "status": 1
  }'

# 重载调度器以生效（必须！）
curl -s -X PUT "http://150.158.112.193:8001/api/v1/wx/message_tasks/job/fresh" \
  -H "Authorization: Bearer $TOKEN"
```

### Cron 表达式参考

| 表达式 | 含义 |
|--------|------|
| `0 */6 * * *` | 每 6 小时（0:00, 6:00, 12:00, 18:00） |
| `0 */8 * * *` | 每 8 小时（0:00, 8:00, 16:00） |
| `0 1 * * *` | 每天凌晨 1:00 |
| `0 2 * * 0` | 每周日凌晨 2:00 |

### 当前已配置的任务

- **ID:** `7ca37bac-846b-40ac-9c1a-267daf40c9a8`
- **Cron:** `0 */6 * * *` （每 6 小时）
- **覆盖:** 全部 155 个公众号
- **Web UI 管理:** `http://150.158.112.193:8001/message-tasks`

### 网页端配置路径

1. 打开 `http://150.158.112.193:8001/message-tasks/add`
2. 填写：任务名称、类型选「WebHook」、消息模板填 `{"msg":"refresh"}`
3. WebHook 地址填 `http://127.0.0.1:8001/api/v1/wx/sys/article/refresh`
4. Cron 表达式选择
5. 公众号：不选 = 全部
6. 状态：启用

---

## 四、任务队列 `/api/v1/wx/task-queue`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/task-queue/status` | 总览 |
| GET | `/task-queue/main/status` | 主队列状态（公众号抓取） |
| GET | `/task-queue/content/status` | 内容补抓队列状态 |
| GET | `/task-queue/history` | 任务执行历史 `?limit=&offset=` |
| GET | `/task-queue/scheduler/jobs` | **查看当前定时任务** |
| GET | `/task-queue/scheduler/status` | 调度器运行状态 |
| POST | `/task-queue/clear` | 清空任务队列 |
| POST | `/task-queue/history/clear` | 清空任务历史 |

### 监控示例

```bash
# 查看主队列（是否有积压）
curl -s "http://150.158.112.193:8001/api/v1/wx/task-queue/main/status" \
  -H "Authorization: Bearer $TOKEN" | python -m json.tool

# 查看定时任务（确认调度器工作正常）
curl -s "http://150.158.112.193:8001/api/v1/wx/task-queue/scheduler/jobs" \
  -H "Authorization: Bearer $TOKEN" | python -m json.tool
```

**Web UI:** `http://150.158.112.193:8001/task-queue`

---

## 五、系统信息 `/api/v1/wx/sys`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/sys/info` | 系统信息（OS、Python 版本、微信 Token 到期时间） |
| GET | `/sys/resources` | 系统资源（CPU、内存、磁盘、进程） |
| GET | `/sys/base_info` | 常规信息 |
| POST | `/sys/article/refresh` | 手动刷新文章统计 |
| GET | `/env-exception/stats` | 环境异常统计 |
| GET | `/env-exception/today` | 今日环境异常 |

### 检查微信 Token 到期时间

```bash
curl -s "http://150.158.112.193:8001/api/v1/wx/sys/info" \
  -H "Authorization: Bearer $TOKEN" | \
  python -c "import sys,json; d=json.load(sys.stdin)['data']['wx']['expiry']; print(f'到期: {d[\"expiry_time\"]} (剩余 {d[\"remaining_seconds\"]/3600:.0f}h)')"
```

**注意：** 微信扫码会话约 3 天过期，需在网页端重新扫码续期。

---

## 六、配置管理 `/api/v1/wx/configs`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/configs` | 所有配置项 |
| POST | `/configs` | 创建配置 |
| GET | `/configs/{config_key}` | 单个配置 |
| PUT | `/configs/{config_key}` | 更新配置 |
| DELETE | `/configs/{config_key}` | 删除配置 |

### 关键配置项

| 配置 Key | 当前值 | 说明 |
|----------|--------|------|
| `server.enable_job` | True | 任务调度是否启用 |
| `server.threads` | 1 | 处理线程数 |
| `interval` | 10 | 抓取间隔（秒） |
| `gather.content_auto_check` | True | 是否自动检查文章内容 |
| `gather.content_auto_interval` | 59 | 内容检查间隔（分钟） |
| `gather.model` | web | 抓取模式 |
| `cascade.enabled` | False | 级联/分布式部署 |
| `rss.page_size` | 500 | RSS 每页数量 |
| `token_expire_minutes` | 4320 | API Token 有效期（3天） |

---

## 七、认证管理 `/api/v1/wx/auth`

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/auth/login` | 账号密码登录 |
| POST | `/auth/logout` | 注销 |
| POST | `/auth/refresh` | 刷新 Token |
| GET | `/auth/verify` | 验证 Token 有效性 |
| POST | `/auth/ak/create` | 创建 Access Key |
| GET | `/auth/ak/list` | Access Key 列表 |
| PUT | `/auth/ak/{ak_id}` | 更新 Access Key |
| DELETE | `/auth/ak/{ak_id}` | 删除 Access Key |
| POST | `/auth/ak/{ak_id}/deactivate` | 停用 Access Key |
| GET | `/auth/qr/code` | 获取登录二维码 |
| GET | `/auth/qr/image` | 获取二维码图片 |
| GET | `/auth/qr/status` | 获取扫码状态 |
| GET | `/auth/qr/over` | 扫码完成 |
| POST | `/auth/switch` | 切换微信账号 |
| POST | `/auth/password/reset` | 重置密码 |

---

## 八、RSS 订阅源（公开，无需认证）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/rss` | RSS 订阅列表（155 个公众号） |
| GET | `/rss/fresh` | 更新并获取 RSS 列表 |
| GET | `/rss/{feed_id}` | 获取指定公众号文章 RSS |
| GET | `/rss/{feed_id}/fresh` | 更新并获取指定公众号文章 |
| GET | `/rss/{feed_id}/api` | 特定 RSS 源详情 |
| GET | `/rss/content/{content_id}` | 缓存的文章内容 |
| GET | `/feed/{feed_id}.{ext}` | 公众号文章源（xml/json/html） |
| GET | `/feed/tag/{tag_id}.{ext}` | 按标签获取文章源 |
| GET | `/feed/search/{kw}/{feed_id}.{ext}` | 搜索公众号文章源 |

---

## 九、标签管理 `/api/v1/wx/tags`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/tags` | 标签列表 |
| POST | `/tags` | 创建标签 |
| GET | `/tags/{tag_id}` | 标签详情 |
| PUT | `/tags/{tag_id}` | 更新标签 |
| DELETE | `/tags/{tag_id}` | 删除标签 |

---

## 十、导出 `/api/v1/wx/export` & `/api/v1/wx/tools`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/export/mps/export` | 导出公众号列表 |
| POST | `/export/mps/import` | 导入公众号列表 |
| GET | `/export/mps/opml` | 导出 OPML |
| GET | `/export/tags` | 导出标签 |
| POST | `/export/tags/import` | 导入标签 |
| POST | `/tools/export/articles` | 导出文章文件 |
| GET | `/tools/export/list` | 导出文件列表 |
| GET | `/tools/export/download` | 下载导出文件 |
| DELETE | `/tools/export/delete` | 删除导出文件 |
| GET | `/tools/image/proxy` | 代理下载远程图片 |
| POST | `/tools/image/crop` | 图片裁剪 |

---

## 十一、其他接口

### 用户管理 `/api/v1/wx/user`
GET/POST/PUT `/user`, GET `/user/list`, PUT `/user/password`, POST `/user/avatar`

### 过滤规则 `/api/v1/wx/filter-rules`
CRUD 过滤规则，用于筛选/过滤公众号文章

### 级联节点 `/api/v1/wx/cascade`
分布式部署节点管理（当前未启用 `cascade.enabled=False`）

### GitHub 更新 `/api/v1/wx/github`
`/github/status`, `/github/update`, `/github/commits`, `/github/branches`, `/github/rollback`

### 代理 `/api/v1/wx/proxy/{path}`
代理转发请求

---

## 十二、批量导出文章（Edge + 易微信插件）

> 在 WeRSS 服务器之外的电脑上运行。使用 Playwright 驱动 Edge 浏览器，通过易微信插件逐篇下载 Markdown + 图片 ZIP。

### 前置条件

| 软件 | 要求 |
|------|------|
| Node.js | v18+ |
| Python | 3.8+ (用于全量采集) |
| Edge 浏览器 | Windows 自带 |
| 易微信插件 | Edge 扩展商店搜索 "易微信-微信文章助手" (v2.0.3) |
| Playwright | `npm install playwright` |

### 两步流程

**Step 1: 全量采集** → `collect_all.py` 遍历所有公众号，按版权过滤，生成 `export_config.json`

**Step 2: 并行导出** → `export_parallel.js` 多页面并行，单浏览器上下文，共享工作队列

---

### Step 1: 全量采集 (`collect_all.py`)

从 WeRSS API 遍历全部公众号的文章列表，按版权过滤，合并已有导出进度。

```bash
python collect_all.py
```

**核心特性：**
- 遍历全部 161 个公众号，分页拉取全部文章
- **版权过滤**: 保留原创 (`copyright_stat=1`) + 未声明 (`0`)，排除转载 (`2`)
- 合并已有 `export_config.json` 中的 `exported` 标记，实现断点续传
- 每 10 个公众号自动保存进度（原子写入 `.tmp` → rename）
- 按文章数降序排列（大号优先导出）
- 输出 `collect_report.txt` 详细统计报告（按梯队排列，含预计导出时间）

**输出文件：**
- `export_config.json` — 公众号+文章配置，每篇文章含 `{title, url, publishTime, copyrightStat, exported, skipReason?}`
- `collect_report.txt` — 全量统计报告

---

### Step 2: 并行导出 (`export_parallel.js`)

**核心架构：单个浏览器上下文 + N 个页面共享一个扁平工作队列。**

与旧版 `export_batch.js`（按公众号分配 worker）不同，`export_parallel.js` 将所有待导出文章混入一个全局队列，N 个页面并发 `.pop()` 取任务。这避免了"大号拖慢整体"的问题——所有 worker 始终有活干。

```bash
node export_parallel.js [并发数，默认4]
node export_parallel.js 10  # 10 个页面并行
```

**关键优化（相比旧版 export_batch.js）：**

| 优化 | 说明 |
|------|------|
| 扁平共享队列 | 所有文章一个队列，worker 用完即取，消除大号瓶颈 |
| 单浏览器上下文 | 所有页面共享一个 `launchPersistentContext`，资源开销大幅降低 |
| 时间戳 profile | `.browser_profile_<timestamp>` 避免重启时 SingletonLock 冲突 |
| 页面加载重试 | `page.goto` 失败自动重试 3 次，间隔 3s |
| networkidle 等待 | `waitUntil: 'networkidle'` 确保插件注入完成 |
| 按钮重试循环 | 导出按钮最多等 10s，ZIP 按钮最多等 5s |
| 原子配置写入 | `saveConfigSync` 带 mutex 锁，先写 `.tmp` 再 rename |
| 下载异常容错 | `dl.path()` 可能因取消而抛异常，全部 try-catch 包裹 |
| 30s 定时保存 | 独立于文章计数的保存机制，防止崩溃丢进度 |
| 每 50 篇进度报告 | 实时显示完成数、失败数、完成百分比 |

**自动检测并跳过以下不可导出文章：**

| 检测特征词 | skipReason | 说明 |
|-----------|------------|------|
| `该内容已被发布者删除` | `deleted` | 文章已被发布者删除 |
| `此文章已被第三方辟谣` / `谣言文章` | `rumour` | 被辟谣的谣言文章 |
| `该内容暂时无法查看` | `temp_unavailable` | 临时不可访问 |
| `根据作者隐私设置，无法查看该内容` | `privacy_restricted` | 隐私限制，无法查看 |

**断点续传：**

```bash
# 如果 Edge 卡死，先杀掉再重启
taskkill /F /IM msedge.exe
rm -rf .browser_profile_*
node export_parallel.js 10  # 自动跳过已 exported 和 skipReason 的文章
```

**查看进度：**

```bash
node -e "const c=JSON.parse(require('fs').readFileSync('export_config.json','utf-8')); let d=0,t=0; for(const a of c){for(const x of a.articles){t++; if(x.exported) d++;}} console.log(d+'/'+t+' ('+(d/t*100).toFixed(1)+'%)');"
```

---

### 易微信插件选择器（版本 2.0.3）

```
mp.weixin.qq.com 文章页面:

侧边栏:        #export-article     → "导出内容Md"
弹窗:          #export-zip         → "导出带图ZIP"
               #export-md-file     → "导出MD (.md)"
               #close-md-modal     → 关闭弹窗

下载文件名: <标题>_with_images.zip
```

插件安装在 Edge 的某个 Profile 的 Extensions 目录下，脚本自动搜索 `Default`, `Profile 1`~`Profile 5`。

---

### 目录结构

```
wx_export/
├── collect_all.py            # 全量采集 (Python, 版权过滤)
├── collect_via_api.js        # API 采集备选 (JS, 支持交互筛选)
├── export_parallel.js        # 多页面并行导出 (推荐)
├── export_batch.js           # 按公众号导出 (旧版，保留)
├── export_config.json        # 公众号+文章配置 (持久状态)
├── collect_report.txt        # 采集统计报告
├── gen_unmatched_repost_report.js  # 转载交叉对比
└── exports/
    └── 公众号名称/
        ├── 文章1_with_images.zip
        └── ...
```

---

## 十三、导出后分析与报告

### 生成文章清单报告

导出完成后，可生成带链接的 HTML 报告用于审计：

- 全部文章状态（已导出/跳过/失败）
- 按公众号分组，含进度条
- 每篇文章可点击直达微信原文
- skipReason 分类标注

### 转载文章交叉对比

比较转载文章 (copyright_stat=2) 的标题是否在已下载的原创/未声明文章中存在：

```bash
node gen_unmatched_repost_report.js
```

输出 `repost_unmatched.html`，包含：
- 转载总数 / 标题匹配 / 标题未匹配 汇总
- 按公众号分组，可折叠、可搜索过滤
- 每篇转载的可点击链接和发布时间

**交叉对比逻辑**：对每篇转载文章的标题做归一化（去空格、小写），先精确匹配全文，再模糊匹配前 60 字符。两次匹配都不命中的归为"未匹配"。

### 检查导出进度

```bash
# 快速查看百分比
node -e "const c=JSON.parse(require('fs').readFileSync('export_config.json','utf-8')); let d=0,t=0; for(const a of c){for(const x of a.articles){t++; if(x.exported) d++;}} console.log(d+'/'+t+' ('+(d/t*100).toFixed(1)+'%)');"

# 查看各 skipReason 分布
node -e "const c=JSON.parse(require('fs').readFileSync('export_config.json','utf-8')); let s={}; for(const a of c) for(const x of a.articles) if(x.skipReason) s[x.skipReason]=(s[x.skipReason]||0)+1; console.log(JSON.stringify(s,null,2));"
```

### 导出重试 / 新增文章处理

- `exported: true` → 自动跳过
- `skipReason` → 自动跳过
- 重试：手动编辑 `export_config.json` 将 `exported` 改为 `false`，删除 `skipReason`
- 新增公众号 / 新文章：重新运行 `python collect_all.py` 采集，然后 `node export_parallel.js 10` 导出

---

## 常见操作速查

```bash
TOKEN="$(curl -s -X POST http://150.158.112.193:8001/api/v1/wx/auth/login -d 'username=admin&password=admin@123' -H 'Content-Type: application/x-www-form-urlencoded' | python -c 'import sys,json;print(json.load(sys.stdin)["data"]["access_token"])')"

# 查看调度器
curl -s "http://150.158.112.193:8001/api/v1/wx/task-queue/scheduler/jobs" -H "Authorization: Bearer $TOKEN"

# 查看主队列
curl -s "http://150.158.112.193:8001/api/v1/wx/task-queue/main/status" -H "Authorization: Bearer $TOKEN"

# 查看微信 Token 到期时间
curl -s "http://150.158.112.193:8001/api/v1/wx/sys/info" -H "Authorization: Bearer $TOKEN" | python -c "import sys,json;d=json.load(sys.stdin)['data']['wx']['expiry'];print(d['expiry_time'], f'剩余{d['remaining_seconds']/3600:.0f}h')"

# 查看所有配置
curl -s "http://150.158.112.193:8001/api/v1/wx/configs" -H "Authorization: Bearer $TOKEN"

# 手动执行消息任务
curl -s "http://150.158.112.193:8001/api/v1/wx/message_tasks/7ca37bac-846b-40ac-9c1a-267daf40c9a8/run" -H "Authorization: Bearer $TOKEN"

# 重载调度器
curl -s -X PUT "http://150.158.112.193:8001/api/v1/wx/message_tasks/job/fresh" -H "Authorization: Bearer $TOKEN"

# ── 本地导出 ──

# 全量采集 (Python, 排除转载)
python collect_all.py

# 并行导出 (10 个页面)
node export_parallel.js 10

# 查看导出进度
node -e "const c=JSON.parse(require('fs').readFileSync('export_config.json','utf-8')); let d=0,t=0; for(const a of c){for(const x of a.articles){t++; if(x.exported) d++;}} console.log(d+'/'+t+' ('+(d/t*100).toFixed(1)+'%)');"

# 转载交叉对比
node gen_unmatched_repost_report.js
```
