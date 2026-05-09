/**
 * 多页面并行批量导出 — 单浏览器上下文，N 个页面同时处理
 *
 * 用法:
 *   node export_parallel.js [并发数, 默认4]
 *   node export_parallel.js 6   # 6 个并行
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const EDGE_USER_DATA = 'C:\\Users\\GEEK_MICHAEL\\AppData\\Local\\Microsoft\\Edge\\User Data';
const EXTENSION_ID = 'edchcoldflaiflbigbbfjhbkjnbahabp';
const CONCURRENCY = Math.max(1, parseInt(process.argv[2], 10) || 4);

const SEL = {
  exportBtn: '#export-article',
  zipBtn: '#export-zip',
  closeBtn: '#close-md-modal',
};
const CONFIG_FILE = 'export_config.json';

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
}

let _saving = false;
function saveConfigSync(cfg) {
  if (_saving) return;  // skip if another save is in progress
  _saving = true;
  try {
    const tmp = CONFIG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf-8');
    fs.renameSync(tmp, CONFIG_FILE);
  } catch (e) {
    // If atomic rename fails, write directly
    try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8'); } catch (_) {}
  } finally {
    _saving = false;
  }
}

function sanitize(s) { return s.replace(/[\\/:*?"<>|]/g, '_'); }

function findExtensionPath() {
  const profiles = ['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5'];
  for (const profile of profiles) {
    const extDir = path.join(EDGE_USER_DATA, profile, 'Extensions');
    if (!fs.existsSync(extDir)) continue;
    const dirs = fs.readdirSync(extDir).filter(d => d.startsWith(EXTENSION_ID.substring(0, 8)));
    if (dirs.length > 0) {
      const full = path.join(extDir, dirs[0]);
      const versions = fs.readdirSync(full).filter(v => v.endsWith('_0'));
      if (versions.length > 0) return path.join(full, versions[0]);
    }
  }
  return null;
}

// ── Build shared work queue (flat array with account reference) ──
function buildQueue(cfg) {
  const q = [];
  for (let i = 0; i < cfg.length; i++) {
    const acct = cfg[i];
    for (let j = 0; j < acct.articles.length; j++) {
      if (acct.articles[j].exported) continue;
      q.push({
        acctIdx: i,
        artIdx: j,
        title: acct.articles[j].title,
        url: acct.articles[j].url,
        outDir: path.join('exports', sanitize(acct.name)),
      });
    }
  }
  return q;
}

// ── Atomic queue pop (single-threaded JS, this is safe) ──
let queue = [];
function popTask() {
  if (queue.length === 0) return null;
  return queue.pop();
}

// ── Worker: one per page ──
async function worker(page, workerId, cfg, shared) {
  const outDirs = new Set();

  while (true) {
    const task = popTask();
    if (!task) break;

    // Ensure outDir exists (lazy)
    if (!outDirs.has(task.outDir)) {
      if (!fs.existsSync(task.outDir)) fs.mkdirSync(task.outDir, { recursive: true });
      outDirs.add(task.outDir);
    }

    const shortTitle = (task.title || 'untitled').substring(0, 45);
    process.stdout.write(`\r[W${workerId}] #${shared.statsDone+1} ${shortTitle}`.padEnd(100));

    // Track current task for download handler
    page._currentTask = task;

    try {
      // Load with retry
      let loaded = false;
      for (let t = 0; t < 3; t++) {
        try {
          await page.goto(task.url, { waitUntil: 'networkidle', timeout: 60000 });
          loaded = true;
          break;
        } catch (e) {
          if (t < 2) await page.waitForTimeout(3000);
        }
      }
      if (!loaded) { shared.statsFailed++; continue; }

      // Check unfetchable patterns (deleted / rumour / privacy / temp-unavailable)
      const body = await page.textContent('body');
      const skipPatterns = [
        { key: '该内容已被发布者删除', label: 'deleted' },
        { key: '此文章已被第三方辟谣', label: 'rumour' },
        { key: '谣言文章', label: 'rumour' },
        { key: '该内容暂时无法查看', label: 'temp_unavailable' },
        { key: '根据作者隐私设置，无法查看该内容', label: 'privacy_restricted' },
      ];
      let skipLabel = null;
      for (const sp of skipPatterns) {
        if (body.includes(sp.key)) { skipLabel = sp.label; break; }
      }
      if (skipLabel) {
        cfg[task.acctIdx].articles[task.artIdx].exported = true;
        cfg[task.acctIdx].articles[task.artIdx].skipReason = skipLabel;
        shared.statsDone++;
        const counterMap = { deleted: 'statsDeleted', rumour: 'statsRumour',
          temp_unavailable: 'statsTempUnavailable', privacy_restricted: 'statsPrivacyRestricted' };
        shared[counterMap[skipLabel]]++;
        continue;
      }

      // Wait export button
      let eb = null;
      for (let t = 0; t < 20; t++) {
        eb = await page.$(SEL.exportBtn);
        if (eb) break;
        await page.waitForTimeout(500);
      }
      if (!eb) { shared.statsFailed++; continue; }

      await eb.click();
      await page.waitForTimeout(2000);

      // Wait ZIP button
      let zb = null;
      for (let t = 0; t < 10; t++) {
        zb = await page.$(SEL.zipBtn);
        if (zb) break;
        await page.waitForTimeout(500);
      }
      if (!zb) {
        shared.statsFailed++;
        const cb = await page.$(SEL.closeBtn);
        if (cb) await cb.click();
        continue;
      }
      await zb.click();

      // Wait download
      await new Promise(r => setTimeout(r, 8000));

      // Close modal
      const cb = await page.$(SEL.closeBtn);
      if (cb) await cb.click();

      // Mark exported
      cfg[task.acctIdx].articles[task.artIdx].exported = true;
      shared.statsDone++;
      shared.workerDone[workerId] = (shared.workerDone[workerId] || 0) + 1;

    } catch (e) {
      shared.statsFailed++;
      console.log(`\n[W${workerId}] ERR: ${e.message.substring(0, 80)}`);
    }

    // Periodic save and report
    const totalProcessed = shared.statsDone + shared.statsFailed;
    if (totalProcessed % 50 === 0) {
      saveConfigSync(cfg);
      const pct = (shared.statsDone / (shared.totalEnqueued) * 100).toFixed(1);
      console.log(`\n--- ${shared.statsDone} done | ${shared.statsFailed} fail | ${pct}% ---`);
    }
  }

  return shared.workerDone[workerId] || 0;
}

// ── Main ──
(async () => {
  const extPath = findExtensionPath();
  if (!extPath) { console.error('Extension not found!'); process.exit(1); }

  const cfg = loadConfig();

  // Count existing progress
  let alreadyDone = 0, totalAll = 0;
  for (const a of cfg) { for (const x of a.articles) { totalAll++; if (x.exported) alreadyDone++; } }

  queue = buildQueue(cfg);

  console.log(`\n=== Parallel Export ===`);
  console.log(`  Accounts: ${cfg.length} | Total: ${totalAll} | Done: ${alreadyDone} | Left: ${queue.length}`);
  console.log(`  Workers: ${CONCURRENCY}\n`);

  if (queue.length === 0) { console.log('All done!'); process.exit(0); }

  const profileDir = path.join(process.cwd(), '.browser_profile_' + Date.now());
  const ctx = await chromium.launchPersistentContext(
    profileDir,
    { channel: 'msedge', headless: false, viewport: { width: 1400, height: 900 },
      args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`], }
  );

  const shared = {
    statsDone: 0,
    statsFailed: 0,
    statsDeleted: 0,
    statsRumour: 0,
    statsPrivacyRestricted: 0,
    statsTempUnavailable: 0,
    totalEnqueued: queue.length + alreadyDone,
    workerDone: {},
  };

  const pages = [];
  for (let i = 0; i < CONCURRENCY; i++) {
    const page = await ctx.newPage();
    pages.push(page);

    // Download handler per page
    page.on('download', async (dl) => {
      const task = page._currentTask;
      if (!task) return;
      try {
        const fn = dl.suggestedFilename();
        const destPath = path.join(task.outDir, sanitize(fn));
        let tmpPath;
        try { tmpPath = await dl.path(); } catch (_) { /* canceled or failed */ }
        if (tmpPath && fn) {
          try {
            fs.copyFileSync(tmpPath, destPath);
          } catch (_) {
            try { await dl.saveAs(destPath); } catch (_) {}
          }
        }
      } catch (_) { /* download handler must not crash the process */ }
    });
  }

  // Periodic save timer
  const saveInterval = setInterval(() => { saveConfigSync(cfg); }, 30000);

  // Spawn workers
  const startTime = Date.now();
  const results = await Promise.all(
    pages.map((page, i) => worker(page, i + 1, cfg, shared))
  );

  // Final save
  clearInterval(saveInterval);
  saveConfigSync(cfg);

  // Re-count
  let finalDone = 0;
  for (const a of cfg) for (const x of a.articles) if (x.exported) finalDone++;

  const elapsed = (Date.now() - startTime) / 1000;
  const rate = shared.statsDone / (elapsed / 3600);
  console.log(`\n\n=== Complete ===`);
  console.log(`  Done: ${shared.statsDone} | Failed: ${shared.statsFailed}`);
  console.log(`  Skip reasons:`);
  console.log(`    Deleted: ${shared.statsDeleted} | Rumour: ${shared.statsRumour} | Privacy: ${shared.statsPrivacyRestricted} | Temp-Unavailable: ${shared.statsTempUnavailable}`);
  console.log(`  Total: ${finalDone}/${totalAll} (${(finalDone/totalAll*100).toFixed(1)}%)`);
  console.log(`  Time: ${(elapsed/60).toFixed(0)}min | Rate: ${rate.toFixed(0)}/h`);

  await ctx.close();
})();
