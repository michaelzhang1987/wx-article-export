/**
 * Generate HTML report of repost articles whose titles don't match any downloaded article.
 * Output: repost_unmatched.html
 */
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

const BASE = 'http://150.158.112.193:8001';
const CONFIG_FILE = 'export_config.json';
const PAGE_SIZE = 100;

function apiRequest(urlPath, token) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE);
    const mod = url.protocol === 'https:' ? https : http;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const req = mod.request(url, { method: 'GET', headers, timeout: 30000 }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.end();
  });
}

function postForm(urlPath, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE);
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000 }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(body);
    req.end();
  });
}

function normalizeTitle(t) {
  return (t || '').replace(/\s/g, '').toLowerCase();
}

function normalizeTitlePrefix(t, len) {
  return normalizeTitle(t).substring(0, len);
}

(async () => {
  // 1. Login
  const loginResp = await postForm('/api/v1/wx/auth/login', 'username=admin&password=admin%40123');
  if (!loginResp.data || !loginResp.data.access_token) {
    console.error('Login failed:', JSON.stringify(loginResp).substring(0, 200));
    process.exit(1);
  }
  const token = loginResp.data.access_token;
  console.log('Login OK');

  // 2. Get all accounts
  const allAccts = [];
  for (let offset = 0; offset < 200; offset += 100) {
    const r = await apiRequest(`/api/v1/wx/mps?limit=100&offset=${offset}`, token);
    if (!r.data || !r.data.list) {
      console.error(`MPS API error at offset ${offset}:`, JSON.stringify(r).substring(0, 200));
      break;
    }
    const batch = r.data.list;
    if (!batch || batch.length === 0) break;
    allAccts.push(...batch);
  }
  console.log(`Accounts: ${allAccts.length}`);

  // 3. Load downloaded titles from export_config.json
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
  const downloadedTitles = new Set();
  const downloadedPrefix60 = new Set();
  for (const acct of cfg) {
    for (const art of acct.articles) {
      if (art.exported) {
        const t = art.title || '';
        downloadedTitles.add(normalizeTitle(t));
        downloadedPrefix60.add(normalizeTitlePrefix(t, 60));
      }
    }
  }
  console.log(`Downloaded unique titles: ${downloadedTitles.size}`);

  // 4. Fetch ALL reposts from ALL accounts
  const reposts = [];
  let totalReposts = 0;

  for (let ai = 0; ai < allAccts.length; ai++) {
    const a = allAccts[ai];
    let offset = 0;
    while (true) {
      try {
        const r = await apiRequest(`/api/v1/wx/articles?limit=${PAGE_SIZE}&offset=${offset}&mp_id=${a.id}`, token);
        const lst = r.data.list;
        if (!lst || lst.length === 0) break;
        for (const art of lst) {
          if (art.copyright_stat === 2) {
            totalReposts++;
            reposts.push({
              acctName: a.mp_name,
              acctId: a.id,
              title: art.title || 'untitled',
              url: art.url || art.content_url || '',
              publishTime: art.publish_time || 0,
            });
          }
        }
        if (lst.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      } catch (e) {
        console.error(`ERR ${a.mp_name}: ${e.message}`);
        break;
      }
    }
    if ((ai + 1) % 20 === 0) {
      process.stdout.write(`\rFetched ${ai+1}/${allAccts.length} accounts, ${totalReposts} reposts so far...`);
    }
  }
  console.log(`\nTotal reposts: ${totalReposts}`);

  // 5. Cross-reference: find reposts WITHOUT title match in downloads
  const unmatched = [];
  for (const rp of reposts) {
    const nt = normalizeTitle(rp.title);
    const nt60 = normalizeTitlePrefix(rp.title, 60);
    if (!downloadedTitles.has(nt) && !downloadedPrefix60.has(nt60)) {
      unmatched.push(rp);
    }
  }
  console.log(`Unmatched reposts: ${unmatched.length}`);

  // 6. Sort by account name then publishTime desc
  unmatched.sort((a, b) => a.acctName.localeCompare(b.acctName) || (b.publishTime - a.publishTime));

  // 7. Group by account for summary
  const byAccount = {};
  for (const r of unmatched) {
    if (!byAccount[r.acctName]) byAccount[r.acctName] = [];
    byAccount[r.acctName].push(r);
  }

  // 8. Generate HTML
  const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
  let html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>转载文章 - 标题未匹配 (${unmatched.length}篇)</title>
<style>
  body { font-family: -apple-system, 'Microsoft YaHei', sans-serif; margin: 20px; background: #f5f5f5; }
  h1 { color: #333; border-bottom: 2px solid #e74c3c; padding-bottom: 10px; }
  .summary { background: #fff; padding: 15px 20px; border-radius: 8px; margin: 15px 0; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
  .summary table { border-collapse: collapse; font-size: 14px; }
  .summary td { padding: 4px 12px; }
  .summary td:first-child { color: #888; text-align: right; }
  .summary td:last-child { font-weight: bold; }
  .by-account { margin: 20px 0; }
  .account-block { background: #fff; margin: 15px 0; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); overflow: hidden; }
  .account-header { background: #2c3e50; color: #fff; padding: 10px 15px; font-size: 15px; font-weight: bold; cursor: pointer; display: flex; justify-content: space-between; }
  .account-header .count { color: #e74c3c; }
  .article-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .article-table th { background: #f8f9fa; padding: 8px 10px; text-align: left; border-bottom: 2px solid #dee2e6; position: sticky; top: 0; }
  .article-table td { padding: 6px 10px; border-bottom: 1px solid #eee; }
  .article-table tr:hover { background: #f0f4ff; }
  .article-table a { color: #2980b9; text-decoration: none; }
  .article-table a:hover { text-decoration: underline; }
  .article-table .idx { color: #aaa; text-align: right; width: 40px; }
  .article-table .title { max-width: 500px; word-break: break-all; }
  .article-table .time { white-space: nowrap; color: #888; width: 110px; }
  .filter-bar { margin: 15px 0; }
  .filter-bar input { padding: 8px 12px; border: 1px solid #ccc; border-radius: 4px; width: 300px; font-size: 14px; }
  .filter-bar input:focus { outline: none; border-color: #2980b9; }
  .hidden { display: none; }
</style>
</head>
<body>
<h1>转载文章 — 标题未匹配已下载内容</h1>
<p style="color:#888;">这些转载文章的内容标题，在已下载的原创/未声明文章中 <strong style="color:#e74c3c;">找不到对应</strong>，属于"仅转载渠道可见"的内容。</p>

<div class="summary">
<table>
<tr><td>转载文章总数</td><td>${totalReposts.toLocaleString()} 篇</td></tr>
<tr><td>标题匹配已下载</td><td>${(totalReposts - unmatched.length).toLocaleString()} 篇</td></tr>
<tr><td style="color:#e74c3c;">标题未匹配（独有）</td><td style="color:#e74c3c;">${unmatched.length.toLocaleString()} 篇</td></tr>
<tr><td>涉及公众号</td><td>${Object.keys(byAccount).length} 个</td></tr>
<tr><td>生成时间</td><td>${now}</td></tr>
</table>
</div>

<div class="filter-bar">
  <input type="text" id="filterInput" placeholder="搜索标题或公众号名称..." oninput="filterTable()">
  <span id="resultCount" style="margin-left:10px; color:#888; font-size:14px;"></span>
</div>

<div class="by-account">
`;

  // Sort accounts by unmatched count descending
  const sortedAccounts = Object.entries(byAccount).sort((a, b) => b[1].length - a[1].length);

  for (const [acctName, articles] of sortedAccounts) {
    html += `<div class="account-block" data-acct="${escapeHtml(acctName)}">
  <div class="account-header" onclick="toggleBlock(this)">
    <span>${escapeHtml(acctName)}</span>
    <span class="count">${articles.length} 篇</span>
  </div>
  <table class="article-table">
    <thead><tr><th class="idx">#</th><th class="title">标题</th><th class="time">发布时间</th></tr></thead>
    <tbody>`;
    for (let i = 0; i < articles.length; i++) {
      const art = articles[i];
      const timeStr = art.publishTime ? new Date(art.publishTime * 1000).toISOString().substring(0, 10) : '-';
      html += `
      <tr data-search="${escapeHtml(art.title)} ${escapeHtml(art.acctName)}">
        <td class="idx">${i + 1}</td>
        <td class="title"><a href="${escapeHtml(art.url)}" target="_blank">${escapeHtml(art.title)}</a></td>
        <td class="time">${timeStr}</td>
      </tr>`;
    }
    html += `</tbody></table></div>`;
  }

  html += `
</div>

<script>
function escapeHtml(s) { return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function toggleBlock(header) {
  const table = header.nextElementSibling;
  table.style.display = table.style.display === 'none' ? '' : 'none';
}

function filterTable() {
  const q = document.getElementById('filterInput').value.toLowerCase().trim();
  const blocks = document.querySelectorAll('.account-block');
  let visibleBlocks = 0, visibleRows = 0;
  blocks.forEach(block => {
    let blockVisible = false;
    const rows = block.querySelectorAll('tbody tr');
    rows.forEach(row => {
      const text = row.getAttribute('data-search').toLowerCase();
      if (!q || text.includes(q)) {
        row.classList.remove('hidden');
        visibleRows++;
        blockVisible = true;
      } else {
        row.classList.add('hidden');
      }
    });
    block.classList.toggle('hidden', !blockVisible);
    if (blockVisible) visibleBlocks++;
  });
  document.getElementById('resultCount').textContent =
    (q ? '匹配 ' + visibleRows + ' 篇文章，' + visibleBlocks + ' 个公众号' : '');
}
</script>
</body>
</html>`;

  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  fs.writeFileSync('repost_unmatched.html', html, 'utf-8');
  console.log(`\nDone! Saved repost_unmatched.html (${unmatched.length} unmatched reposts)`);
  console.log(`Top accounts with most unmatched reposts:`);
  for (const [name, arts] of sortedAccounts.slice(0, 15)) {
    console.log(`  ${name}: ${arts.length}`);
  }
})();
