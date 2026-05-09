# WeRSS 微信公众号文章批量导出到本地 Markdown 操作指南

## 概述

利用 WeRSS 平台的 API 接口 + Edge 浏览器 + 易微信插件，分两阶段将公众号文章批量下载为本地 Markdown 文件并打包图片。

- **WeRSS 服务器:** `http://150.158.112.193:8001`（已部署在远程，无需本地搭建）
- **登录账号:** `admin` / `admin@123`
- **总公众号数:** 155 个 | **文章数:** ~27,814 篇

---

## 前置条件

| 软件 | 说明 |
|------|------|
| Node.js v18+ | 运行采集和导出脚本 |
| Edge 浏览器 | Windows 自带 |
| 易微信插件 | Edge 扩展商店搜索 "易微信-微信文章助手"（扩展 ID: `edchcoldflaiflbigbbfjhbkjnbahabp`） |
| Playwright | `npm install playwright` 安装 |
| 网络连接 | 能访问 `150.158.112.193:8001`（WeRSS 服务端）和 `mp.weixin.qq.com`（微信文章页面） |

---

## 目录结构（建议）

```
wx_export/
├── collect_via_api.js       # 智能采集脚本
├── export_batch.js          # Playwright 批量导出脚本
├── export_config.json       # 文章配置 + 导出进度（自动生成）
└── exports/
    └── 人民日报/
        ├── 文章1.md
        ├── 文章1_with_images.zip
        ├── 文章2.md
        └── 文章2_with_images.zip
```

---

## 两阶段工作流

```
第一阶段: 智能采集 (collect_via_api.js)
  ── 通过 WeRSS API 获取文章列表
  ── 支持按公众号、时间范围、原创/转载筛选
  ── 生成 export_config.json（含导出进度标记）

第二阶段: 批量导出 (export_batch.js)
  ── 使用 Playwright 启动 Edge，配合易微信插件
  ── 逐篇打开文章页面，导出为 Markdown + 图片 ZIP
  ── 跳过已导出的文章，支持断点续传
```

---

## 第一阶段：智能采集

### 创建 `collect_via_api.js`

在你的工作目录（如 `wx_export/`）下新建 `collect_via_api.js` 文件，粘贴以下完整代码：

```javascript
// collect_via_api.js
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const BASE_URL = 'http://150.158.112.193:8001';
const USERNAME = 'admin';
const PASSWORD = 'admin@123';
const CONFIG_FILE = 'export_config.json';
const PAGE_SIZE = 100;

function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const options = {
      hostname: u.hostname, port: u.port,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: opts.headers || {},
      timeout: 30000,
    };
    const req = mod.request(options, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve(data); }
      });
    });
    req.on('error', reject);
    req.on('timeout', function () { this.destroy(); reject(new Error('timeout')); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { all: false, top: null, sample: null, mp: [], exclude: [],
    start: null, end: null, originalOnly: false, noRepost: false, interactive: false };
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--all': opts.all = true; break;
      case '--top': opts.top = parseInt(args[++i], 10); break;
      case '--sample': opts.sample = args[++i]; break;
      case '--mp': opts.mp = args[++i].split(',').map(s => s.trim()).filter(Boolean); break;
      case '--exclude': opts.exclude = args[++i].split(',').map(s => s.trim()).filter(Boolean); break;
      case '--start': opts.start = args[++i]; break;
      case '--end': opts.end = args[++i]; break;
      case '--original-only': opts.originalOnly = true; break;
      case '--no-repost': opts.noRepost = true; break;
      case '--interactive': opts.interactive = true; break;
    }
  }
  if (opts.start) opts.startUnix = Math.floor(new Date(opts.start + 'T00:00:00+08:00').getTime() / 1000);
  if (opts.end) opts.endUnix = Math.floor(new Date(opts.end + 'T23:59:59+08:00').getTime() / 1000);
  if (!opts.all && !opts.top && !opts.sample && opts.mp.length === 0 && !opts.interactive)
    opts.interactive = true;
  return opts;
}

async function login() {
  const body = `username=${encodeURIComponent(USERNAME)}&password=${encodeURIComponent(PASSWORD)}`;
  const resp = await request(`${BASE_URL}/api/v1/wx/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
  });
  const token = resp.data?.access_token || resp.access_token;
  if (!token) throw new Error('登录失败: ' + JSON.stringify(resp));
  return token;
}

