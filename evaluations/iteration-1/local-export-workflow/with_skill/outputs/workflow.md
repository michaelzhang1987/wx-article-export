# 微信公众号文章批量导出为 Markdown + 图片 ZIP 完整工作流程

## 概述

本流程通过 WeRSS 服务器 API 全量采集文章 URL，再利用 Edge 浏览器 + 易微信插件逐篇打开微信文章页面，调用插件导出为 Markdown 文件和图片 ZIP 包。支持断点续传、按公众号分别保存、进度查看。

---

## 一、前置条件

| 软件 | 版本要求 | 说明 |
|------|---------|------|
| Node.js | v18+ | JavaScript 运行时，用于运行采集和导出脚本 |
| Edge 浏览器 | 最新版 | Windows 自带，用于打开微信文章页面 |
| 易微信插件 | v2.0.2+ | Edge 扩展商店搜索"易微信-微信文章助手"并安装 |
| Playwright | 最新版 | Node.js 库，用于控制 Edge 浏览器自动操作 |
| WeRSS 服务器 | 运行中 | `http://150.158.112.193:8001`，提供文章 API |

### 安装步骤

1. **安装 Node.js**
   - 访问 https://nodejs.org 下载 v18+ LTS 版本并安装
   - 安装完成后在命令行验证：`node --version` 和 `npm --version`

2. **安装 Edge 浏览器**
   - Windows 11 通常已预装，在开始菜单搜索"Microsoft Edge"确认
   - 如未安装，访问 https://www.microsoft.com/edge 下载

3. **安装易微信插件**
   - 打开 Edge 浏览器
   - 访问 Edge 扩展商店：`edge://extensions/`
   - 搜索"易微信-微信文章助手"（或访问 https://microsoftedge.microsoft.com/addons/）
   - 点击"获取"安装
   - 安装后在扩展工具栏确认图标出现（搜索框旁的拼图图标）

4. **安装 Playwright**
   - 在项目目录下打开命令行（终端/PowerShell）
   - 运行：`npm init -y`
   - 运行：`npm install playwright`

5. **安装 Playwright Edge 浏览器驱动**
   - 运行：`npx playwright install msedge`
   - 这会下载 Playwright 所需的 Edge WebDriver

---

## 二、所需脚本及文件

需要创建以下 3 个脚本文件和 1 个配置文件，组织在 `wx_export/` 目录下：

```
wx_export/
├── collect_via_api.js    # API 全量采集（从 WeRSS 获取所有文章 URL）
├── collect_urls.js       # RSS 采集（备选方案，无需登录）
├── export_batch.js       # Playwright 批量导出（核心导出工具）
├── export_config.json    # 公众号 + 文章配置（自动生成，记录进度）
└── exports/              # 导出文件存放目录（自动创建）
    └── 公众号名称/
        ├── 文章标题.md
        └── 文章标题_with_images.zip
```

### 脚本来源

三个脚本的代码来自 WeRSS 技能文档（SKILL.md）。其中：

- **`collect_via_api.js`** -- 代码完整给出（见下文第三节）。登录 WeRSS 服务器 API，分页拉取全部 ~27,714 篇文章，按公众号分组后写入 `export_config.json`。同时会读取已有的 `export_config.json` 合并已导出标记，支持断点续传。

- **`collect_urls.js`** -- 备选方案，通过 RSS 接口获取近期文章，无需 WeRSS 登录。代码需从 WeRSS 技能文档获取或自行编写，依赖 RSS API `http://150.158.112.193:8001/api/v1/wx/rss/{feed_id}`。

- **`export_batch.js`** -- 核心导出工具，使用 Playwright 打开 Edge 浏览器，逐篇访问微信文章页，调用易微信插件导出 Markdown + ZIP。支持命令：`list`、`run <序号/all>`、`status`。代码需从 WeRSS 技能文档获取。

---

## 三、Step 1: 采集文章 URL

### 方式 A：API 全量采集（推荐）

通过 WeRSS 服务器 API 登录后拉取全部文章历史。需要 WeRSS 服务器正常运行。

