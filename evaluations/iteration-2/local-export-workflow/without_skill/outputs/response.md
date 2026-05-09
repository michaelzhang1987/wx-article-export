# WeRSS 微信公众号文章批量导出：完整操作步骤

你的系统已具备整套工具链，位于 `D:\OBSIDIAN_TEST\WX_Article_Export`。以下是完整的工作流程。

---

## 一、环境前提（你的机器已满足）

| 项目 | 当前状态 | 说明 |
|---|---|---|
| Node.js | v24.14.0 已安装 | 已在 PATH |
| Playwright | `node_modules/` 已有 | 依赖已安装 |
| Edge 浏览器 | 已安装 | 系统中 |
| 易微信 扩展 | 已安装 | 扩展 ID: `edchcoldflaiflbigbbfjhbkjnbahabp` |
| WeRSS 服务器 | 运行中 | `http://150.158.112.193:8001`，admin/admin@123 |

---

## 二、核心脚本说明

你的项目中有以下关键脚本（路径均为绝对路径）：

| 脚本 | 作用 |
|---|---|
| `D:\OBSIDIAN_TEST\WX_Article_Export\collect_via_api.js` | 通过 WeRSS API 采集公众号文章 URL，写入 `export_config.json`。支持按公众号名称、时间范围、原创/转载过滤。 |
| `D:\OBSIDIAN_TEST\WX_Article_Export\export_batch.js` | 启动 Edge 浏览器 + 易微信 插件，逐篇打开文章页，点击插件导出的"Markdown + ZIP"按钮，下载到 `exports/` 目录。 |
| `D:\OBSIDIAN_TEST\WX_Article_Export\collect_urls.js` | 备选方案：通过 RSS 接口采集 URL（无需登录，但仅近 8-10 篇）。 |
| `D:\OBSIDIAN_TEST\WX_Article_Export\check_original.js` | 检测单篇文章是否为原创。 |

---

## 三、完整操作步骤

### 第 1 步：打开终端

打开 PowerShell 或 CMD，进入项目目录：

```
cd D:\OBSIDIAN_TEST\WX_Article_Export
```

### 第 2 步：采集"人民日报"的文章 URL

运行以下命令，指定公众号名称并只取原创文章：

```
node collect_via_api.js --mp "人民日报" --original-only
```

该命令会：

1. 自动登录 WeRSS（admin@123）
2. 在服务器中搜索名称包含"人民日报"的公众号
3. 拉取其所有文章的 URL、标题、发布时间、版权状态
4. 写入 `export_config.json`
5. 创建 `exports/人民日报/` 目录

**更多筛选方式：**

```
# 指定时间范围
node collect_via_api.js --mp "人民日报" --start 2026-04-01 --end 2026-05-07

# 排除转载（copyright_stat != 2）
node collect_via_api.js --mp "人民日报" --no-repost

# 多个公众号一起采集
node collect_via_api.js --mp "人民日报,新华社,央视新闻"

# 交互模式（手动选择）
node collect_via_api.js
```

### 第 3 步：查看采集结果

```
node export_batch.js list
```

输出示例：

```
  [  0] 人民日报                         12/12  ████████████ 100%
```

### 第 4 步：执行批量导出

```
node export_batch.js run 0
```

会自动执行以下操作：

1. 启动 Edge 浏览器（非无头模式，即会弹出窗口）
2. 自动加载 易微信 插件
3. 逐篇打开文章页
4. 点击易微信的 **"导出 Markdown"** 按钮（CSS 选择器 `#export-article`）
5. 点击 **"导出 ZIP（含图片）"** 按钮（CSS 选择器 `#export-zip`）
6. 下载输出的 ZIP 文件到 `exports/人民日报/` 目录
7. 每成功一篇，在 `export_config.json` 中标记为 `exported: true`（每 30 秒自动保存进度，支持断点续传）
8. 全部完成后关闭浏览器

**批量导出全部公众号的命令：**

```
node export_batch.js run all
```

---

## 四、输出结果说明

### 文件结构

```
D:\OBSIDIAN_TEST\WX_Article_Export\exports\
  └── 人民日报\
      ├── 2026-05-07_文章标题1.md.zip    ← Markdown + 图片的 ZIP 包
      ├── 2026-05-07_文章标题2.md.zip
      └── ...
```

每个 ZIP 文件解压后包含：
- `文章标题.md` -- 带格式的 Markdown 文件
- `images/` -- 文章中所有图片的文件夹

### export_config.json 结构

每次采集后，该文件记录所有文章的导出状态。`exported: true` 表示已成功导出。下次运行时会跳过已导出的文章。

```json
[
  {
    "id": "MP_WXS_xxxxxxxxxx",
    "name": "人民日报",
    "articles": [
      {
        "title": "文章标题",
        "url": "https://mp.weixin.qq.com/s/xxxx",
        "publishTime": 1778083200,
        "copyrightStat": 1,
        "exported": false
      }
    ]
  }
]
```

---

## 五、常见问题

### Q1: 浏览器没有弹出
确保 Edge 没有正在运行的其他实例。易微信插件需要加载到浏览器中。

### Q2: 找不到易微信插件
```
错误: 找不到易微信插件！
```
确认 Edge 扩展 `edchcoldflaiflbigbbfjhbkjnbahabp` 已安装。路径检查逻辑在 `export_batch.js` 的 `findExtensionPath()` 函数中。

### Q3: 导出中途中断
只需重新运行 `node export_batch.js run 0`，脚本会自动跳过已导出的文章（`export_config.json` 中的 `exported: true`）。

### Q4: 只想导出某几篇
可以手动编辑 `export_config.json`，把不需要导出的文章的 `exported` 改为 `true`（跳过），或者改为 `false`（重试）。

### Q5: 默认关闭原文链接
如果你不需要在 Markdown 底部保留原文链接，可以在 易微信 插件的设置中关闭"导出原文链接"。这不是脚本行为，是插件本身的功能。

---

## 六、完整一键流程总结

```
cd D:\OBSIDIAN_TEST\WX_Article_Export

# 1. 采集人民日报的文章 URL
node collect_via_api.js --mp "人民日报" --original-only

# 2. 查看采集结果
node export_batch.js list

# 3. 批量导出
node export_batch.js run 0
```

三条命令完成全部任务。输出的 Markdown + ZIP 文件在 `exports/人民日报/` 目录下。
