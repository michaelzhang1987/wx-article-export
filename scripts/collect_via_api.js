/**
 * WeRSS 文章 URL 智能采集工具
 *
 * 用法:
 *   node collect_via_api.js                          # 交互模式
 *   node collect_via_api.js --all                    # 全部公众号全部文章
 *   node collect_via_api.js --top 20                 # 文章最多的 Top 20
 *   node collect_via_api.js --sample 1/3             # 随机 1/3
 *   node collect_via_api.js --mp "人民日报,新华社"     # 指定公众号
 *   node collect_via_api.js --exclude "xxx,yyy"      # 排除某些号
 *   node collect_via_api.js --start 2026-04-01       # 此日期之后
 *   node collect_via_api.js --end 2026-05-07         # 此日期之前
 *   node collect_via_api.js --original-only          # 仅原创 (copyright_stat=1)
 *   node collect_via_api.js --no-repost              # 排除转载 (copyright_stat!=2)
 *   node collect_via_api.js --interactive            # 强制交互模式
 *
 * 组合示例:
 *   node collect_via_api.js --mp "人民日报" --original-only
 *   node collect_via_api.js --top 10 --start 2026-05-01 --original-only
 *   node collect_via_api.js --all --no-repost --start 2026-04-01
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// ==================== 配置 ====================
const BASE_URL = 'http://150.158.112.193:8001';
const USERNAME = 'admin';
const PASSWORD = 'admin@123';
const CONFIG_FILE = 'export_config.json';
const PAGE_SIZE = 100;
// ==================== 配置结束 ====================

// ── HTTP 工具 ──────────────────────────────────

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

// ── 参数解析 ──────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {
    all: false,
    top: null,
    sample: null,
    mp: [],
    exclude: [],
    start: null,
    end: null,
    originalOnly: false,
    noRepost: false,
    interactive: false,
  };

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

  // 解析日期
  if (opts.start) opts.startUnix = Math.floor(new Date(opts.start + 'T00:00:00+08:00').getTime() / 1000);
  if (opts.end) opts.endUnix = Math.floor(new Date(opts.end + 'T23:59:59+08:00').getTime() / 1000);

  // 如果没有任何参数，默认交互模式
  if (!opts.all && !opts.top && !opts.sample && opts.mp.length === 0 && !opts.interactive) {
    opts.interactive = true;
  }

  return opts;
}

// ── 日期转 Unix ────────────────────────────────

function dateToUnix(dateStr, isEnd) {
  const time = isEnd ? 'T23:59:59+08:00' : 'T00:00:00+08:00';
  return Math.floor(new Date(dateStr + time).getTime() / 1000);
}

function unixToDate(ts) {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

// ── API 操作 ───────────────────────────────────

async function login() {
  const loginBody = `username=${encodeURIComponent(USERNAME)}&password=${encodeURIComponent(PASSWORD)}`;
  const resp = await request(`${BASE_URL}/api/v1/wx/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: loginBody,
  });
  const token = resp.data?.access_token || resp.access_token;
  if (!token) throw new Error('登录失败: ' + JSON.stringify(resp));
  return token;
}

async function getAllAccounts(token) {
  const accounts = [];
  for (let offset = 0; offset < 200; offset += 30) {
    const resp = await request(
      `${BASE_URL}/api/v1/wx/mps?limit=30&offset=${offset}`,
      { headers: { 'Authorization': 'Bearer ' + token } }
    );
    const list = resp.data?.list || [];
    if (list.length === 0) break;
    for (const a of list) {
      accounts.push({
        id: a.id || a.mp_id || '',
        name: a.mp_name || a.name || a.id || 'unknown',
        articleCount: a.article_count || 0,
        syncTime: a.sync_time || 0,
      });
    }
  }
  return accounts;
}

async function fetchArticlesForAccount(token, mpId, startUnix, endUnix, originalOnly, noRepost) {
  const articles = [];
  let offset = 0;
  let stoppedEarly = false;

  while (true) {
    const params = `limit=${PAGE_SIZE}&offset=${offset}&mp_id=${encodeURIComponent(mpId)}`;
    const resp = await request(
      `${BASE_URL}/api/v1/wx/articles?${params}`,
      { headers: { 'Authorization': 'Bearer ' + token } }
    );
    const list = resp.data?.list || [];
    if (list.length === 0) break;

    for (const a of list) {
      // 日期过滤 (利用降序排列的特性提前终止)
      const pt = a.publish_time || 0;
      if (endUnix && pt > endUnix) continue;          // 还没到截止日期，跳过
      if (startUnix && pt < startUnix) { stoppedEarly = true; break; } // 已超出范围，停止

      // 原创过滤
      const cs = a.copyright_stat;
      if (originalOnly && cs !== 1) continue;          // 只要原创
      if (noRepost && cs === 2) continue;              // 排除转载

      articles.push({
        title: a.title || 'untitled',
        url: a.url || a.content_url || '',
        publishTime: pt,
        copyrightStat: cs,
        exported: false,
      });
    }

    if (stoppedEarly) break;
    if (list.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return articles;
}

// ── 交互选择 ──────────────────────────────────

function ask(rl, question) {
  return new Promise(resolve => {
    rl.question(question, ans => resolve(ans.trim()));
  });
}

async function interactiveSelect(accounts, opts) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  // 计算统计
  accounts.sort((a, b) => b.articleCount - a.articleCount);
  const totalArts = accounts.reduce((s, a) => s + a.articleCount, 0);

  console.log(`\n=== 公众号选择 (共 ${accounts.length} 个, ${totalArts.toLocaleString()} 篇文章) ===\n`);

  console.log('  快速选择:');
  console.log('    [a]  全部公众号');
  console.log('    [t]  Top 10 (文章最多)');
  console.log('    [T]  Top 30');
  console.log('    [1/3] 随机 1/3');
  console.log('    [1/2] 随机 1/2');
  console.log('');

  // 显示 Top 15
  console.log('  手动选择 (输入序号/范围，逗号分隔，如: 0,2,5-8):\n');
  accounts.slice(0, 15).forEach((a, i) => {
    const cnt = String(a.articleCount).padStart(6);
    console.log(`    [${String(i).padStart(3)}] ${a.name.substring(0, 30).padEnd(32)} ${cnt} 篇`);
  });
  if (accounts.length > 15) {
    console.log(`    ...  还有 ${accounts.length - 15} 个公众号...`);
  }
  console.log('');

  // 选择范围
  const ans = await ask(rl, '  输入选择 (q=确认): ');

  let selected = [];

  if (ans === 'a') {
    selected = accounts.slice();
  } else if (ans === 't') {
    selected = accounts.slice(0, 10);
  } else if (ans === 'T') {
    selected = accounts.slice(0, 30);
  } else if (ans === '1/3') {
    const n = Math.ceil(accounts.length / 3);
    const shuffled = [...accounts].sort(() => Math.random() - 0.5);
    selected = shuffled.slice(0, n);
  } else if (ans === '1/2') {
    const n = Math.ceil(accounts.length / 2);
    const shuffled = [...accounts].sort(() => Math.random() - 0.5);
    selected = shuffled.slice(0, n);
  } else if (ans && ans !== 'q') {
    // 解析序号: 0,2,5-8,12
    const indices = new Set();
    const parts = ans.split(',');
    for (const part of parts) {
      const range = part.trim().split('-');
      if (range.length === 2) {
        const [s, e] = [parseInt(range[0]), parseInt(range[1])];
        if (!isNaN(s) && !isNaN(e)) {
          for (let j = Math.min(s, e); j <= Math.max(s, e); j++) indices.add(j);
        }
      } else {
        const n = parseInt(range[0]);
        if (!isNaN(n)) indices.add(n);
      }
    }
    selected = [...indices].filter(i => i >= 0 && i < accounts.length).map(i => accounts[i]);
  }

  // 时间过滤
  console.log('\n  时间过滤 (回车跳过):');
  if (!opts.start) {
    const s = await ask(rl, '    起始日期 (如 2026-04-01): ');
    if (s) opts.start = s;
  }
  if (!opts.end) {
    const e = await ask(rl, '    截止日期 (如 2026-05-07): ');
    if (e) opts.end = e;
  }
  if (opts.start) opts.startUnix = dateToUnix(opts.start, false);
  if (opts.end) opts.endUnix = dateToUnix(opts.end, true);

  // 原创过滤
  if (!opts.originalOnly && !opts.noRepost) {
    console.log('\n  内容过滤:');
    const orig = await ask(rl, '    仅原创文章? (y/n, 回车=否): ');
    if (orig.toLowerCase() === 'y') opts.originalOnly = true;
    else {
      const nr = await ask(rl, '    排除转载文章? (y/n, 回车=否): ');
      if (nr.toLowerCase() === 'y') opts.noRepost = true;
    }
  }

  rl.close();

  if (selected.length === 0) {
    console.log('  未选择任何公众号，退出。');
    process.exit(0);
  }

  return { selected, opts };
}

// ── 进度保存 ──────────────────────────────────

function loadExistingProgress() {
  const map = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      const old = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      for (const acct of old) {
        for (const a of acct.articles || []) {
          if (a.exported && a.url) map[a.url] = true;
        }
      }
    } catch (e) { /* ignore */ }
  }
  return map;
}