async function getAllAccounts(token) {
  const accounts = [];
  for (let offset = 0; offset < 200; offset += 30) {
    const resp = await request(`${BASE_URL}/api/v1/wx/mps?limit=30&offset=${offset}`,
      { headers: { 'Authorization': 'Bearer ' + token } });
    const list = resp.data?.list || [];
    if (list.length === 0) break;
    for (const a of list) {
      accounts.push({ id: a.id || a.mp_id || '', name: a.mp_name || a.name || 'unknown',
        articleCount: a.article_count || 0, syncTime: a.sync_time || 0 });
    }
  }
  return accounts;
}

async function fetchArticlesForAccount(token, mpId, startUnix, endUnix, originalOnly, noRepost) {
  const articles = []; let offset = 0;
  while (true) {
    const resp = await request(
      `${BASE_URL}/api/v1/wx/articles?limit=${PAGE_SIZE}&offset=${offset}&mp_id=${encodeURIComponent(mpId)}`,
      { headers: { 'Authorization': 'Bearer ' + token } });
    const list = resp.data?.list || [];
    if (list.length === 0) break;
    let stoppedEarly = false;
    for (const a of list) {
      const pt = a.publish_time || 0;
      if (endUnix && pt > endUnix) continue;
      if (startUnix && pt < startUnix) { stoppedEarly = true; break; }
      const cs = a.copyright_stat;
      if (originalOnly && cs !== 1) continue;
      if (noRepost && cs === 2) continue;
      articles.push({ title: a.title || 'untitled', url: a.url || a.content_url || '',
        publishTime: pt, copyrightStat: cs, exported: false });
    }
    if (stoppedEarly || list.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return articles;
}

function loadExistingProgress() {
  const map = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try { const old = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      for (const acct of old) { for (const a of acct.articles || []) { if (a.exported && a.url) map[a.url] = true; } }
    } catch (e) {}
  }
  return map;
}

function saveConfig(config) {
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf-8');
  fs.renameSync(tmp, CONFIG_FILE);
}

function ask(rl, q) { return new Promise(resolve => { rl.question(q, a => resolve(a.trim())); }); }

async function interactiveSelect(accounts, opts) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  accounts.sort((a, b) => b.articleCount - a.articleCount);
  const totalArts = accounts.reduce((s, a) => s + a.articleCount, 0);
  console.log(`\n=== 公众号选择 (共 ${accounts.length} 个, ${totalArts.toLocaleString()} 篇文章) ===\n`);
  console.log('  快速选择:\n    [a]  全部公众号\n    [t]  Top 10 (文章最多)\n    [T]  Top 30\n    [1/3] 随机 1/3\n    [1/2] 随机 1/2\n');
  console.log('  手动选择 (输入序号/范围，逗号分隔，如: 0,2,5-8):\n');
  accounts.slice(0, 15).forEach((a, i) => {
    console.log(`    [${String(i).padStart(3)}] ${a.name.substring(0, 30).padEnd(32)} ${String(a.articleCount).padStart(6)} 篇`);
  });
  if (accounts.length > 15) console.log(`    ...  还有 ${accounts.length - 15} 个公众号...`);
  console.log('');
  const ans = await ask(rl, '  输入选择 (q=确认): ');
  let selected = [];
  if (ans === 'a') selected = accounts.slice();
  else if (ans === 't') selected = accounts.slice(0, 10);
  else if (ans === 'T') selected = accounts.slice(0, 30);
  else if (ans === '1/3' || ans === '1/2') {
    const [num, den] = ans.split('/').map(Number);
    selected = [...accounts].sort(() => Math.random() - 0.5).slice(0, Math.ceil(accounts.length * num / den));
  } else if (ans && ans !== 'q') {
    const indices = new Set();
    for (const part of ans.split(',')) {
      const range = part.trim().split('-');
      if (range.length === 2) { for (let j = +range[0]; j <= +range[1]; j++) indices.add(j); }
      else if (!isNaN(+range[0])) indices.add(+range[0]);
    }
    selected = [...indices].filter(i => i >= 0 && i < accounts.length).map(i => accounts[i]);
  }
  console.log('\n  时间过滤 (回车跳过):');
  if (!opts.start) { const s = await ask(rl, '    起始日期 (如 2026-04-01): '); if (s) opts.start = s; }
  if (!opts.end) { const e = await ask(rl, '    截止日期 (如 2026-05-07): '); if (e) opts.end = e; }
  if (opts.start) opts.startUnix = Math.floor(new Date(opts.start + 'T00:00:00+08:00').getTime() / 1000);
  if (opts.end) opts.endUnix = Math.floor(new Date(opts.end + 'T23:59:59+08:00').getTime() / 1000);
  if (!opts.originalOnly && !opts.noRepost) {
    console.log('\n  内容过滤:');
    const orig = await ask(rl, '    仅原创文章? (y/n, 回车=否): ');
    if (orig.toLowerCase() === 'y') opts.originalOnly = true;
    else { const nr = await ask(rl, '    排除转载文章? (y/n, 回车=否): '); if (nr.toLowerCase() === 'y') opts.noRepost = true; }
  }
  rl.close();
  if (selected.length === 0) { console.log('  未选择任何公众号，退出。'); process.exit(0); }
  return { selected, opts };
}

