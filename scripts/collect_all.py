"""Phase 1: Collect ALL articles from ALL 156 accounts, exclude reposts (copyright_stat=2).
Saves to export_config.json. Resumable if interrupted.
"""
import urllib.request, json, os, sys, time

BASE = "http://150.158.112.193:8001"
PAGE_SIZE = 100
CONFIG_FILE = "export_config.json"
TMP_FILE = CONFIG_FILE + ".tmp"

# ── Login ──
login_data = b"username=admin&password=admin%40123"
req = urllib.request.Request(f"{BASE}/api/v1/wx/auth/login", data=login_data,
    headers={"Content-Type": "application/x-www-form-urlencoded"})
resp = json.loads(urllib.request.urlopen(req, timeout=15).read())
token = resp["data"]["access_token"]
print("Login OK")

# ── Get all accounts ──
all_accts = []
for offset in range(0, 200, 100):
    r = urllib.request.Request(f"{BASE}/api/v1/wx/mps?limit=100&offset={offset}",
        headers={"Authorization": f"Bearer {token}"})
    resp2 = json.loads(urllib.request.urlopen(r, timeout=15).read())
    batch = resp2["data"]["list"]
    if not batch:
        break
    all_accts.extend(batch)
all_accts.sort(key=lambda x: x["mp_name"])
print(f"Accounts: {len(all_accts)}")

# ── Load existing progress (exported url -> true map) ──
exported_map = {}
existing_ids = set()
if os.path.exists(CONFIG_FILE):
    with open(CONFIG_FILE, "r", encoding="utf-8") as f:
        old = json.load(f)
    for acct in old:
        existing_ids.add(acct["id"])
        for art in acct.get("articles", []):
            if art.get("exported") and art.get("url"):
                exported_map[art["url"]] = True
    print(f"Existing progress: {len(exported_map)} exported, {len(existing_ids)} accounts")

# ── Collect articles for ALL accounts ──
results = []  # [{id, name, articles: [{title, url, publishTime, copyrightStat, exported}]}]
stats = {"total": 0, "original": 0, "repost": 0, "undeclared": 0, "exported": 0}
t0 = time.time()

for idx, a in enumerate(all_accts):
    mp_id = a["id"]
    name = a["mp_name"]
    articles = []
    offset = 0
    acct_orig = 0
    acct_repost = 0
    acct_undec = 0
    page_count = 0

    while True:
        try:
            r2 = urllib.request.Request(
                f"{BASE}/api/v1/wx/articles?limit={PAGE_SIZE}&offset={offset}&mp_id={mp_id}",
                headers={"Authorization": f"Bearer {token}"})
            resp3 = json.loads(urllib.request.urlopen(r2, timeout=30).read())
            lst = resp3.get("data", {}).get("list", [])
            if not lst:
                break
            page_count += 1
            for art in lst:
                cs = art.get("copyright_stat", 0)
                if cs == 2:
                    acct_repost += 1
                    continue  # skip reposts
                url = art.get("url", art.get("content_url", ""))
                article = {
                    "title": art.get("title", "untitled"),
                    "url": url,
                    "publishTime": art.get("publish_time", 0),
                    "copyrightStat": cs,
                    "exported": exported_map.get(url, False),
                }
                if cs == 1:
                    acct_orig += 1
                else:
                    acct_undec += 1
                if article["exported"]:
                    stats["exported"] += 1
                articles.append(article)
            if len(lst) < PAGE_SIZE:
                break
            offset += PAGE_SIZE
            # small delay to be polite to the server
            if page_count % 5 == 0:
                time.sleep(0.05)
        except Exception as e:
            print(f"\n  ERR [{idx}] {name}: page {offset} -> {e}")
            break

    total_acct = acct_orig + acct_repost + acct_undec
    kept = acct_orig + acct_undec
    stats["total"] += kept
    stats["original"] += acct_orig
    stats["repost"] += acct_repost
    stats["undeclared"] += acct_undec

    if articles:
        results.append({"id": mp_id, "name": name, "articles": articles})

    elapsed = time.time() - t0
    pace = elapsed / (idx + 1)
    eta = pace * (len(all_accts) - idx - 1)
    short = name[:20]
    sys.stdout.write(f"\r[{idx+1:3d}/{len(all_accts)}] {short:22s} total={total_acct:4d} kept={kept:4d} (o={acct_orig} r={acct_repost} u={acct_undec})  ETA={eta/60:.0f}min ")
    sys.stdout.flush()

    # save progress every 10 accounts
    if (idx + 1) % 10 == 0:
        results.sort(key=lambda x: -len(x["articles"]))
        with open(TMP_FILE, "w", encoding="utf-8") as f:
            json.dump(results, f, ensure_ascii=False, indent=2)
        os.replace(TMP_FILE, CONFIG_FILE)

# ── Final save ──
results.sort(key=lambda x: -len(x["articles"]))
with open(TMP_FILE, "w", encoding="utf-8") as f:
    json.dump(results, f, ensure_ascii=False, indent=2)
os.replace(TMP_FILE, CONFIG_FILE)

elapsed = time.time() - t0

# ── Report ──
with open("collect_report.txt", "w", encoding="utf-8") as f:
    f.write("=" * 70 + "\n")
    f.write(f"全量采集完成\n")
    f.write(f"时间: {elapsed/60:.1f} 分钟\n")
    f.write(f"公众号: {len(results)} 个 (有文章的)\n")
    f.write(f"文章总数: {stats['total']:,} (排除转载后)\n")
    f.write(f"  - 原创: {stats['original']:,}\n")
    f.write(f"  - 未声明: {stats['undeclared']:,}\n")
    f.write(f"  - 转载(已排除): {stats['repost']:,}\n")
    f.write(f"  - 已导出: {stats['exported']:,}\n")
    pending = stats['total'] - stats['exported']
    f.write(f"  - 待导出: {pending:,}\n")
    f.write(f"\n预计导出时间: ~{pending * 10 // 3600}h ~{pending * 12 // 3600}h ({pending * 10 // 60}min - {pending * 12 // 60}min)\n")
    f.write("=" * 70 + "\n\n")
    f.write("按梯队排列:\n\n")

    for tier_name, threshold in [("Tier 1 (>=300)", 300), ("Tier 2 (100-299)", 100),
                                   ("Tier 3 (10-99)", 10), ("Tier 4 (<10)", 0)]:
        tier = [a for a in results if len(a["articles"]) >= threshold and
                (threshold == 0 or len(a["articles"]) < threshold * 3 if threshold > 0 else True)]
        # Simplify: just group by ranges
        pass

    # Better tier logic
    for a in results:
        n = len(a["articles"])
        pending_n = n - sum(1 for x in a["articles"] if x["exported"])
        tier = "T1" if n >= 300 else "T2" if n >= 100 else "T3" if n >= 10 else "T4"
        f.write(f"[{tier}] {a['name'][:35]:35s} {n:>5} 篇 (待 {pending_n:>5})\n")

print(f"\nDone in {elapsed/60:.1f}min | {stats['total']:,} articles kept | {stats['repost']:,} reposts excluded")
print(f"Pending export: {pending:,} | ~{pending*10//3600}h - {pending*12//3600}h")
print("See collect_report.txt for details.")
