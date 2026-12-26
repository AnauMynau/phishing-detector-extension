"""Train the Random Forest on PhreshPhish observations and export it in the extension format.

Input: train.jsonl / test.jsonl from snapshot.mjs (21 schema-1.0.0 features, site groups that
never overlap). Hyperparameters and the decision threshold are chosen only on the training
part with GroupKFold; the PhreshPhish test split is used once for the final evaluation.

Outputs
  --model    JSON in the format of extension/core/infer.js (trees of f/t/l/r/p + threshold),
             packaged into extension/core/model.js by package.mjs
  --vectors  parity vectors: inputs and scikit-learn probabilities for the JS parity test
  --report   metrics with group-bootstrap 95% CIs, confusion matrix, importances

Feature attributions in the extension are Saabas path contributions, not SHAP values.
"""
import argparse
import datetime as dt
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from prepare_dataset import SCHEMA_PATH, validate_rows  # noqa: E402

MAX_MODEL_BYTES = 2 * 1024 * 1024  # PC-2


def load(path, schema):
    raw = Path(path).read_bytes()
    rows = validate_rows([json.loads(l) for l in raw.decode("utf-8-sig").splitlines() if l.strip()], schema)
    X = np.array([r["features"] for r in rows], dtype=np.float64)
    y = np.array([1 if r["label"] == "phishing" else 0 for r in rows])
    g = np.array([r["siteGroup"] for r in rows])
    return X, y, g, hashlib.sha256(raw).hexdigest()


def metrics(y, prob, threshold):
    pred = (prob >= threshold).astype(int)
    tp = int(((pred == 1) & (y == 1)).sum()); tn = int(((pred == 0) & (y == 0)).sum())
    fp = int(((pred == 1) & (y == 0)).sum()); fn = int(((pred == 0) & (y == 1)).sum())
    div = lambda a, b: a / b if b else float("nan")
    recall, spec, precision = div(tp, tp + fn), div(tn, tn + fp), div(tp, tp + fp)
    return {"accuracy": div(tp + tn, len(y)), "balancedAccuracy": (recall + spec) / 2, "precision": precision,
            "recall": recall, "f1": div(2 * precision * recall, precision + recall),
            "falsePositiveRate": div(fp, fp + tn), "rocAuc": float(roc_auc_score(y, prob)) if len(set(y)) == 2 else float("nan"),
            "confusion": {"tp": tp, "tn": tn, "fp": fp, "fn": fn}}


def bootstrap(y, prob, groups, threshold, iterations, seed):
    rng = np.random.default_rng(seed)
    unique = np.unique(groups)
    index = {k: np.flatnonzero(groups == k) for k in unique}
    keys = ["accuracy", "balancedAccuracy", "precision", "recall", "f1", "falsePositiveRate", "rocAuc"]
    out = {k: [] for k in keys}
    for _ in range(iterations):
        idx = np.concatenate([index[k] for k in rng.choice(unique, len(unique))])
        if len(set(y[idx])) < 2:
            continue
        m = metrics(y[idx], prob[idx], threshold)
        for k in keys:
            out[k].append(m[k])
    return {k: [float(np.nanpercentile(v, 2.5)), float(np.nanpercentile(v, 97.5))] for k, v in out.items()}


def choose_threshold(y, prob, max_fpr):
    best = None
    for t in np.unique(np.concatenate([prob, [0.5]])):
        m = metrics(y, prob, t)
        if m["falsePositiveRate"] <= max_fpr and (best is None or m["balancedAccuracy"] > best[1]):
            best = (float(t), m["balancedAccuracy"])
    return best[0] if best else 0.5


def export(model):
    trees = []
    for est in model.estimators_:
        t = est.tree_
        v = t.value[:, 0, :]
        p = v[:, list(est.classes_).index(1)] / v.sum(axis=1)
        trees.append({"f": [int(x) for x in t.feature], "t": [float(x) for x in t.threshold],
                      "l": [int(x) for x in t.children_left], "r": [int(x) for x in t.children_right],
                      "p": [float(x) for x in p]})
    return trees


