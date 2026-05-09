/**
 * 批量导出微信公众号文章 - Edge + 易微信插件
 *
 * 用法:
 *   node export_batch.js             交互模式: 列出公众号，输入序号导出
 *   node export_batch.js list        查看列表（含进度）
 *   node export_batch.js status      查看总体进度
 *   node export_batch.js run <序号>   导出指定号（跳过已导出）
 *   node export_batch.js run all     批量导出全部未完成的
 *   node export_batch.js run all -c 10  10 线程并行导出 (默认 10)
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// ==================== 配置 ====================
const EDGE_USER_DATA = 'C:\\Users\\GEEK_MICHAEL\\AppData\\Local\\Microsoft\\Edge\\User Data';
const EXTENSION_ID = 'edchcoldflaiflbigbbfjhbkjnbahabp';

const SEL = {
  exportBtn: '#export-article',
  zipBtn: '#export-zip',
  closeBtn: '#close-md-modal',
};
// ==================== 配置结束 ====================

const CONFIG_FILE = 'export_config.json';

// ── 工具函数 ──────────────────────────────────

function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    console.error(`${CONFIG_FILE} 不存在，请先运行 node collect_via_api.js`);
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
}

function saveConfig(cfg) {
  // 原子写入：先写临时文件再重命名
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf-8');
  fs.renameSync(tmp, CONFIG_FILE);
}

function bar(ratio, width = 12) {
  const filled = Math.round(ratio * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

function accountStats(acct) {
  const total = acct.articles.length;
  const done = acct.articles.filter(a => a.exported).length;
  return { total, done, ratio: total > 0 ? done / total : 0 };
}

function findExtensionPath() {
  // Try multiple Chrome profile directories
  const profiles = ['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5'];
  for (const profile of profiles) {
    const base = path.join(EDGE_USER_DATA, profile, 'Extensions', EXTENSION_ID);
    if (fs.existsSync(base)) {
      const versions = fs.readdirSync(base).filter(v => v.endsWith('_0'));
      if (versions.length > 0) return path.join(base, versions[0]);
    }
    // Also try fuzzy match by extension ID prefix
    const extDir = path.join(EDGE_USER_DATA, profile, 'Extensions');
    if (fs.existsSync(extDir)) {
      const dirs = fs.readdirSync(extDir).filter(d => d.startsWith(EXTENSION_ID.substring(0, 8)));
      if (dirs.length > 0) {
        const full = path.join(extDir, dirs[0]);
        const versions = fs.readdirSync(full).filter(v => v.endsWith('_0'));
        if (versions.length > 0) return path.join(full, versions[0]);
      }
    }
  }
  return null;
}

function sanitize(s) {
  return s.replace(/[\\/:*?"<>|]/g, '_');
}

// ── 显示 ──────────────────────────────────────

function showStatus() {
  const cfg = loadConfig();
  const accountsDone = cfg.filter(a => accountStats(a).ratio === 1).length;
  const accountsPartial = cfg.filter(a => {
    const s = accountStats(a);
    return s.ratio > 0 && s.ratio < 1;
  }).length;
  const accountsNone = cfg.filter(a => accountStats(a).ratio === 0).length;

  let totalArticles = 0, doneArticles = 0;
  cfg.forEach(a => { totalArticles += a.articles.length; doneArticles += accountStats(a).done; });

  console.log('\n═══════════════════════════════════');
  console.log('  导出进度总览');
  console.log('═══════════════════════════════════');
  console.log(`  公众号: ${accountsDone} 完成 / ${accountsPartial} 进行中 / ${accountsNone} 未开始  (共${cfg.length})`);
  console.log(`  文章:   ${doneArticles} / ${totalArticles}  (${(doneArticles/totalArticles*100).toFixed(1)}%)`);
  console.log(`  进度:   ${bar(doneArticles/totalArticles, 30)}`);
  console.log('═══════════════════════════════════\n');
}

function showList() {
  const cfg = loadConfig();
  cfg.forEach((a, i) => {
    const s = accountStats(a);
    const icon = s.ratio === 1 ? '✅' : s.ratio > 0 ? '🔄' : '⬜';
    const pct = (s.ratio * 100).toFixed(0).padStart(3);
    console.log(`  ${icon} [${String(i).padStart(3)}] ${a.name.padEnd(40)} ${s.done}/${s.total}  ${bar(s.ratio)} ${pct}%`);
  });
  console.log(`\n  总计: ${cfg.length} 个公众号\n`);
}

// ── 交互选择 ──────────────────────────────────

function askNumber(cfg) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('  输入序号导出 (q=退出, s=总览): ', (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

// ── 导出核心 ──────────────────────────────────

async function exportAccount(idx, cfg) {
  const acct = cfg[idx];
  if (!acct) { console.error(`序号 ${idx} 不存在 (共 ${cfg.length} 个)`); return; }

  const extPath = findExtensionPath();
  if (!extPath) {
    console.error('找不到易微信插件！请确认已安装: Edge扩展 → "易微信-微信文章助手"');
    return;
  }

  const outDir = path.join('exports', sanitize(acct.name));
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const pending = acct.articles.filter(a => !a.exported);
  const s = accountStats(acct);
  console.log(`\n=== ${acct.name} ===`);
  console.log(`  已完成: ${s.done}/${s.total} | 待导出: ${pending.length} | 输出: ${outDir}\n`);

  if (pending.length === 0) {
    console.log('  ✅ 全部已导出!\n');
    return;
  }

  // 每个 worker 使用独立的 browser profile 目录
  const profileDir = path.join(process.cwd(), `.browser_profile_${idx}`);
  const ctx = await chromium.launchPersistentContext(
    profileDir,
    {
      channel: 'msedge',
      headless: false,
      viewport: { width: 1400, height: 900 },
      args: [
        `--disable-extensions-except=${extPath}`,
        `--load-extension=${extPath}`,
      ],
    }
  );
  const page = await ctx.newPage();
  let success = 0, failed = 0;
  let lastSaveTime = Date.now();

  page.on('download', async (dl) => {
    const fn = dl.suggestedFilename();
    const safeName = sanitize(fn);
    const destPath = path.join(outDir, safeName);
    try {
      const tmpPath = await dl.path();
      if (tmpPath) {
        try {
          fs.copyFileSync(tmpPath, destPath);
          success++;
          console.log(`  ✅ ${fn}`);
        } catch(e) {
          failed++;
          console.log(`  ❌ 保存失败: ${e.message}`);
        }
      } else {
        failed++;
        console.log(`  ❌ 下载路径为空: ${fn}`);
      }
    } catch (e) {
      // download cancelled or disappeared — ignore
      failed++;
      console.log(`  ❌ 下载异常: ${fn} (${e.message})`);
    }
  });

  for (let i = 0; i < acct.articles.length; i++) {
    const a = acct.articles[i];
    if (a.exported) continue;

    const shortTitle = (a.title || 'untitled').substring(0, 50);

    process.stdout.write(`\r  [W${idx}] [${i+1}/${acct.articles.length}] ${shortTitle}...`);

    // 带重试的页面加载（偶发超时用）
    let pageLoaded = false;
    for (let loadTry = 0; loadTry < 3; loadTry++) {
      try {
        await page.goto(a.url, { waitUntil: 'networkidle', timeout: 60000 });
        pageLoaded = true;
        break;
      } catch (loadErr) {
        if (loadTry < 2) {
          console.log(`\n  ⏳ 重试加载 (${loadTry+1}/2): ${loadErr.message.substring(0, 60)}`);
          await page.waitForTimeout(3000);
        }
      }
    }
    if (!pageLoaded) {
      console.log(`\n  ❌ 加载失败 (3次重试): ${shortTitle}`);
      failed++;
      continue;
    }

    try {

      // 检测已被发布者删除的文章，直接跳过
      const bodyText = await page.textContent('body');
      if (bodyText.includes('该内容已被发布者删除')) {
        console.log(`\n  🗑️ 已删除: ${shortTitle}`);
        a.exported = true; // 标记为已处理，不再重试
        continue;
      }

      // 等待易微信插件注入按钮（最多重试 10 秒）
      let eb = null;
      for (let retry = 0; retry < 20; retry++) {
        eb = await page.$(SEL.exportBtn);
        if (eb) break;
        await page.waitForTimeout(500);
      }
      if (!eb) {
        console.log(`\n  ⚠️ 无导出按钮: ${shortTitle}`);
        failed++;
        continue;
      }
      await eb.click();
      await page.waitForTimeout(1500);

      // 等待模态框中的 ZIP 按钮出现（最多重试 5 秒）
      let zb = null;
      for (let retry = 0; retry < 10; retry++) {
        zb = await page.$(SEL.zipBtn);
        if (zb) break;
        await page.waitForTimeout(500);
      }
      if (!zb) {
        console.log(`\n  ⚠️ 无ZIP按钮: ${shortTitle}`);
        failed++;
        const cb = await page.$(SEL.closeBtn);
        if (cb) await cb.click();
        continue;
      }
      await zb.click();

      await new Promise(r => setTimeout(r, 8000));

      const cb = await page.$(SEL.closeBtn);
      if (cb) await cb.click();

      // 标记已导出并即时保存
      a.exported = true;
      if (Date.now() - lastSaveTime > 30000) {
        saveConfig(cfg);
        lastSaveTime = Date.now();
      }
    } catch(e) {
      console.log(`\n  ❌ ${shortTitle}: ${e.message}`);
      failed++;
    }

    if ((i + 1) % 20 === 0) {
      const done = accountStats(acct).done;
      console.log(`\n  [W${idx}] --- ${done}/${acct.articles.length} | 本轮 ${success}✅ ${failed}❌ ---`);
    }
  }

  // 最终保存
  saveConfig(cfg);
  await ctx.close();

  const final = accountStats(acct);
  console.log(`\n  [W${idx}] ${acct.name}: 本轮 ${success}✅ ${failed}❌ | 总计 ${final.done}/${final.total}`);
}

// ── 主逻辑 ────────────────────────────────────

async function interactive() {
  const cfg = loadConfig();
  while (true) {
    showList();
    const ans = await askNumber(cfg);

    if (ans === 'q' || ans === 'quit' || ans === 'exit') {
      console.log('  已退出。');
      break;
    }
    if (ans === 's' || ans === 'status') {
      showStatus();
      continue;
    }
    const idx = parseInt(ans, 10);
    if (isNaN(idx) || idx < 0 || idx >= cfg.length) {
      console.log(`  ⚠️ 请输入 0~${cfg.length - 1} 之间的序号\n`);
      continue;
    }
    await exportAccount(idx, cfg);
  }
}

// ── 并行导出 ──────────────────────────────────

function parseConcurrency() {
  const cIdx = process.argv.indexOf('-c');
  if (cIdx === -1) return 10;
  const val = parseInt(process.argv[cIdx + 1], 10);
  return (val > 0 && val <= 20) ? val : 10;
}

async function runParallel(cfg, concurrency) {
  // 只处理有未导出文章的公众号
  const pendingAccts = [];
  for (let i = 0; i < cfg.length; i++) {
    const s = accountStats(cfg[i]);
    if (s.ratio < 1) pendingAccts.push(i);
  }

  if (pendingAccts.length === 0) {
    console.log('✅ 全部已导出!\n');
    return;
  }

  const totalPending = pendingAccts.reduce((sum, idx) => {
    return sum + cfg[idx].articles.filter(a => !a.exported).length;
  }, 0);
  console.log(`\n═══════════════════════════════════`);
  console.log(`  并行导出: ${concurrency} 线程 | ${pendingAccts.length} 个公众号 | ${totalPending} 篇文章`);
  console.log(`═══════════════════════════════════\n`);

  // Worker pool: 每个 worker 从队列中取下一个待处理的公众号
  const queue = [...pendingAccts];
  let completed = 0;
  const startTime = Date.now();

  async function worker(workerId) {
    while (queue.length > 0) {
      const idx = queue.shift();
      if (idx === undefined) break;
      try {
        await exportAccount(idx, cfg);
      } catch (e) {
        console.error(`\n[W${workerId}] ❌ 致命错误 (${cfg[idx]?.name}): ${e.message}`);
      }
      completed++;
      const elapsed = ((Date.now() - startTime) / 60000).toFixed(1);
      console.log(`\n📊 整体进度: ${completed}/${pendingAccts.length} 公众号 | 已用 ${elapsed}min`);
    }
  }

  // 启动 concurrency 个 worker
  const workers = [];
  for (let w = 0; w < Math.min(concurrency, pendingAccts.length); w++) {
    workers.push(worker(w));
  }
  await Promise.all(workers);

  const elapsed = ((Date.now() - startTime) / 60000).toFixed(1);
  console.log(`\n🎉 全部导出完成! 耗时 ${elapsed} 分钟`);
  showStatus();
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'status') {
    showStatus();
  } else if (cmd === 'list') {
    showList();
  } else if (cmd === 'run') {
    const cfg = loadConfig();
    const idx = process.argv[3];
    if (idx === 'all') {
      const concurrency = parseConcurrency();
      await runParallel(cfg, concurrency);
    } else {
      if (isNaN(+idx)) {
        console.log('用法: node export_batch.js run <序号>  |  run all [-c 10]');
        return;
      }
      await exportAccount(+idx, cfg);
    }
  } else {
    // 默认交互模式
    await interactive();
  }
}

process.on('unhandledRejection', (err) => {
  console.error('⚠️  unhandledRejection:', err.message);
  // 不让未处理的 rejection 崩溃整个进程
});

main().catch(console.error);