**脚本：`collect_via_api.js`**

完整代码内容（直接从 SKILL.md 复制）：

```javascript
const http = require('http');
const fs = require('fs');
const path = require('path');

const BASE_URL = 'http://150.158.112.193:8001';
const USERNAME = 'admin';
const PASSWORD = 'admin@123';

function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? require('https') : http;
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
        try { resolve(JSON.parse(data)); } catch(e) { resolve(data); }
      });
    });
    req.on('error', reject);
    req.on('timeout', function() { this.destroy(); reject(new Error('timeout')); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function main() {
  // Step 1: Login
  console.log('=== Step 1: 登录 ===');
  const loginBody = `username=${encodeURIComponent(USERNAME)}&password=${encodeURIComponent(PASSWORD)}`;
  const loginResp = await request(`${BASE_URL}/api/v1/wx/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: loginBody,
  });
  const token = loginResp.data?.access_token || loginResp.access_token;
  if (!token) { console.error('登录失败:', JSON.stringify(loginResp)); return; }
  console.log('Token 获取成功\n');

  // Step 2: Fetch all articles
  console.log('=== Step 2: 拉取全部文章 ===');
  let all = [], offset = 0, page = 1;
  while (true) {
    process.stdout.write(`\r  第${page}页 offset=${offset} 已获取 ${all.length} 篇...`);
    const resp = await request(`${BASE_URL}/api/v1/wx/articles?limit=100&offset=${offset}`, {
      headers: { 'Authorization': 'Bearer ' + token },
    });
    if (!resp.data?.list || !Array.isArray(resp.data.list)) {
      console.log(`\n  结束: ${resp.detail || '无更多数据'}`);
      break;
    }
    all.push(...resp.data.list);
    if (resp.data.list.length < 100) break;
    offset += 100; page++;
  }

  // Step 3: Load existing progress
  let existingMap = {};
  if (fs.existsSync('export_config.json')) {
    try {
      const old = JSON.parse(fs.readFileSync('export_config.json', 'utf-8'));
      old.forEach(acct => {
        acct.articles.forEach(a => { if (a.exported) existingMap[a.url] = true; });
      });
      console.log(`  已有进度: ${Object.keys(existingMap).length} 篇已导出`);
    } catch(e) {}
  }

  // Step 4: Group by MP
  console.log(`\n=== Step 3: 按公众号分组 ===`);
  const groups = {};
  all.forEach(a => {
    const mp = a.mp_name || a.mp_id || 'unknown';
    if (!groups[mp]) groups[mp] = { id: a.mp_id || '', name: mp, articles: [] };
    groups[mp].articles.push({
      title: a.title || 'untitled',
      url: a.url || a.content_url || '',
      exported: !!existingMap[a.url || a.content_url],
    });
  });
  const config = Object.values(groups).filter(g => g.articles.length > 0);
  config.sort((a, b) => b.articles.length - a.articles.length);
  console.log(`  公众号: ${config.length} 个, 文章: ${all.length} 篇`);
  fs.writeFileSync('export_config.json', JSON.stringify(config, null, 2), 'utf-8');
  console.log('✅ export_config.json 已保存');
}
main().catch(console.error);
```

**运行命令：**

```bash
node collect_via_api.js
```

**运行过程：**
1. 使用账号 `admin` / `admin@123` 登录 WeRSS 服务器
2. 从 API 分页拉取所有文章（每页 100 篇，共约 277 页）
3. 如果已有 `export_config.json`，自动合并已导出的进度标记
4. 按公众号名称分组并排序（文章数从多到少）
5. 输出 `export_config.json` 到当前目录

**耗时参考：** 拉取 27,714 篇文章约需 1-3 分钟（取决于网络）。

### 方式 B：RSS 采集（备选）

如果 WeRSS 服务器不可用或无需全量历史，可通过 RSS 接口获取近期文章。

```bash
node collect_urls.js
```

**注意：** 此方式无需登录，但只能获取到 RSS 缓存范围内的近期文章（通常为数十到数百篇），适合仅需最新文章的场景。

---

## 四、export_config.json 文件结构

采集完成后生成的 `export_config.json` 是导出流程的核心配置文件，结构如下：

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
        "title": "另一篇文章标题",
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

- 顶级数组的每个元素对应一个公众号
- `articles` 数组内的每篇文章有 `title`、`url`、`exported` 三个字段
- `exported: true` 表示该文章已经导出过，再次运行时自动跳过
- 每次重新运行 `collect_via_api.js` 会保留已导出标记

---

## 五、Step 2: 批量导出

### 脚本：`export_batch.js`

> **注意：** 此脚本的完整代码需从 WeRSS 技能文档（SKILL.md）获取。以下为导出工具的核心功能说明和用法。

### 易微信插件选择器参考（版本 2.0.2）

在微信文章页面（`mp.weixin.qq.com`），易微信插件会注入以下 DOM 元素：

| 选择器 | 用途 |
|--------|------|
| `#export-article` | 侧边栏按钮 → 触发"导出内容Md" |
| `#export-zip` | 弹窗按钮 → "导出带图ZIP" |
| `#export-md-file` | 弹窗按钮 → "导出MD (.md)" |
| `#close-md-modal` | 弹窗关闭按钮 |