async function main() {
  const opts = parseArgs();
  console.log('登录 WeRSS...');
  const token = await login();
  console.log('获取公众号列表...');
  const accounts = await getAllAccounts(token);
  let targets = [], finalOpts = opts;
  if (opts.interactive || (opts.mp.length === 0 && !opts.all && !opts.top && !opts.sample)) {
    const result = await interactiveSelect(accounts, opts);
    targets = result.selected; finalOpts = result.opts;
  } else if (opts.mp.length > 0) {
    targets = accounts.filter(a => opts.mp.some(m => a.name.includes(m) || (a.id && a.id.includes(m))));
  } else if (opts.exclude.length > 0) {
    targets = accounts.filter(a => !opts.exclude.some(m => a.name.includes(m)));
  } else if (opts.top) {
    accounts.sort((a, b) => b.articleCount - a.articleCount);
    targets = accounts.slice(0, opts.top);
  } else if (opts.sample) {
    const [num, den] = opts.sample.split('/').map(Number);
    targets = [...accounts].sort(() => Math.random() - 0.5).slice(0, Math.ceil(accounts.length * num / den));
  } else { targets = accounts.slice(); }
  if (targets.length === 0) { console.error('没有选中任何公众号。'); process.exit(1); }
  console.log(`\n目标: ${targets.length} 个公众号\n`);
  const exportedMap = loadExistingProgress();
  const config = []; let totalArticles = 0;
  for (let i = 0; i < targets.length; i++) {
    process.stdout.write(`\r  [${i + 1}/${targets.length}] ${targets[i].name.substring(0, 40)}...`);
    const articles = await fetchArticlesForAccount(token, targets[i].id, finalOpts.startUnix, finalOpts.endUnix, finalOpts.originalOnly, finalOpts.noRepost);
    articles.forEach(a => { if (exportedMap[a.url]) a.exported = true; });
    if (articles.length > 0) config.push({ id: targets[i].id, name: targets[i].name, articles });
    totalArticles += articles.length;
  }
  config.sort((a, b) => b.articles.length - a.articles.length);
  saveConfig(config);
  const sanitize = (s) => s.replace(/[\\/:*?"<>|]/g, '_');
  config.forEach(acct => { const dir = path.join('exports', sanitize(acct.name)); if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); });
  const doneCount = config.reduce((s, a) => s + a.articles.filter(art => art.exported).length, 0);
  console.log(`\n\n  公众号: ${config.length} | 文章: ${totalArticles.toLocaleString()} | 待导出: ${(totalArticles - doneCount).toLocaleString()}`);
  console.log(`✅ ${CONFIG_FILE} 已保存\n`);
}
main().catch(err => { console.error('\n❌ 错误:', err.message); process.exit(1); });
```

### 运行采集

打开终端（CMD 或 PowerShell），定位到 `wx_export/` 目录，执行：

```bash
# 交互模式（最推荐初学者使用）
node collect_via_api.js

# 或直接指定公众号名，非交互模式
node collect_via_api.js --mp "人民日报" --original-only

# 组合筛选手动模式
node collect_via_api.js --mp "人民日报" --start 2026-01-01 --original-only
```

常用采集命令示例：

| 用途 | 命令 |
|------|------|
| 人民日报全部文章 | `node collect_via_api.js --mp "人民日报"` |
| 人民日报仅原创 | `node collect_via_api.js --mp "人民日报" --original-only` |
| 人民日报 2026 年原创 | `node collect_via_api.js --mp "人民日报" --start 2026-01-01 --original-only` |
| 增量更新（今天起） | `node collect_via_api.js --mp "人民日报" --start 2026-05-07 --original-only` |
| 交互模式 | `node collect_via_api.js`（回车进入交互选择） |

采集完成后会在当前目录生成 `export_config.json`，包含选中公众号每篇文章的标题、URL、发布时间和导出标记。

---

## 第二阶段：批量导出

### 创建 `export_batch.js`

在 `wx_export/` 目录下新建 `export_batch.js` 文件（需要自行编写或从 WeRSS 项目获取完整代码）。

**核心逻辑说明：**
- 读取 `export_config.json`，获取待导出的文章列表
- 使用 Playwright 启动 Edge 浏览器并加载易微信插件
- 逐篇跳转到 `mp.weixin.qq.com` 文章页面
- 通过易微信插件的 DOM 选择器触发导出：
  - `#export-article` — 侧边栏"导出内容Md"按钮
  - `#export-zip` — 弹窗中"导出带图ZIP"按钮
  - `#export-md-file` — "导出MD (.md)"按钮
  - `#close-md-modal` — 关闭弹窗
- 下载的文件命名格式：`<标题>_with_images.zip`
- 文件保存到 `exports/<公众号名称>/` 目录

### 使用方式

```bash
# 查看列表和进度
node export_batch.js list

# 导出第 0 个公众号的全部文章
node export_batch.js run 0

# 导出全部公众号的全部文章
node export_batch.js run all

# 查看总体进度
node export_batch.js status
```

### 易微信插件相关选择器（版本 2.0.2）

在 `mp.weixin.qq.com` 的文章页面中：

| 功能 | CSS 选择器 | 说明 |
|------|-----------|------|
| 打开导出 | `#export-article` | 侧边栏"导出内容Md" |
| 导出带图 ZIP | `#export-zip` | 弹窗中"导出带图ZIP" |
| 导出 MD 文件 | `#export-md-file` | "导出MD (.md)" |
| 关闭弹窗 | `#close-md-modal` | 关闭导出弹窗 |

下载的文件名为 `<文章标题>_with_images.zip`。

---

## 完整操作步骤（从零开始）

### Step 1: 安装依赖

```bash
# 创建工作目录
mkdir wx_export && cd wx_export

# 初始化 npm 项目
npm init -y

# 安装 Playwright
npm install playwright

# 安装 Edge 浏览器驱动（如果未安装）
npx playwright install msedge
```

### Step 2: 安装易微信插件

1. 打开 Edge 浏览器
2. 进入 Edge 扩展商店（`edge://extensions/`）
3. 搜索 "易微信-微信文章助手"
4. 点击"获取"安装
5. 记下扩展 ID：`edchcoldflaiflbigbbfjhbkjnbahabp`

### Step 3: 创建采集脚本

在 `wx_export/` 下创建 `collect_via_api.js`，粘贴上方提供的完整代码。

### Step 4: 首次全量采集

```bash
node collect_via_api.js --mp "人民日报" --original-only
```

等待执行完成，生成 `export_config.json`。

### Step 5: 创建导出脚本

在 `wx_export/` 下创建 `export_batch.js`（需编写 Playwright 自动化脚本）。

### Step 6: 执行批量导出

```bash
node export_batch.js run 0
```

Playwright 会自动打开 Edge 浏览器窗口，逐篇访问文章，易微信插件会弹窗让您选择导出为 Markdown 并打包图片。

### Step 7: 增量更新

一段时间后，运行增量采集 + 导出：

```bash
# 采集当天新文章
node collect_via_api.js --mp "人民日报" --start 2026-05-07 --original-only

# 只导出新增文章（已有 exported=true 的会跳过）
node export_batch.js run 0
```

---

## 去重机制说明

微信公众号平台为每篇文章标记 `copyright_stat`：

| 值 | 含义 | 脚本参数 |
|----|------|---------|
| `1` | 原创文章 | `--original-only` 仅保留此类 |
| `2` | 转载文章 | `--no-repost` 排除此类 |
| `0` | 未声明 | 默认保留（排除 2 时保留 0 和 1） |

---

## 常见问题

**Q: 采集时登录失败怎么办？**
A: 检查服务器地址 `150.158.112.193:8001` 是否可达。密码中的 `@` 需编码为 `%40`。

**Q: 文章空白没有内容？**
A: 确认 WeRSS 服务端已抓取正文（`has_content=1`）。可在 WeRSS 网页端手动刷新文章，或等待定时刷新任务执行。

**Q: 定时刷新任务是什么？**
A: WeRSS 已配置每 6 小时自动刷新全部 155 个公众号的文章列表（cron: `0 */6 * * *`）。也可手动触发：访问 `http://150.158.112.193:8001` 操作。

**Q: 易微信插件没有弹出导出窗口？**
A: 确认插件已正确安装且启用。检查 Playwright 脚本是否正确加载了扩展。易微信插件需要在 `mp.weixin.qq.com` 域下才能正常工作。

**Q: 下载的文件保存在哪里？**
A: `.md` 文件和 `.zip` 文件保存在 `exports/<公众号名称>/` 目录下。

---

## 参考链接

- **WeRSS 管理后台:** `http://150.158.112.193:8001`
- **易微信扩展 ID:** `edchcoldflaiflbigbbfjhbkjnbahabp`
- **微信扫码会话有效期:** 约 3 天，需在 WeRSS 后台重新扫码续期
