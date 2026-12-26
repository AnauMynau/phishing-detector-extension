"""Turn ml/phreshphish/rf-report.json into tables for the paper (Markdown and LaTeX)."""
import argparse
import json
from pathlib import Path

ROWS = [("accuracy", "Accuracy"), ("balancedAccuracy", "Balanced accuracy"), ("precision", "Precision"),
        ("recall", "Recall (TPR)"), ("f1", "F1"), ("falsePositiveRate", "FPR"), ("rocAuc", "ROC-AUC")]
TARGETS = {"accuracy": ("> 0.93", lambda v: v > 0.93), "falsePositiveRate": ("< 0.03", lambda v: v < 0.03)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, default=Path("ml/phreshphish/rf-report.json"))
    parser.add_argument("--top-features", type=int, default=10)
    args = parser.parse_args()
    r = json.loads(args.report.read_text(encoding="utf-8"))
    t, ci = r["test"], r["test95ci"]
    md = [f"Held-out test: {r['testRows']} pages ({r['testPhishing']} phishing) from {r['testGroups']} site groups; "
          f"train: {r['trainRows']} pages from {r['trainGroups']} groups. Threshold {r['threshold']['value']:.3f} "
          f"(out-of-fold FPR ≤ {r['threshold']['maxOutOfFoldFpr']}). 95% CI: group bootstrap.", "",
          "| Metric | Value | 95% CI | Target |", "|---|---|---|---|"]
    tex = [r"\begin{tabular}{lrrl}", r"\toprule", r"Metric & Value & 95\% CI & Target \\", r"\midrule"]
    for key, name in ROWS:
        target = TARGETS.get(key)
        status = f"{target[0]} {'✓' if target[1](t[key]) else '✗'}" if target else ""
        md.append(f"| {name} | {t[key]:.4f} | {ci[key][0]:.4f}–{ci[key][1]:.4f} | {status} |")
        tex.append(f"{name} & {t[key]:.4f} & [{ci[key][0]:.4f}, {ci[key][1]:.4f}] & {target[0] if target else ''} \\\\")
    c = t["confusion"]
    md += ["", f"Confusion matrix: TP {c['tp']}, FN {c['fn']}, FP {c['fp']}, TN {c['tn']}.", "",
           "| Feature | Permutation importance (Δ balanced acc.) | MDI |", "|---|---|---|"]
    for item in r["importance"][:args.top_features]:
        md.append(f"| `{item['feature']}` | {item['permutationMean']:.4f} ± {item['permutationStd']:.4f} | {item['mdi']:.4f} |")
    tex += [r"\bottomrule", r"\end{tabular}"]
    print("\n".join(md))
    print("\n% LaTeX\n" + "\n".join(tex))


if __name__ == "__main__":
    main()