下载的文件名格式：`<文章标题>_with_images.zip`

### 运行命令

```bash
# 查看公众号列表和导出进度
node export_batch.js list

# 导出第 0 个公众号（所有文章）
node export_batch.js run 0

# 导出全部公众号的全部文章
node export_batch.js run all

# 查看总体进度
node export_batch.js status
```

### 导出流程说明

对每篇未导出的文章，`export_batch.js` 自动执行以下步骤：

1. 使用 Playwright 启动 Edge 浏览器（headless=false，可见窗口）
2. 加载微信文章 URL
3. 等待易微信插件注入完成（检测 `#export-article` 元素）
4. 点击侧边栏按钮打开导出弹窗
5. 点击"导出带图ZIP"按钮
6. 等待浏览器下载完成
7. 将下载的 ZIP 文件移动到 `exports/公众号名称/` 目录下
8. 在 `export_config.json` 中将该文章的 `exported` 标记为 `true`
9. 立即保存进度文件（支持断点续传）
10. 继续处理下一篇文章

### 每篇文章耗时

- 页面加载：1-3 秒
- 插件导出处理：2-5 秒
- ZIP 下载保存：1-2 秒
- 合计：约 5-10 秒/篇

---

## 六、断点续传与进度恢复

本流程天然支持断点续传，无需额外配置：

- **进度存储位置：** `export_config.json`（与脚本在同一目录）
- **记录方式：** 每篇文章的 `exported` 字段
- **实时保存：** 每成功导出一篇就立即更新 `export_config.json`

### 恢复方式

如果导出中断（如网络断开、Edge 崩溃），只需重新运行：

```bash
node export_batch.js run all
```

脚本会跳过所有 `exported: true` 的文章，只处理未导出的文章。

### 查看进度

```bash
# 查看所有公众号的进度
node export_batch.js list

# 查看总体统计
node export_batch.js status
```

也可以在 `export_config.json` 中直接查看：

```bash
# 统计已导出/未导出
python -c "import json; c=json.load(open('export_config.json')); total=sum(len(a['articles']) for a in c); done=sum(sum(1 for art in a['articles'] if art.get('exported')) for a in c); print(f'已完成: {done}/{total} 篇 ({done/total*100:.1f}%)')"
```

---

## 七、常见问题排查

### 1. Edge 浏览器无法启动

- 确认已安装 Playwright Edge 驱动：`npx playwright install msedge`
- 尝试手动启动 Edge，检查是否有更新
- 如果提示找不到 Edge，检查 Playwright 配置

### 2. 易微信插件未显示