function saveConfig(config) {
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf-8');
  fs.renameSync(tmp, CONFIG_FILE);
}

// ── 主流程 ────────────────────────────────────

async function main() {
  const opts = parseArgs();

  console.log('╔════════════════════════════════════╗');
  console.log('║  WeRSS 文章 URL 智能采集工具       ║');
  console.log('╚════════════════════════════════════╝\n');

  // 登录
  console.log('登录 WeRSS...');
  const token = await login();
  console.log('Token 获取成功\n');

  // 获取公众号列表
  console.log('获取公众号列表...');
  const accounts = await getAllAccounts(token);
  console.log(`共 ${accounts.length} 个公众号\n`);

  // 确定目标公众号
  let targets = [];

  if (opts.interactive || (opts.mp.length === 0 && !opts.all && !opts.top && !opts.sample)) {
    // 交互模式
    const result = await interactiveSelect(accounts, opts);
    targets = result.selected;
    // 更新 opts
    if (result.opts.start) { opts.start = result.opts.start; opts.startUnix = dateToUnix(opts.start, false); }
    if (result.opts.end) { opts.end = result.opts.end; opts.endUnix = dateToUnix(opts.end, true); }
    opts.originalOnly = result.opts.originalOnly;
    opts.noRepost = result.opts.noRepost;
  } else if (opts.mp.length > 0) {
    // 按名称筛选
    targets = accounts.filter(a => opts.mp.some(m =>
      a.name.includes(m) || (a.id && a.id.includes(m))
    ));
    if (targets.length === 0) {
      console.error(`未找到匹配的公众号: ${opts.mp.join(', ')}`);
      console.log('提示: 使用部分名称匹配，如 --mp "人民日报"');
      process.exit(1);
    }
  } else if (opts.exclude.length > 0) {
    targets = accounts.filter(a => !opts.exclude.some(m =>
      a.name.includes(m) || (a.id && a.id.includes(m))
    ));
  } else if (opts.top) {
    accounts.sort((a, b) => b.articleCount - a.articleCount);
    targets = accounts.slice(0, opts.top);
  } else if (opts.sample) {
    const [num, den] = opts.sample.split('/').map(Number);
    const n = Math.ceil(accounts.length * (num / den));
    const shuffled = [...accounts].sort(() => Math.random() - 0.5);
    targets = shuffled.slice(0, n);
  } else {
    // --all
    targets = accounts.slice();
  }

  if (targets.length === 0) {
    console.error('没有选中任何公众号。');
    process.exit(1);
  }

  // 汇总显示
  const filterDesc = [];
  if (opts.start) filterDesc.push(`从 ${opts.start}`);
  if (opts.end) filterDesc.push(`到 ${opts.end}`);
  if (opts.originalOnly) filterDesc.push('仅原创');
  if (opts.noRepost) filterDesc.push('排除转载');
  const filterStr = filterDesc.length > 0 ? ` (${filterDesc.join(', ')})` : '';

  console.log(`\n目标: ${targets.length} 个公众号${filterStr}\n`);

  // 加载已有进度
  const exportedMap = loadExistingProgress();
  if (Object.keys(exportedMap).length > 0) {
    console.log(`已有导出进度: ${Object.keys(exportedMap).length} 篇已导出\n`);
  }

  // 逐公众号采集
  const config = [];
  let totalArticles = 0;
  let skippedByCopyright = 0;
  let skippedByDate = 0;

  for (let i = 0; i < targets.length; i++) {
    const acct = targets[i];
    process.stdout.write(`\r  [${i + 1}/${targets.length}] ${acct.name.substring(0, 40)}...`);

    const articles = await fetchArticlesForAccount(
      token, acct.id, opts.startUnix, opts.endUnix, opts.originalOnly, opts.noRepost
    );

    // 合并已导出标记
    let keptCount = 0;
    articles.forEach(a => {
      if (exportedMap[a.url]) a.exported = true;
      if (!a.exported) keptCount++;
    });

    if (articles.length > 0) {
      config.push({
        id: acct.id,
        name: acct.name,
        articles: articles,
      });
    }

    totalArticles += articles.length;
    skippedByDate += (acct.articleCount || 0) - articles.length; // 粗略估算

    // 每 5 个公众号输出一次摘要
    if ((i + 1) % 5 === 0) {
      process.stdout.write(`  已采集 ${totalArticles} 篇`);
    }
  }

  // 按文章数排序
  config.sort((a, b) => b.articles.length - a.articles.length);

  // 保存
  saveConfig(config);

  // 创建导出目录
  const sanitize = (s) => s.replace(/[\\/:*?"<>|]/g, '_');
  config.forEach(acct => {
    const dir = path.join('exports', sanitize(acct.name));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  });

  // 汇总报告
  const doneCount = config.reduce((s, a) => s + a.articles.filter(art => art.exported).length, 0);
  const pendingCount = totalArticles - doneCount;

  console.log('\n\n╔════════════════════════════════════╗');
  console.log('║  采集完成                          ║');
  console.log('╚════════════════════════════════════╝');
  console.log(`  公众号数:     ${config.length}`);
  console.log(`  文章总数:     ${totalArticles.toLocaleString()}`);
  console.log(`  已导出:       ${doneCount.toLocaleString()}`);
  console.log(`  待导出:       ${pendingCount.toLocaleString()}`);
  if (opts.originalOnly) console.log(`  过滤方式:     仅原创 (copyright_stat=1)`);
  if (opts.noRepost) console.log(`  过滤方式:     排除转载 (copyright_stat!=2)`);
  if (opts.start) console.log(`  时间范围:     ${opts.start} ~ ${opts.end || '至今'}`);

  // Top 5
  console.log('\n  Top 5 公众号:');
  config.slice(0, 5).forEach((a, i) => {
    const pending = a.articles.filter(art => !art.exported).length;
    console.log(`    ${i + 1}. ${a.name.padEnd(30)} ${a.articles.length} 篇 (待导出 ${pending})`);
  });

  console.log(`\n✅ ${CONFIG_FILE} 已保存`);
  console.log('✅ exports/ 目录已就绪');
  console.log('\n下一步:');
  console.log('  node export_batch.js list      # 查看列表');
  console.log('  node export_batch.js run 0     # 导出指定公众号');
  console.log('  node export_batch.js run all   # 批量导出全部');
}

main().catch(err => {
  console.error('\n❌ 错误:', err.message);
  process.exit(1);
});
