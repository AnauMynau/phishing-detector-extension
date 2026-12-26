"""Draw a reproducible, balanced sample of PhreshPhish pages (BL-07 input).

PhreshPhish (Hugging Face: phreshphish/phreshphish, CC BY 4.0, anti-phishing research only)
stores the HTML that the authors captured from live phishing and benign pages. This script
downloads only as many Parquet shards as it needs, keeps the official train/test split,
and writes gzip JSONL rows {sha256, url, label, target, date, html} for snapshot.mjs.

Nothing here opens a live website: only the dataset files are downloaded.
"""
import argparse
import gzip
import json
import random
import re
from pathlib import Path

import pyarrow.parquet as pq
from huggingface_hub import HfApi, hf_hub_download

REPO = "phreshphish/phreshphish"
COLUMNS = ["sha256", "url", "html", "label", "target", "date", "lang"]
LABELS = {"phish": "phishing", "benign": "legitimate"}


def host_of(url):
    match = re.match(r"^https?://([^/:?#]+)", url or "", re.I)
    return match.group(1).lower() if match else None


def shards(api, split, revision):
    files = [f for f in api.list_repo_files(REPO, repo_type="dataset", revision=revision)
             if f.endswith(".parquet") and re.search(rf"(^|/){split}([-/]|$)", f)]
    if not files:
        raise SystemExit(f"No Parquet shards found for split '{split}' at revision {revision}.")
    return sorted(files)


def sample_split(api, split, per_class, per_host, seed, revision, max_html, cache_dir, n_shards):
    """Take an equal quota from several random shards so the sample spans the collection period."""
    rng = random.Random(f"{seed}-{split}")
    files = shards(api, split, revision)
    rng.shuffle(files)
    quota = -(-per_class // n_shards)
    kept = {"phishing": [], "legitimate": []}
    hosts, seen, used = {}, set(), []
    for name in files:
        if all(len(v) >= per_class for v in kept.values()):
            break
        path = hf_hub_download(REPO, name, repo_type="dataset", revision=revision, cache_dir=cache_dir)
        used.append(name)
        # Shard-level quota first; later shards top up whatever is still missing.
        limit = {k: min(per_class, len(v) + (quota if len(used) <= n_shards else per_class)) for k, v in kept.items()}
        table = pq.read_table(path, columns=COLUMNS)
        order = list(range(table.num_rows))
        rng.shuffle(order)
        labels = table.column("label").to_pylist()
        urls = table.column("url").to_pylist()
        for i in order:
            label = LABELS.get(labels[i])
            if not label or len(kept[label]) >= limit[label]:
                continue
            host = host_of(urls[i])
            if not host or hosts.get(host, 0) >= per_host:
                continue
            row = {c: table.column(c)[i].as_py() for c in COLUMNS}
            html = row.get("html") or ""
            if row["sha256"] in seen or not html.strip() or len(html) > max_html:
                continue
            hosts[host] = hosts.get(host, 0) + 1
            seen.add(row["sha256"])
            kept[label].append({k: row.get(k) for k in ("sha256", "url", "target", "date", "lang")}
                               | {"label": label, "html": html, "shard": name})
            if all(len(kept[k]) >= limit[k] for k in kept):
                break
        del table
        print(f"  {split}: {name} -> phishing {len(kept['phishing'])}, legitimate {len(kept['legitimate'])}", flush=True)
    return kept["phishing"] + kept["legitimate"], used


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=Path("ml/data/phreshphish"))
    parser.add_argument("--train-per-class", type=int, default=5000)
    parser.add_argument("--test-per-class", type=int, default=1500)
    parser.add_argument("--per-host", type=int, default=3, help="Cap pages per hostname to limit near-duplicates")
    parser.add_argument("--max-html-mb", type=float, default=5.0)
    parser.add_argument("--seed", type=int, default=2026)
    parser.add_argument("--revision", default="main", help="Pin a dataset commit for reproducibility")
    parser.add_argument("--cache-dir", default=None)
    parser.add_argument("--shards", type=int, default=4, help="Random shards per split to spread the sample over time")
    args = parser.parse_args()

    api = HfApi()
    revision = args.revision
    if revision == "main":
        revision = api.dataset_info(REPO).sha  # record the exact commit used
    args.out.mkdir(parents=True, exist_ok=True)
    manifest = {"dataset": REPO, "revision": revision, "license": "CC BY 4.0 (anti-phishing research only)",
                "seed": args.seed, "perHost": args.per_host, "splits": {}}
    for split, per_class in (("train", args.train_per_class), ("test", args.test_per_class)):
        rows, used = sample_split(api, split, per_class, args.per_host, args.seed, revision,
                                  int(args.max_html_mb * 1024 * 1024), args.cache_dir, args.shards)
        path = args.out / f"{split}-sample.jsonl.gz"
        with gzip.open(path, "wt", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False, default=str) + "\n")
        manifest["splits"][split] = {"rows": len(rows), "phishing": sum(r["label"] == "phishing" for r in rows),
                                     "legitimate": sum(r["label"] == "legitimate" for r in rows), "shards": used}
    (args.out / "sample-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: {kk: vv for kk, vv in v.items() if kk != "shards"} for k, v in manifest["splits"].items()}))


if __name__ == "__main__":
    main()