def js_predict(trees, x):
    total = 0.0
    for t in trees:
        n = 0
        while t["l"][n] != -1:
            n = t["l"][n] if x[t["f"][n]] <= t["t"][n] else t["r"][n]
        total += t["p"][n]
    return total / len(trees)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--train", type=Path, default=Path("ml/data/phreshphish/train.jsonl"))
    ap.add_argument("--test", type=Path, default=Path("ml/data/phreshphish/test.jsonl"))
    ap.add_argument("--model", type=Path, default=Path("ml/data/phreshphish/model.json"))
    ap.add_argument("--vectors", type=Path, default=Path("ml/phreshphish/parity-vectors.json"))
    ap.add_argument("--report", type=Path, default=Path("ml/phreshphish/rf-report.json"))
    ap.add_argument("--max-fpr", type=float, default=0.02, help="Out-of-fold FPR target for the threshold (goal: test FPR < 3%%)")
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--bootstrap", type=int, default=10000)
    ap.add_argument("--quick", action="store_true", help="One small configuration, for tests")
    args = ap.parse_args()

    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    names = [f["name"] for f in schema["features"]]
    Xtr, ytr, gtr, htr = load(args.train, schema)
    Xte, yte, gte, hte = load(args.test, schema)
    if set(gtr) & set(gte):
        raise SystemExit("Train and test share site groups.")

    # Leaf caps keep the packaged model within the 2 MB budget (PC-2) and inference fast (PC-3).
    grid = ([{"n_estimators": 20, "max_leaf_nodes": 32, "min_samples_leaf": 2}] if args.quick else
            [{"n_estimators": n, "max_leaf_nodes": leaves, "min_samples_leaf": leaf, "max_features": "sqrt"}
             for n in (100, 150) for leaves in (64, 128, 256) for leaf in (1, 5)])
    folds = GroupKFold(n_splits=min(5, len(np.unique(gtr))))
    results = []
    for params in grid:
        oof = np.zeros(len(ytr))
        for a, b in folds.split(Xtr, ytr, gtr):
            m = RandomForestClassifier(random_state=args.seed, n_jobs=-1, class_weight="balanced", **params).fit(Xtr[a], ytr[a])
            oof[b] = m.predict_proba(Xtr[b])[:, 1]
        est_bytes = 60 * params["n_estimators"] * (2 * params["max_leaf_nodes"] - 1)
        results.append({"params": params, "oofRocAuc": float(roc_auc_score(ytr, oof)), "estimatedBytes": est_bytes, "oof": oof})
        print(f"  {params}: OOF ROC-AUC {results[-1]['oofRocAuc']:.4f}")
    fitting = [r for r in results if r["estimatedBytes"] <= MAX_MODEL_BYTES] or results
    best = max(fitting, key=lambda r: r["oofRocAuc"])
    threshold = choose_threshold(ytr, best["oof"], args.max_fpr)

    model = RandomForestClassifier(random_state=args.seed, n_jobs=-1, class_weight="balanced", **best["params"]).fit(Xtr, ytr)
    trees = export(model)
    prob = model.predict_proba(Xte)[:, 1]
    mine = np.array([js_predict(trees, x) for x in Xte])
    if np.max(np.abs(mine - prob)) > 1e-12:
        raise SystemExit("Exported trees do not reproduce scikit-learn.")

    now = dt.datetime.now(dt.timezone.utc)
    model_json = {"schemaVersion": schema["version"], "modelVersion": f"phreshphish-rf-{now:%Y%m%d}",
                  "threshold": threshold, "placeholder": False, "trees": trees}
    text = json.dumps(model_json, separators=(",", ":"))
    if len(text) > MAX_MODEL_BYTES:
        raise SystemExit(f"Model is {len(text)} bytes, above the 2 MB budget; lower max_leaf_nodes.")
    args.model.parent.mkdir(parents=True, exist_ok=True)
    args.model.write_text(text + "\n", encoding="utf-8")

    rng = np.random.default_rng(args.seed)
    pick = rng.choice(len(Xte), size=min(2000, len(Xte)), replace=False)
    vectors = Xte[np.sort(pick)]
    args.vectors.parent.mkdir(parents=True, exist_ok=True)
    args.vectors.write_text(json.dumps({"modelVersion": model_json["modelVersion"], "threshold": threshold,
                                        "x": vectors.astype(int).tolist(),
                                        "p": model.predict_proba(vectors)[:, 1].tolist()}) + "\n", encoding="utf-8")

    imp = permutation_importance(model, Xte, yte, scoring="balanced_accuracy", n_repeats=10, random_state=args.seed, n_jobs=-1)
    report = {
        "kind": "rf_evaluation_report", "dataset": "PhreshPhish (CC BY 4.0), official train/test split, sampled",
        "generatedAt": now.isoformat(), "featureSchemaVersion": schema["version"], "trainSha256": htr, "testSha256": hte,
        "trainRows": int(len(ytr)), "trainPhishing": int(ytr.sum()), "trainGroups": int(len(np.unique(gtr))),
        "testRows": int(len(yte)), "testPhishing": int(yte.sum()), "testGroups": int(len(np.unique(gte))),
        "search": [{k: v for k, v in r.items() if k != "oof"} for r in results], "selected": best["params"],
        "threshold": {"value": threshold, "maxOutOfFoldFpr": args.max_fpr, "outOfFold": metrics(ytr, best["oof"], threshold)},
        "test": metrics(yte, prob, threshold), "test95ci": bootstrap(yte, prob, gte, threshold, args.bootstrap, args.seed),
        "importance": sorted([{"feature": n, "permutationMean": float(a), "permutationStd": float(s), "mdi": float(m)}
                              for n, a, s, m in zip(names, imp.importances_mean, imp.importances_std, model.feature_importances_)],
                             key=lambda r: -r["permutationMean"]),
        "modelBytes": len(text), "trees": len(trees), "nodes": sum(len(t["p"]) for t in trees),
        "note": "Attributions shown in the extension are Saabas path contributions, not SHAP values.",
    }
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    t = report["test"]
    print(f"Test: accuracy {t['accuracy']:.4f}, FPR {t['falsePositiveRate']:.4f}, recall {t['recall']:.4f}, "
          f"ROC-AUC {t['rocAuc']:.4f}; threshold {threshold:.4f}; model {len(text) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