- 确认已在 Edge 中安装并启用"易微信-微信文章助手"
- 在 Edge 地址栏输入 `edge://extensions/` 检查插件状态
- 部分文章页面可能需要手动刷新一次才会激活插件
- 查看脚本中等待 `#export-article` 元素的超时时间是否设置足够

### 3. 微信文章页面提示 "请在微信客户端打开"

- 这是微信的反爬机制，部分敏感文章可能受限
- 易微信插件通常能绕过此限制，但如果遇到，该文章会被标记为失败
- 可在 `export_config.json` 中手动将该文章的 `exported` 标记为 `true` 以跳过

### 4. 下载文件未保存

- 确认 Edge 的下载设置中没有阻止另存为
- 检查 `exports/` 目录权限
- 在 Playwright 配置中指定下载路径为项目目录

### 5. 登录 WeRSS 失败

- 确认 WeRSS 服务器正在运行：访问 `http://150.158.112.193:8001`
- 确认账号密码正确：`admin` / `admin@123`
- Token 有效期 3 天，脚本每次运行会自动重新登录

### 6. 导出速度太慢

- 公众号文章数越多的越靠前（配置已按文章数排序）
- 建议先单独导出少数几个目标公众号（如"人民日报"），而不是 `run all`
- 按公众号执行：先 `list` 查看编号，再 `run <编号>` 单独导出

---

## 八、完整操作步骤速查

### 首次使用

```bash
# 1. 创建项目目录并进入
mkdir wx_export
cd wx_export

# 2. 初始化 Node.js 项目
npm init -y
npm install playwright

# 3. 安装 Edge 浏览器驱动
npx playwright install msedge

# 4. 创建脚本文件
#    将 collect_via_api.js、export_batch.js 代码保存到当前目录

# 5. 采集文章 URL
node collect_via_api.js

# 6. 查看公众号列表
node export_batch.js list

# 7. 导出指定公众号
node export_batch.js run 0    # 导出第 0 个（通常是"人民日报"）

# 8. 查看进度
node export_batch.js status
```

### 日常使用

```bash
# 1. 重新采集（获取新文章）
node collect_via_api.js

# 2. 增量导出（自动跳过已导出的）
node export_batch.js run all
```

### 仅导出"人民日报"

```bash
# 采集
node collect_via_api.js

# 查看列表找到"人民日报"的编号
node export_batch.js list

# 导出该编号（假设是 0）
node export_batch.js run 0

# 导出文件在 exports/人民日报/ 目录下
```

---

## 九、导出结果

每篇文章导出后得到两个文件（保存在 `exports/<公众号名称>/` 目录）：

| 文件 | 说明 |
|------|------|
| `<标题>.md` | Markdown 格式的文章正文 |
| `<标题>_with_images.zip` | 文章中所有图片的 ZIP 包 |

使用建议：
- Markdown 文件可直接在 Typora、VS Code、Obsidian 等工具中阅读
- 图片 ZIP 解压后放在 Markdown 同目录，调整图片链接即可本地离线浏览
- 可用脚本批量解压所有 ZIP 并自动修正 Markdown 中的图片路径

---

## 十、WeRSS 服务器维护参考

| 操作 | 命令 |
|------|------|
| 检查微信 Token 到期时间 | `curl -s http://150.158.112.193:8001/api/v1/wx/sys/info -H "Authorization: Bearer $TOKEN"` |
| 查看定时任务状态 | `curl -s http://150.158.112.193:8001/api/v1/wx/task-queue/scheduler/jobs -H "Authorization: Bearer $TOKEN"` |
| 查看任务队列 | `curl -s http://150.158.112.193:8001/api/v1/wx/task-queue/main/status -H "Authorization: Bearer $TOKEN"` |
| 手动执行全部刷新 | `curl -s "http://150.158.112.193:8001/api/v1/wx/message_tasks/7ca37bac-846b-40ac-9c1a-267daf40c9a8/run" -H "Authorization: Bearer $TOKEN"` |
| Web 管理后台 | `http://150.158.112.193:8001` |

微信扫码会话约 3 天过期，需在 WeRSS 网页端重新扫码续期。
