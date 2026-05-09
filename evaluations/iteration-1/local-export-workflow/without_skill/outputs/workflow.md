# 微信公众号文章批量导出为 Markdown + 图片 ZIP 完整工作流程

## 概述

本指南详细说明如何通过 **WeRSS（we-mp-rss）** 服务器收集公众号文章数据，再利用 **Edge 浏览器 + 易微信插件** 批量将文章导出为 Markdown 文件和图片 ZIP 包。整个过程无需手动逐篇操作，全部由脚本自动化完成。

流程分两大阶段：
1. **部署 WeRSS + 采集文章 URL** -- 通过 Docker 部署 WeRSS 服务，扫码授权后自动抓取公众号文章，通过 API 获取全部文章链接列表
2. **Playwright 自动化导出** -- 用脚本控制 Edge 浏览器逐篇打开文章页，调用易微信插件导出 Markdown 和图片

---

## 目录

- [一、整体架构与原理](#一整体架构与原理)
- [二、前置条件与安装](#二前置条件与安装)
- [三、部署 WeRSS 服务](#三部署-werss-服务)
- [四、WeRSS 配置与授权](#四werss-配置与授权)
- [五、所需脚本与文件结构](#五所需脚本与文件结构)
- [六、Step 1: 采集文章 URL](#六step-1-采集文章-url)
- [七、Step 2: 批量导出](#七step-2-批量导出)
- [八、断点续传与进度管理](#八断点续传与进度管理)
- [九、完整操作速查](#九完整操作速查)
- [十、常见问题排查](#十常见问题排查)
- [十一、导出结果与后续使用](#十一导出结果与后续使用)

---

## 一、整体架构与原理

```
┌─────────────────────────────────────────────────────────────┐
│                   你的 Windows 电脑                          │
│                                                             │
│  ┌──────────┐    ┌──────────────────┐    ┌───────────────┐  │
│  │ WeRSS    │    │  Playwright 脚本  │    │ Edge 浏览器   │  │
│  │ (Docker) │───▶│  (Node.js)       │───▶│ + 易微信插件  │  │
│  │ :8001    │    │  collect_via_api  │    │               │  │
│  │          │    │  export_batch     │    │ 打开文章页面  │  │
│  │ 提供     │    │                   │    │ 调用插件导出  │  │
│  │ 文章API  │    │ 控制导出流程      │    │ 下载 MD+ZIP   │  │
│  └──────────┘    └──────────────────┘    └───────┬───────┘  │
│                                                   │          │
│                                                   ▼          │
│                                          ┌────────────────┐  │
│                                          │ exports/       │  │
│                                          │  公众号名称/   │  │
│                                          │   标题.md      │  │
│                                          │   标题.zip     │  │
│                                          └────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

**核心要点：**
- WeRSS 负责抓取公众号文章列表和内容，提供 REST API
- Playwright 脚本负责读取 API 数据并按公众号分组
- Edge + 易微信插件负责将每篇文章的实际页面导出为 Markdown + ZIP 图片包
- 每导出成功一篇即保存进度，支持随时中断恢复

---

## 二、前置条件与安装

### 2.1 软件需求清单

| 软件 | 版本要求 | 说明 |
|------|---------|------|
| Windows 11 | 22H2+ | 你的操作系统 |
| Docker Desktop for Windows | 4.x+ | 运行 WeRSS 容器，需启用 WSL2 后端 |
| Node.js | v18+ | JavaScript 运行时，运行采集和导出脚本 |
| Microsoft Edge | 最新稳定版 | 用于打开微信文章页面 |
| 易微信插件 | v2.0.2+ | Edge 扩展，核心导出工具 |
| Playwright | 最新版 | Node.js 库，控制 Edge 浏览器自动化 |

### 2.2 安装 Node.js

1. 访问 https://nodejs.org 下载 **LTS 版本**（v18 或 v20）
2. 运行安装程序，全部默认选项即可
3. 安装完成后打开 **命令提示符 (cmd)** 或 **PowerShell** 验证：

```powershell
node --version
npm --version
```

应显示版本号如 `v18.20.0` 和 `10.x.x`。

### 2.3 安装 Docker Desktop

1. 访问 https://www.docker.com/products/docker-desktop/ 下载 Docker Desktop for Windows
2. 安装时确保勾选 **"Use WSL 2 instead of Hyper-V"**（如果系统支持）
3. 安装完成后重启电脑
4. 启动 Docker Desktop，等待右下角状态变为绿色 "Engine running"

### 2.4 安装 Edge 浏览器与易微信插件

Edge 浏览器在 Windows 11 中通常已预装。确认后：

1. 打开 Edge 浏览器
2. 点击右上角 **拼图图标**（扩展管理）→ **管理扩展**
3. 或者直接在地址栏输入 `edge://extensions/` 并回车
4. 点击左下角 **"获取 Microsoft Edge 扩展"**
5. 在扩展商店搜索 **"易微信-微信文章助手"** 或 **"易微信"**
6. 找到后点击 **"获取"** 安装
7. 安装完成后，确认扩展工具栏（地址栏右侧）出现易微信图标
   - 图标通常是一个绿色或蓝色的 "易" 字
8. 点击扩展图标，确保已启用

> **插件 ID：** `jkfdkjgocmohclehempadaaakjeonplh`
> 如果搜索不到，可直接访问：`https://microsoftedge.microsoft.com/addons/detail/易微信/jkfdkjgocmohclehempadaaakjeonplh`

### 2.5 安装 Playwright

在项目目录下执行：

```powershell
mkdir wx_export
cd wx_export
npm init -y
npm install playwright
```

随后安装 Edge 浏览器驱动：

```powershell
npx playwright install msedge
```

---

## 三、部署 WeRSS 服务

WeRSS（we-mp-rss）是一个开源的微信公众号 RSS 订阅管理工具，提供 Web 管理界面和 REST API。

### 3.1 Docker 快速部署

打开 **命令提示符** 或 **PowerShell**，执行以下命令启动 WeRSS：

```powershell
docker run -d ^
  --name we-mp-rss ^
  -p 8001:8001 ^
  -v .\werss-data:/app/data ^
  rachelos/we-mp-rss:latest
```

> **注意：** 国内用户如果拉取镜像慢，可以用国内代理镜像：
> ```powershell
> docker run -d --name we-mp-rss -p 8001:8001 -v .\werss-data:/app/data docker.1ms.run/rachelos/we-mp-rss:latest
> ```

或者先拉取再运行：

```powershell
docker pull rachelos/we-mp-rss:latest
docker run -d --name we-mp-rss -p 8001:8001 -v .\werss-data:/app/data rachelos/we-mp-rss:latest
```

### 3.2 验证部署

```powershell
docker ps
```

应看到 `we-mp-rss` 容器处于 `Up` 状态。然后在浏览器访问：

```
http://localhost:8001
```

应显示 WeRSS 的登录页面。

### 3.3 升级 WeRSS

```powershell
docker stop we-mp-rss
docker rm we-mp-rss
docker pull rachelos/we-mp-rss:latest
docker run -d --name we-mp-rss -p 8001:8001 -v .\werss-data:/app/data rachelos/we-mp-rss:latest
```

---

## 四、WeRSS 配置与授权

### 4.1 登录后台

1. 浏览器访问 `http://localhost:8001`
2. 默认账号密码：
   - 用户名：`admin`
   - 密码：`admin@123`
3. 首次登录后会提示修改密码（可选，也可跳过）

### 4.2 微信扫码授权（关键步骤）

WeRSS 需要绑定微信才能采集公众号文章：

1. 登录后进入 **"授权管理"** 或 **"系统设置"** 页面
2. 点击 **"微信扫码授权"**
3. 用手机微信扫描屏幕上出现的二维码
4. 在手机上确认授权
5. 授权成功后，WeRSS 即可代表你采集已关注公众号的文章

> **注意：** 微信扫码授权有效期大约 3 天，过期后需要重新扫码。可以在 WeRSS 中查看 Token 过期时间。

### 4.3 添加公众号订阅

1. 进入 **"公众号管理"** 页面
2. 点击 **"添加订阅"**
3. 在搜索框中输入想订阅的公众号名称（如 `人民日报`）
4. 从搜索结果中选择对应的公众号
5. 添加成功后，WeRSS 会自动开始抓取该公众号的文章

### 4.4 配置定时刷新（可选）

如果需要 WeRSS 自动定期抓取新文章：

1. 进入 **"消息任务"** 页面
2. 点击 **"添加定时任务"**
3. 设置刷新间隔（如每 30 分钟）
4. 选择目标公众号
5. 保存并启用

当 `ENABLE_JOB` 环境变量为 `True` 时（默认值），定时任务会自动执行。

### 4.5 配置 Markdown 导出功能

WeRSS 本身支持 Markdown 导出功能（通过 API），但需要先在环境变量中启用：

在启动 Docker 容器时添加环境变量：

```powershell
docker run -d ^
  --name we-mp-rss ^
  -p 8001:8001 ^
  -v .\werss-data:/app/data ^
  -e EXPORT_MARKDOWN=True ^
  -e EXPORT_MARKDOWN_DIR=./data/markdown ^
  rachelos/we-mp-rss:latest
```

---

## 五、所需脚本与文件结构

### 5.1 整体文件布局

```
wx_export/
├── collect_via_api.js     # API 全量采集脚本（从 WeRSS 获取文章 URL）
├── export_batch.js        # Playwright 批量导出脚本（核心自动化工具）
├── export_config.json     # 公众号+文章配置（自动生成，记录导出进度）
└── exports/               # 导出文件存放目录（自动创建）
    └── 人民日报/
        ├── 文章标题.md
        └── 文章标题_with_images.zip
```

### 5.2 脚本之间的关系

1. **Step 1** 运行 `collect_via_api.js` → 登录 WeRSS API → 拉取全部文章 → 按公众号分组 → 写入 `export_config.json`
2. **Step 2** 运行 `export_batch.js` → 读取 `export_config.json` → 逐篇打开文章 URL → 调用易微信插件导出 → 保存 MD+ZIP → 更新进度标记

---

## 六、Step 1: 采集文章 URL

### 6.1 脚本：collect_via_api.js

此脚本通过 WeRSS 后端 API 登录后拉取所有文章，按公众号分组后保存到配置文件。

在 `wx_export/` 目录下创建文件 `collect_via_api.js`，内容如下：

```javascript
/**
 * collect_via_api.js
 * 
 * 通过 WeRSS API 全量采集文章 URL，按公众号分组并生成 export_config.json。
 * 支持断点续传：已有的 exported 标记会被保留。
 * 
 * 用法: node collect_via_api.js
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

// ============ 配置区域（按需修改） ============

// WeRSS 服务器地址（如果 Docker 跑在本地）
const BASE_URL = 'http://localhost:8001';

// 登录凭据
const USERNAME = 'admin';
const PASSWORD = 'admin@123';

// 分页设置
const PAGE_LIMIT = 100;

// 保存的配置文件路径
const CONFIG_FILE = 'export_config.json';

// ============ HTTP 请求工具 ============

function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const options = {
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: opts.headers || {},
      timeout: 30000,
    };
    const req = mod.request(options, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(data);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', function () {
      this.destroy();
      reject(new Error('请求超时: ' + url));
    });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

// ============ 主流程 ============

async function main() {
  console.log('========================================');
  console.log('  WeRSS 文章 URL 采集工具');
  console.log('========================================\n');

  // ---- Step 1: 登录 ----
  console.log('【Step 1】登录 WeRSS...');
  const loginBody = `username=${encodeURIComponent(USERNAME)}&password=${encodeURIComponent(PASSWORD)}`;
  const loginResp = await request(`${BASE_URL}/api/v1/wx/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: loginBody,
  });

  // 不同版本 API 返回的 token 字段可能不同
  const token = loginResp.data?.access_token || loginResp.access_token;
  if (!token) {
    console.error('登录失败。响应:', JSON.stringify(loginResp, null, 2));
    console.error('请检查 WeRSS 是否运行在 ' + BASE_URL);
    console.error('以及用户名/密码是否正确。');
    process.exit(1);
  }
  console.log('  登录成功，Token 已获取。\n');

  // ---- Step 2: 分页拉取所有文章 ----
  console.log('【Step 2】拉取全部文章列表...');
  let allArticles = [];
  let offset = 0;
  let pageNum = 1;

  while (true) {
    process.stdout.write(
      `  第 ${pageNum} 页 (offset=${offset})  已获取 ${allArticles.length} 篇...\r`
    );

    const resp = await request(
      `${BASE_URL}/api/v1/wx/articles?limit=${PAGE_LIMIT}&offset=${offset}`,
      { headers: { 'Authorization': 'Bearer ' + token } }
    );

    // 解析响应数据（不同版本 API 结构可能不同）
    const list = resp.data?.list || resp.data || resp.list || [];

    if (!Array.isArray(list) || list.length === 0) {
      console.log(`\n  采集完成，共 ${allArticles.length} 篇文章。`);
      break;
    }

    allArticles.push(...list);
    offset += PAGE_LIMIT;
    pageNum++;

    // 如果返回数量小于每页限制，说明已到最后一页
    if (list.length < PAGE_LIMIT) {
      console.log(`\n  采集完成，共 ${allArticles.length} 篇文章。`);
      break;
    }
  }

  // ---- Step 3: 读取已有进度（支持断点续传） ----
  console.log('\n【Step 3】读取已有导出进度...');
  let exportedUrls = new Set();
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      const oldConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      for (const acct of oldConfig) {
        for (const art of acct.articles || []) {
          if (art.exported && art.url) {
            exportedUrls.add(art.url);
          }
        }
      }
      console.log(`  已有 ${exportedUrls.size} 篇已导出标记。`);
    } catch (e) {
      console.log('  读取旧进度文件失败，将重新开始。');
    }
  } else {
    console.log('  未找到已有进度文件，将全新采集。');
  }

  // ---- Step 4: 按公众号分组 ----
  console.log('\n【Step 4】按公众号分组...');
  const groups = {};

  for (const a of allArticles) {
    // 提取文章信息（兼容不同字段名）
    const title = a.title || 'untitled';
    const url = a.url || a.content_url || '';
    const mpName = a.mp_name || a.mp_id || a.mpId || 'unknown';
    const mpId = a.mp_id || a.mpId || '';

    if (!groups[mpName]) {
      groups[mpName] = { id: mpId, name: mpName, articles: [] };
    }

    groups[mpName].articles.push({
      title: title,
      url: url,
      exported: exportedUrls.has(url),
    });
  }

  const config = Object.values(groups)
    .filter(g => g.articles.length > 0)
    .sort((a, b) => b.articles.length - a.articles.length);

  console.log(`  公众号数量: ${config.length}`);
  for (const g of config) {
    const done = g.articles.filter(a => a.exported).length;
    console.log(`    ${g.name}: ${g.articles.length} 篇 (已导出 ${done})`);
  }

  // ---- Step 5: 保存配置文件 ----
  console.log('\n【Step 5】保存配置文件...');
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
  const total = allArticles.length;
  const doneTotal = exportedUrls.size;
  console.log(`  ✅ 配置文件已保存: ${CONFIG_FILE}`);
  console.log(`  总计 ${total} 篇文章，${config.length} 个公众号`);
  console.log(`  已导出 ${doneTotal} 篇，待导出 ${total - doneTotal} 篇`);
  console.log('\n完成！现在可以运行导出脚本了。');
}

main().catch(err => {
  console.error('脚本执行出错:', err);
  process.exit(1);
});
```

### 6.2 运行采集

```powershell
cd wx_export
node collect_via_api.js
```

运行过程：
1. 使用 `admin` / `admin@123` 登录 WeRSS 服务器
2. 从 API 分页拉取所有文章（每页 100 篇）
3. 自动合并已有的导出标记（断点续传）
4. 按公众号名称分组，文章数从多到少排序
5. 输出 `export_config.json`

### 6.3 export_config.json 文件结构

采集完成后生成的文件结构如下：

```json
[
  {
    "id": "MP_WXS_xxx",
    "name": "人民日报",
    "articles": [
      {
        "title": "文章标题",
        "url": "https://mp.weixin.qq.com/s/xxxxx",
        "exported": false
      },
      {
        "title": "另一篇文章",
        "url": "https://mp.weixin.qq.com/s/yyyyy",
        "exported": true
      }
    ]
  },
  {
    "id": "MP_WXS_yyy",
    "name": "央视新闻",
    "articles": [
      ...
    ]
  }
]
```

字段说明：
- 顶级数组每个元素对应一个公众号
- `articles` 数组内每篇文章有 `title`、`url`、`exported` 三个字段
- `exported: true` 表示已导出，再次运行自动跳过
- 重新运行 `collect_via_api.js` 会保留已导出标记

---

## 七、Step 2: 批量导出

### 7.1 准备工作：理解易微信插件 DOM 结构

在微信文章页面（`mp.weixin.qq.com`），易微信插件 v2.0.2+ 版本会在页面中注入以下 DOM 元素：

| 选择器 | 用途 |
|--------|------|
| `#export-article` | 侧边栏浮动按钮，点击打开导出弹窗 |
| `#export-zip` | 弹窗内的"导出带图ZIP"按钮 |
| `#export-md-file` | 弹窗内的"导出MD (.md)"按钮 |
| `#close-md-modal` | 弹窗关闭按钮 |

导出流程：
1. 页面加载完成 → 等待 `#export-article` 出现（插件注入）
2. 点击 `#export-article` → 弹出导出对话框
3. 点击 `#export-zip` → 浏览器触发文件下载（ZIP 包）
4. 点击 `#export-md-file` → 浏览器触发文件下载（.md 文件）
5. 下载完成后关闭弹窗

> **注意：** 不同版本的易微信插件 DOM 结构可能略有不同。如果发现元素选择器不匹配，可先手动打开一篇微信文章页面，按 F12 打开开发者工具，在 Elements 面板中查找插件的实际 DOM 结构。

### 7.2 脚本：export_batch.js

在 `wx_export/` 目录下创建文件 `export_batch.js`：

```javascript
/**
 * export_batch.js
 *
 * 使用 Playwright + Edge 浏览器 + 易微信插件 批量导出微信公众号文章。
 * 逐篇打开文章 URL，调用插件导出 Markdown 和图片 ZIP。
 *
 * 用法:
 *   node export_batch.js list       -- 查看公众号列表和进度
 *   node export_batch.js run <编号>  -- 导出指定编号的公众号
 *   node export_batch.js run all    -- 导出全部公众号
 *   node export_batch.js status     -- 查看统计进度
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// ============ 配置 ============
const CONFIG_FILE = 'export_config.json';
const EXPORT_DIR = path.join(__dirname, 'exports');
const DOWNLOAD_DIR = path.join(__dirname, 'downloads');

// 每篇文章的超时时间（毫秒）
const PAGE_TIMEOUT = 60000;
// 等待元素出现的超时时间
const WAIT_TIMEOUT = 15000;

// ============ 辅助函数 ============

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function readConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    console.error(`错误: 找不到 ${CONFIG_FILE}，请先运行 collect_via_api.js`);
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * 移动下载的文件到目标目录
 */
function moveDownload(srcDir, destDir, articleTitle, fileSuffix) {
  ensureDir(destDir);
  const files = fs.readdirSync(srcDir);
  // 查找以文章标题开头或包含文章标题的文件
  const matched = files.filter(f =>
    f.includes(articleTitle) && f.endsWith(fileSuffix)
  );
  if (matched.length > 0) {
    const src = path.join(srcDir, matched[0]);
    const dest = path.join(destDir, matched[0]);
    // 如果目标已存在，先删除
    if (fs.existsSync(dest)) {
      fs.unlinkSync(dest);
    }
    fs.renameSync(src, dest);
    return dest;
  }
  // 如果找不到完全匹配的，取最新的文件
  const allFiles = files
    .filter(f => f.endsWith(fileSuffix))
    .map(f => ({
      name: f,
      time: fs.statSync(path.join(srcDir, f)).mtimeMs,
    }))
    .sort((a, b) => b.time - a.time);

  if (allFiles.length > 0) {
    const src = path.join(srcDir, allFiles[0].name);
    const dest = path.join(destDir, allFiles[0].name);
    if (fs.existsSync(dest)) {
      fs.unlinkSync(dest);
    }
    fs.renameSync(src, dest);
    return dest;
  }
  return null;
}

// ============ 命令处理 ============

/**
 * 显示公众号列表和进度
 */
function cmdList() {
  const config = readConfig();
  console.log('========================================');
  console.log('  公众号列表与导出进度');
  console.log('========================================\n');
  config.forEach((g, i) => {
    const total = g.articles.length;
    const done = g.articles.filter(a => a.exported).length;
    const pct = ((done / total) * 100).toFixed(1);
    console.log(`  [${i}] ${g.name}`);
    console.log(`       进度: ${done}/${total} (${pct}%)`);
    console.log('');
  });
}

/**
 * 显示统计信息
 */
function cmdStatus() {
  const config = readConfig();
  const total = config.reduce((s, g) => s + g.articles.length, 0);
  const done = config.reduce(
    (s, g) => s + g.articles.filter(a => a.exported).length,
    0
  );
  const pct = ((done / total) * 100).toFixed(1);
  console.log('========================================');
  console.log('  总体导出进度');
  console.log('========================================\n');
  console.log(`  公众号数量: ${config.length}`);
  console.log(`  文章总数:   ${total}`);
  console.log(`  已导出:     ${done}`);
  console.log(`  未导出:     ${total - done}`);
  console.log(`  完成率:     ${pct}%\n`);

  // 显示每个公众号的简要进度
  config.forEach((g, i) => {
    const d = g.articles.filter(a => a.exported).length;
    const barLen = 20;
    const filled = Math.round((d / g.articles.length) * barLen);
    const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
    console.log(`  [${i}] ${g.name.padEnd(12)} ${bar} ${d}/${g.articles.length}`);
  });
  console.log('');
}

/**
 * 导出指定公众号或全部
 */
async function cmdRun(target) {
  const config = readConfig();

  // 确定要导出的公众号索引列表
  let indices = [];
  if (target === 'all') {
    indices = config.map((_, i) => i);
  } else {
    const idx = parseInt(target, 10);
    if (isNaN(idx) || idx < 0 || idx >= config.length) {
      console.error(`错误: 无效的编号 "${target}"。有效范围 0-${config.length - 1}`);
      console.error('使用 "list" 命令查看可用编号。');
      process.exit(1);
    }
    indices = [idx];
  }

  // 统计
  let totalArticles = 0;
  let totalExported = 0;
  for (const idx of indices) {
    const g = config[idx];
    const toExport = g.articles.filter(a => !a.exported);
    totalArticles += toExport.length;
  }
  console.log(`将要导出 ${totalArticles} 篇文章。\n`);

  if (totalArticles === 0) {
    console.log('所有文章已导出，无需操作。');
    return;
  }

  // 启动浏览器
  console.log('启动 Edge 浏览器...');
  const browser = await chromium.launch({
    headless: false, // 必须可见窗口，因为易微信插件需要渲染
    channel: 'msedge',
    downloadsPath: DOWNLOAD_DIR,
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'zh-CN',
    // 允许文件下载不弹确认框
    acceptDownloads: true,
  });

  // 注入易微信插件
  // 注意：Playwright 启动 channel: 'msedge' 时会使用已安装的 Edge，
  // 而易微信插件是在 Edge 用户配置中安装的。但为了确保插件可用，
  // 我们可以指定用户数据目录。不过简单起见，先直接用默认配置。
  // 如果插件未加载，请参考下面的"常见问题"。

  // 确保下载目录存在
  ensureDir(DOWNLOAD_DIR);
  ensureDir(EXPORT_DIR);

  try {
    for (const idx of indices) {
      const group = config[idx];
      const mpName = group.name;
      const mpExportDir = path.join(EXPORT_DIR, sanitizeFileName(mpName));
      ensureDir(mpExportDir);

      const articlesToExport = group.articles.filter(a => !a.exported);
      console.log(`\n--- 公众号: ${mpName} (${articlesToExport.length} 篇待导出) ---`);

      let successCount = 0;
      let failCount = 0;

      for (let i = 0; i < articlesToExport.length; i++) {
        const article = articlesToExport[i];
        const displayIdx = group.articles.indexOf(article);

        console.log(
          `  [${displayIdx + 1}/${group.articles.length}] ${article.title?.substring(0, 40)}...`
        );

        try {
          await exportArticle(context, article, mpExportDir);
          // 标记为已导出
          article.exported = true;
          group.articles[displayIdx].exported = true;
          // 实时保存进度
          saveConfig(config);
          successCount++;
          console.log('  ✅ 导出成功');
        } catch (err) {
          failCount++;
          console.error(`  ❌ 导出失败: ${err.message}`);
          // 继续下一篇文章
        }

        // 每篇文章之间间隔 2-3 秒，避免触发微信反爬
        await sleep(2000 + Math.random() * 1000);
      }

      console.log(`\n  ${mpName} 完成: 成功 ${successCount}, 失败 ${failCount}`);
    }

    console.log('\n✅ 全部导出任务完成！');
  } catch (err) {
    console.error('\n❌ 导出过程中出现严重错误:', err);
  } finally {
    await browser.close();
    // 清理下载目录
    cleanDownloads();
  }
}

/**
 * 导出单篇文章
 */
async function exportArticle(context, article, mpExportDir) {
  const page = await context.newPage();

  try {
    // 设置页面超时
    page.setDefaultTimeout(WAIT_TIMEOUT);

    // 监听下载事件
    const downloadPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('下载超时'));
      }, PAGE_TIMEOUT);

      page.on('download', async (download) => {
        clearTimeout(timeout);
        try {
          const filePath = path.join(DOWNLOAD_DIR, download.suggestedFilename());
          await download.saveAs(filePath);
          resolve(filePath);
        } catch (e) {
          reject(e);
        }
      });
    });

    // 打开文章页面
    await page.goto(article.url, {
      waitUntil: 'networkidle',
      timeout: PAGE_TIMEOUT,
    });

    // 等待易微信插件注入（检测 #export-article 按钮）
    try {
      await page.waitForSelector('#export-article', {
        timeout: WAIT_TIMEOUT,
      });
    } catch (e) {
      throw new Error('易微信插件未加载（未找到 #export-article）');
    }

    // 点击侧边栏导出按钮
    await page.click('#export-article');
    await sleep(1000);

    // 点击"导出MD (.md)"按钮
    try {
      await page.waitForSelector('#export-md-file', { timeout: 5000 });
      await page.click('#export-md-file');
    } catch (e) {
      // 部分版本插件可能按钮不同，尝试 ZIP 优先
      console.log('  未找到 #export-md-file，尝试直接导出 ZIP...');
    }

    // 等待并获取第一个下载（.md 文件）
    try {
      const mdPath = await downloadPromise;
      // 移动 .md 文件到目标目录
      const destDir = mpExportDir;
      const mdDest = path.join(destDir, path.basename(mdPath));
      if (fs.existsSync(mdDest)) fs.unlinkSync(mdDest);
      fs.renameSync(mdPath, mdDest);
      console.log(`    MD 已保存: ${path.basename(mdPath)}`);
    } catch (e) {
      console.log(`    MD 下载可能未完成: ${e.message}`);
    }

    // 再次监听下载（用于 ZIP）
    const zipDownloadPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('ZIP 下载超时'));
      }, PAGE_TIMEOUT);

      page.on('download', async (download) => {
        clearTimeout(timeout);
        try {
          const filePath = path.join(DOWNLOAD_DIR, download.suggestedFilename());
          await download.saveAs(filePath);
          resolve(filePath);
        } catch (e) {
          reject(e);
        }
      });
    });

    // 点击"导出带图ZIP"按钮
    try {
      await page.waitForSelector('#export-zip', { timeout: 5000 });
      await page.click('#export-zip');
    } catch (e) {
      console.log('  未找到 #export-zip 按钮');
    }

    // 等待并获取 ZIP 下载
    try {
      const zipPath = await zipDownloadPromise;
      const zipDest = path.join(mpExportDir, path.basename(zipPath));
      if (fs.existsSync(zipDest)) fs.unlinkSync(zipDest);
      fs.renameSync(zipPath, zipDest);
      console.log(`    ZIP 已保存: ${path.basename(zipPath)}`);
    } catch (e) {
      console.log(`    ZIP 下载可能未完成: ${e.message}`);
    }

    // 关闭导出弹窗
    try {
      await page.click('#close-md-modal');
    } catch (e) {
      // 弹窗可能已自动关闭
    }

  } finally {
    await page.close();
  }
}

/**
 * 清理下载目录
 */
function cleanDownloads() {
  if (fs.existsSync(DOWNLOAD_DIR)) {
    const files = fs.readdirSync(DOWNLOAD_DIR);
    for (const f of files) {
      try {
        fs.unlinkSync(path.join(DOWNLOAD_DIR, f));
      } catch (e) {
        // 忽略清理错误
      }
    }
  }
}

/**
 * 处理文件名中的非法字符
 */
function sanitizeFileName(name) {
  return name.replace(/[<>:"/\\|?*]/g, '_').trim();
}

// ============ 主入口 ============

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || 'help';

  switch (command) {
    case 'list':
      cmdList();
      break;
    case 'status':
      cmdStatus();
      break;
    case 'run':
      if (!args[1]) {
        console.error('用法: node export_batch.js run <编号|all>');
        process.exit(1);
      }
      await cmdRun(args[1]);
      break;
    default:
      console.log('用法:');
      console.log('  node export_batch.js list       -- 查看公众号列表');
      console.log('  node export_batch.js status     -- 查看总体进度');
      console.log('  node export_batch.js run <编号>  -- 导出指定公众号');
      console.log('  node export_batch.js run all    -- 导出全部');
      break;
  }
}

main().catch(err => {
  console.error('脚本执行出错:', err);
  process.exit(1);
});
```

### 7.3 运行批量导出

```powershell
# 查看公众号列表和进度
node export_batch.js list

# 导出第 0 个公众号（通常是"人民日报"，如果文章数最多排第一）
node export_batch.js run 0

# 导出全部公众号的全部文章
node export_batch.js run all

# 查看总体进度
node export_batch.js status
```

### 7.4 导出流程说明

对于每篇未导出的文章，脚本自动执行：

1. 使用 Playwright 启动 Edge 浏览器（非 headless 模式，需可见窗口）
2. 导航到微信文章 URL
3. 等待易微信插件注入（检测 `#export-article` 元素）
4. 点击导出按钮打开弹窗
5. 分别点击"导出MD"和"导出带图ZIP"
6. 捕获浏览器下载事件，保存文件
7. 将文件移动到 `exports/公众号名称/` 目录
8. 在 `export_config.json` 中标记该文章为已导出
9. 实时保存进度到磁盘
10. 短暂休眠（2-3 秒）后处理下一篇

### 7.5 每篇文章耗时参考

| 阶段 | 耗时 |
|------|------|
| 页面加载 | 1-3 秒 |
| 插件注入等待 | 1-2 秒 |
| MD 导出 | 2-3 秒 |
| ZIP 导出 | 2-5 秒 |
| 间隔 | 2-3 秒 |
| **合计** | **约 8-16 秒/篇** |

以人民日报约 10,000 篇文章估算，全部导出约需 **22-44 小时**。建议分批导出。

---

## 八、断点续传与进度管理

### 8.1 断点续传机制

本流程天然支持断点续传：

- **进度存储位置：** `export_config.json`（与脚本同一目录）
- **记录方式：** 每篇文章的 `exported` 字段（`true` 表示已完成）
- **实时保存：** 每成功导出一篇，立即写入磁盘

### 8.2 恢复导出

如果导出中断（网络断开、Edge 崩溃、电脑休眠），只需重新运行：

```powershell
node export_batch.js run all
```

脚本会跳过所有 `exported: true` 的文章，只处理未导出的。

### 8.3 查看进度

```powershell
# 查看所有公众号的详细进度
node export_batch.js list

# 查看总体统计（含进度条）
node export_batch.js status
```

也可直接在配置文件中查看：

```powershell
# 在命令行统计
node -e "
const c = require('./export_config.json');
const total = c.reduce((s,g) => s + g.articles.length, 0);
const done = c.reduce((s,g) => s + g.articles.filter(a => a.exported).length, 0);
console.log('已完成: ' + done + '/' + total + ' (' + (done/total*100).toFixed(1) + '%)');
"
```

---

## 九、完整操作速查

### 9.1 首次完整流程

```powershell
:: 1. 安装 Docker Desktop（一次性的）
:: 下载安装包并安装，完成后重启电脑

:: 2. 部署 WeRSS（一次性的）
docker run -d --name we-mp-rss -p 8001:8001 -v .\werss-data:/app/data rachelos/we-mp-rss:latest

:: 3. 浏览器打开 http://localhost:8001
::    用 admin / admin@123 登录
::    微信扫码授权
::    添加"人民日报"等公众号订阅

:: 4. 创建项目目录并初始化
mkdir wx_export
cd wx_export
npm init -y
npm install playwright

:: 5. 安装 Edge 浏览器驱动
npx playwright install msedge

:: 6. 创建脚本文件
::    将上面的 collect_via_api.js 和 export_batch.js 保存到 wx_export/ 目录

:: 7. 安装易微信插件到 Edge（一次性的）
::    打开 Edge → edge://extensions/ → 获取扩展 → 搜索"易微信" → 安装

:: 8. 采集文章 URL
node collect_via_api.js

:: 9. 查看公众号列表
node export_batch.js list

:: 10. 导出指定公众号（如"人民日报"，假设编号为 0）
node export_batch.js run 0
```

### 9.2 日常增量更新

```powershell
:: 1. 重新采集（获取新文章）
node collect_via_api.js

:: 2. 增量导出（自动跳过已导出的）
node export_batch.js run all
```

### 9.3 仅导出特定公众号

```powershell
:: 采集
node collect_via_api.js

:: 查看列表，找到目标公众号的编号
node export_batch.js list

:: 导出指定编号的公众号
node export_batch.js run 0

:: 导出文件在 exports/人民日报/ 目录下
```

---

## 十、常见问题排查

### 10.1 Docker 相关

**Q: Docker 启动失败，提示 WSL 2 相关错误**
A: 确保已启用 WSL2。以管理员身份打开 PowerShell 执行：
```powershell
wsl --install
```
然后在 Docker Desktop 设置中确保使用 WSL 2 backend。

**Q: 拉取镜像超时**
A: 国内用户可用代理镜像：
```powershell
docker run -d --name we-mp-rss -p 8001:8001 -v .\werss-data:/app/data docker.1ms.run/rachelos/we-mp-rss:latest
```

### 10.2 采集脚本相关

**Q: 登录失败 "connect ECONNREFUSED"**
A: 确认 WeRSS 容器正在运行：
```powershell
docker ps
```
确认能访问 `http://localhost:8001`，如果使用 Docker Desktop，可能需要用 `http://127.0.0.1:8001`。

**Q: 拉取文章列表为空**
A: 确认已完成微信扫码授权和添加公众号订阅。在 WeRSS Web 界面查看是否已有文章数据。

**Q: API 返回格式与脚本不匹配**
A: WeRSS 不同版本的 API 返回结构可能不同。如果 `resp.data.list` 不存在，检查实际返回结构：
在脚本中临时添加 `console.log(JSON.stringify(resp).substring(0, 500))` 查看实际字段名。

### 10.3 导出脚本相关

**Q: Edge 浏览器无法启动**
A:
```powershell
# 确认已安装 Edge 驱动
npx playwright install msedge

# 确认 Edge 浏览器已安装（开始菜单搜索 "Microsoft Edge"）
# 确认 Edge 版本与 Playwright 兼容
```

**Q: 易微信插件未在页面中出现（找不到 #export-article）**
A:
1. 确认已在 Edge 中安装并启用易微信插件
2. Playwright 启动的 Edge 可能使用独立的用户配置，不包含插件。解决方案：
   - 方法一：在脚本中指定 Edge 用户数据目录
   - 方法二：手动测试 -- 先手动打开一篇微信文章，确认插件图标出现
   - 方法三：修改脚本，使用已有 Edge 用户配置来启动

   使用已有用户配置的方法（修改 `export_batch.js` 中的 `chromium.launch`）：
   ```javascript
   const browser = await chromium.launch({
     headless: false,
     channel: 'msedge',
     // 替换为你的 Edge 用户数据目录路径
     userDataDir: 'C:\\Users\\你的用户名\\AppData\\Local\\Microsoft\\Edge\\User Data',
     downloadsPath: DOWNLOAD_DIR,
   });
   ```

**Q: 微信文章页面提示 "请在微信客户端打开"**
A:
- 这是微信的反爬机制。部分文章有访问限制。
- 易微信插件通常能绕过此限制，但如果遇到，该篇文章会被标记为失败，自动跳过。
- 也可以在 `export_config.json` 中手动将该文章的 `exported` 改为 `true` 以跳过。

**Q: 下载文件未保存或文件路径错误**
A:
- 确认 `downloads/` 和 `exports/` 目录有写入权限
- 检查 Edge 的下载设置没有重定向下载路径
- 查看 `downloads/` 目录是否有多余文件，清理后重试

**Q: 导出速度太慢**
A:
- 建议先单独导出最重要的公众号，而不是 `run all`
- 可在夜间或电脑空闲时批量导出
- 减少 `sleep` 间隔（但注意这可能触发微信反爬）

**Q: 弹出 Windows 防火墙提示**
A: 允许 Node.js 和 Edge 通过防火墙即可。

---

## 十一、导出结果与后续使用

### 11.1 输出文件

每篇文章导出后得到以下文件（保存在 `exports/<公众号名称>/` 目录）：

| 文件 | 说明 |
|------|------|
| `<文章标题>.md` | Markdown 格式的文章正文 |
| `<文章标题>_with_images.zip` | 文章中所有图片的 ZIP 压缩包 |

### 11.2 文件使用建议

- **Markdown 文件** 可直接在以下工具中阅读：
  - **Typora**（推荐，所见即所得 Markdown 编辑器）
  - **VS Code**（安装 Markdown 预览插件）
  - **Obsidian**（知识管理，支持笔记链接）
  - **Mark Text**（开源 Markdown 编辑器）

- **图片 ZIP 包** 建议解压到与 `.md` 同级的 `images/` 目录：
  ```
  exports/人民日报/
  ├── 文章标题.md
  ├── 文章标题_with_images.zip
  └── images/
      ├── image_001.png
      ├── image_002.jpg
      └── ...
  ```

### 11.3 批量解压与图片路径修正脚本（可选）

如需在本地 Markdown 中正确显示图片，可以写一个辅助脚本批量解压所有 ZIP 并修正图片路径。以下是一个简单示例（保存为 `unpack_images.js`）：

```javascript
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const EXPORT_DIR = path.join(__dirname, 'exports');

function processMpDir(mpDir) {
  const files = fs.readdirSync(mpDir);
  const zipFiles = files.filter(f => f.endsWith('_with_images.zip'));

  for (const zipFile of zipFiles) {
    const baseName = zipFile.replace('_with_images.zip', '');
    const mdFile = files.find(f => f === baseName + '.md');
    if (!mdFile) continue;

    const imagesDir = path.join(mpDir, baseName + '_images');
    if (!fs.existsSync(imagesDir)) {
      fs.mkdirSync(imagesDir, { recursive: true });
    }

    // 解压 ZIP 到图片目录（需要系统有 unzip 命令或使用 archiver 库）
    // 替代方案：手动解压或使用其他工具
    console.log(`需要解压: ${zipFile} → ${imagesDir}`);
    // 实际解压命令（需安装 unzip）：
    // execSync(`unzip -o "${path.join(mpDir, zipFile)}" -d "${imagesDir}"`);
  }
}

const mpDirs = fs.readdirSync(EXPORT_DIR).filter(f =>
  fs.statSync(path.join(EXPORT_DIR, f)).isDirectory()
);
mpDirs.forEach(mp => processMpDir(path.join(EXPORT_DIR, mp)));
```

> **注意：** ZIP 解压在 Windows 上可以使用 PowerShell 的 `Expand-Archive` 命令或安装 7-Zip。

### 11.4 WeRSS 服务器维护

| 操作 | 命令/说明 |
|------|----------|
| 启动容器 | `docker start we-mp-rss` |
| 停止容器 | `docker stop we-mp-rss` |
| 重启容器 | `docker restart we-mp-rss` |
| 查看日志 | `docker logs we-mp-rss` |
| 升级版本 | 停止 → 删除 → 拉取新镜像 → 重新运行 |
| 数据备份 | 备份 `.\werss-data\` 目录下的 `db.db` 文件 |
| 微信授权续期 | 登录 Web 后台 → 重新扫码（约 3 天过期一次） |

---

## 附录 A：WeRSS API 接口参考

以下为常用的 WeRSS API 接口（可在脚本之外手动调用）：

```bash
# 登录
curl -X POST http://localhost:8001/api/v1/wx/auth/login \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "username=admin&password=admin@123"

# 获取文章列表（需替换 TOKEN）
curl http://localhost:8001/api/v1/wx/articles?limit=10&offset=0 \
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取公众号列表
curl http://localhost:8001/api/v1/wx/feeds \
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取系统状态
curl http://localhost:8001/api/v1/wx/sys/info \
  -H "Authorization: Bearer YOUR_TOKEN"

# 手动触发刷新（需替换 TASK_ID）
curl "http://localhost:8001/api/v1/wx/message_tasks/YOUR_TASK_ID/run" \
  -H "Authorization: Bearer YOUR_TOKEN"

# 查看任务队列状态
curl http://localhost:8001/api/v1/wx/task-queue/main/status \
  -H "Authorization: Bearer YOUR_TOKEN"
```

---

## 附录 B：替代方案说明

除了上述主流程外，还有以下替代或补充方案：

| 方案 | 优点 | 缺点 | 适用场景 |
|------|------|------|----------|
| **WeRSS API 直接导出** | 无需浏览器，速度快 | WeRSS 导出的 Markdown 格式可能不如插件精细 | 快速批量获取文本内容 |
| **手动逐篇导出** | 操作简单，无需脚本 | 极慢，不适合大量文章 | 少量文章（<10 篇） |
| **RSS 阅读器导出** | 无需 WeRSS 授权 | 只能获取 RSS 内容，不一定包含全文 | 只需预览 |

---

> **End of Document**
> 
> 本文档基于 we-mp-rss v1.x（GitHub: rachelos/we-mp-rss）编写。
> 项目地址：https://github.com/rachelos/we-mp-rss
> 在线体验：https://werss.csol.store
