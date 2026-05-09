# Changelog

## [3.0.0] — 2026-05-10

### 重大变更：多页面并行导出架构 + 全量版权过滤

**新增脚本：**
- `export_parallel.js` — 单浏览器上下文 N 页面并行，扁平共享工作队列
- `collect_all.py` — Python 全量采集，copyright_stat 过滤（保留原创+未声明，排除转载）
- `gen_unmatched_repost_report.js` — 转载文章标题交叉对比，生成 `repost_unmatched.html`

**架构优化（export_parallel.js vs export_batch.js）：**
- 扁平共享队列：所有账号文章混入一个队列，worker 用完即取，消除大号瓶颈
- 单浏览器上下文：所有页面共享 `launchPersistentContext`，资源开销大幅降低
- 时间戳 profile：`.browser_profile_<timestamp>` 避免重启 SignletonLock 冲突
- 页面加载重试：`page.goto` 失败自动重试 3 次
- 按钮重试循环：导出按钮最多等 10s，ZIP 按钮最多等 5s
- 原子配置写入：`saveConfigSync` 带 mutex 锁，`.tmp` → `rename`
- 下载异常容错：`dl.path()` 全部 try-catch 包裹
- 30s 定时保存 + 每 50 篇进度报告

**新增故障自动检测：**
- `deleted` — "该内容已被发布者删除"
- `rumour` — "此文章已被第三方辟谣" / "谣言文章"
- `temp_unavailable` — "该内容暂时无法查看"
- `privacy_restricted` — "根据作者隐私设置，无法查看该内容"

**SKILL.md 变更：**
- 重写 Section 12（批量导出），替换为优化的两步流程
- 新增 Section 13（导出后分析与报告）
- 更新账号数 155→161，文章数统计
- 扩展版本号 2.0.2→2.0.3
- 常见操作速查新增本地导出命令

**评估数据：**
- vs iteration-2 with_skill: token -17.8%, duration -15.7%

---

## [2.0.0] — 2026-05-08

### API 文档完善 + 采集脚本优化

**新增：**
- 消息任务/定时刷新完整文档（Section 3）
- `collect_via_api.js` 新增 `--no-repost` / `--original-only` 版权过滤
- `export_batch.js` 新增 `page.goto` 重试逻辑（3次）
- 按钮等待循环（导出 20 次 × 500ms，ZIP 10 次 × 500ms）
- 已删除文章检测（"该内容已被发布者删除"）

**评估数据：**
- with_skill pass_rate: 1.0, avg_tokens: 39,380, avg_duration: 309s
- vs iteration-1: token -17.8%, duration -15.7%

---

## [1.0.0] — 2026-05-07

### 初始版本

- WeRSS 全部 API 文档（11 个模块）
- 基础采集脚本 `collect_via_api.js` + `collect_urls.js`
- 基础导出脚本 `export_batch.js`（逐号导出 + 并行号）
- 易微信插件选择器文档
- 消息任务定时刷新配置
- 155 个公众号，~27,714 篇文章

**评估数据：**
- with_skill pass_rate: 1.0, avg_tokens: 47,887, avg_duration: 367s
- without_skill pass_rate: 0.75, avg_tokens: 62,437, avg_duration: 568s
