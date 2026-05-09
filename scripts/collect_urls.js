/**
 * 公众号文章URL采集 (RSS - 无需登录)
 * 用法: node collect_urls.js
 * 输出: export_config.json (每公众号约8-10篇近期文章)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

// ==================== 配置 ====================
const BASE_URL = 'http://150.158.112.193:8001';
// ==================== 配置结束 ====================

function fetch(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { timeout: 15000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', reject).on('timeout', function() { this.destroy(); resolve(''); });
  });
}

async function getAccountIds() {
  const allIds = [];
  let offset = 0;
  while (true) {
    process.stdout.write(`\r  获取公众号列表... offset=${offset} 已获取=${allIds.length}`);
    const rss = await fetch(`${BASE_URL}/rss?limit=30&offset=${offset}`);
    const items = rss.split('<item>').slice(1);
    for (const item of items) {
      const idMatch = item.match(/<id>([^<]+)<\/id>/);
      const titleMatch = item.match(/<title>([^<]+)<\/title>/);
      if (idMatch) allIds.push({ id: idMatch[1], name: titleMatch ? titleMatch[1] : idMatch[1] });
    }
    if (items.length < 30) break;
    offset += 30;
  }
  console.log(`\r  公众号总数: ${allIds.length}                     `);
  return allIds;
}

async function getArticlesForAccount(accountId) {
  const rss = await fetch(`${BASE_URL}/rss/${accountId}`);
  const items = rss.split('<item>').slice(1);
  const articles = [];
  for (const item of items) {
    const linkMatch = item.match(/<link>([^<]+)<\/link>/);
    const titleMatch = item.match(/<title>([^<]+)<\/title>/);
    if (linkMatch && linkMatch[1].includes('mp.weixin.qq.com')) {
      articles.push({ title: titleMatch ? titleMatch[1] : 'untitled', url: linkMatch[1] });
    }
  }
  return articles;
}

async function main() {
  console.log('=== 微信公众号文章URL采集 (RSS) ===\n');

  // 加载已有进度
  let existingMap = {};
  if (fs.existsSync('export_config.json')) {
    try {
      const old = JSON.parse(fs.readFileSync('export_config.json', 'utf-8'));
      old.forEach(acct => {
        acct.articles.forEach(a => { if (a.exported) existingMap[a.url] = true; });
      });
      console.log(`已有进度: ${Object.keys(existingMap).length} 篇已导出\n`);
    } catch(e) {}
  }

  const accounts = await getAccountIds();
  console.log('\n正在采集各公众号文章...\n');

  const config = [];
  for (let i = 0; i < accounts.length; i++) {
    process.stdout.write(`\r  文章采集: ${i+1}/${accounts.length} ${accounts[i].name.substring(0, 35)}`);
    try {
      const arts = await getArticlesForAccount(accounts[i].id);
      if (arts.length > 0) {
        arts.forEach(a => { a.exported = !!existingMap[a.url]; });
        config.push({ id: accounts[i].id, name: accounts[i].name, articles: arts });
      }
    } catch(e) {}
    if (i % 20 === 19) await new Promise(r => setTimeout(r, 200));
  }

  config.sort((a, b) => b.articles.length - a.articles.length);
  const total = config.reduce((s, a) => s + a.articles.length, 0);
  console.log(`\r  完成: ${config.length} 个公众号, ${total} 篇文章\n`);

  fs.writeFileSync('export_config.json', JSON.stringify(config, null, 2), 'utf-8');

  config.forEach(acct => {
    const dir = path.join('exports', acct.name.replace(/[\\/:*?"<>|]/g, '_'));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  });

  console.log('✅ export_config.json 已生成');
  console.log('✅ exports/ 目录已就绪');
  console.log('\n接下来: node export_batch.js list     # 查看列表');
  console.log('         node export_batch.js run 0    # 导出第0个公众号');
}

main().catch(console.error);
