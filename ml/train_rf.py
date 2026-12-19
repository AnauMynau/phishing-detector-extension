"""Train the Random Forest, evaluate it on the held-out group split and export it for the browser.

Inputs are the train/test files written by prepare_dataset.py (site groups never overlap).
Outputs:
  * the browser model (JSON trees, float64 thresholds and node values),
  * an evaluation report (metrics with group-bootstrap 95% CIs, confusion matrix, importances),
  * parity vectors: inputs with Python probabilities and path contributions, which the
    JavaScript test must reproduce within 1e-6.

Path contributions follow Saabas' decomposition of a tree prediction along its decision path
(prediction = root value + sum of value changes per split feature), averaged over trees.
They are not SHAP values.
"""
import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

from prepare_dataset import SCHEMA_PATH, validate_rows

MODEL_KIND = "random_forest_phishing_classifier"
MODEL_FORMAT = 1


def load(path, schema):
    raw = Path(path).read_bytes()
    rows = validate_rows([json.loads(line) for line in raw.decode("utf-8-sig").splitlines() if line.strip()], schema)
    X = np.array([row["features"] for row in rows], dtype=np.float64)
    y = np.array([1 if row["label"] == "phishing" else 0 for row in rows], dtype=np.int64)
    groups = np.array([row["siteGroup"] for row in rows])
    return X, y, groups, hashlib.sha256(raw).hexdigest()


def confusion(y, predicted):
    tp = int(((predicted == 1) & (y == 1)).sum())
    tn = int(((predicted == 0) & (y == 0)).sum())
    fp = int(((predicted == 1) & (y == 0)).sum())
    fn = int(((predicted == 0) & (y == 1)).sum())
    return tp, tn, fp, fn


def metrics(y, probability, threshold):
    predicted = (probability >= threshold).astype(np.int64)
    tp, tn, fp, fn = confusion(y, predicted)
    safe = lambda a, b: a / b if b else float("nan")
    recall, specificity = safe(tp, tp + fn), safe(tn, tn + fp)
    precision = safe(tp, tp + fp)
    result = {
        "accuracy": safe(tp + tn, len(y)), "balancedAccuracy": (recall + specificity) / 2,
        "precision": precision, "recall": recall, "f1": safe(2 * precision * recall, precision + recall),
        "falsePositiveRate": safe(fp, fp + tn), "falseNegativeRate": safe(fn, fn + tp),
        "confusion": {"tp": tp, "tn": tn, "fp": fp, "fn": fn},
    }
    result["rocAuc"] = float(roc_auc_score(y, probability)) if len(set(y.tolist())) == 2 else float("nan")
    return result


def group_bootstrap(y, probability, groups, threshold, iterations, seed):
    # Resample whole site groups: pages of one site are not independent observations.
    rng = np.random.default_rng(seed)
    unique = np.unique(groups)
    index_by_group = {g: np.flatnonzero(groups == g) for g in unique}
    keys = ["accuracy", "balancedAccuracy", "precision", "recall", "f1", "falsePositiveRate", "rocAuc"]
    samples = {key: [] for key in keys}
    for _ in range(iterations):
        chosen = rng.choice(unique, size=len(unique), replace=True)
        idx = np.concatenate([index_by_group[g] for g in chosen])
        if len(set(y[idx].tolist())) < 2:
            continue
        m = metrics(y[idx], probability[idx], threshold)
        for key in keys:
            samples[key].append(m[key])
    return {key: [float(np.nanpercentile(v, 2.5)), float(np.nanpercentile(v, 97.5))] for key, v in samples.items()}


def choose_threshold(y, probability, max_fpr):
    # Highest balanced accuracy among thresholds whose out-of-fold FPR stays within the target.
    best = None
    for threshold in np.unique(np.concatenate([probability, [0.5]])):
        m = metrics(y, probability, threshold)
        if m["falsePositiveRate"] <= max_fpr and (best is None or m["balancedAccuracy"] > best[1]):
            best = (float(threshold), m["balancedAccuracy"])
    return best[0] if best else 0.5


def search(X, y, groups, grid, folds, seed):
    splitter = GroupKFold(n_splits=folds)
    results = []
    for params in grid:
        oof = np.zeros(len(y))
        for train_idx, valid_idx in splitter.split(X, y, groups):
            model = RandomForestClassifier(random_state=seed, n_jobs=-1, class_weight="balanced", **params)
            model.fit(X[train_idx], y[train_idx])
            oof[valid_idx] = model.predict_proba(X[valid_idx])[:, 1]
        results.append({"params": params, "rocAuc": float(roc_auc_score(y, oof)), "oof": oof})
    return max(results, key=lambda r: r["rocAuc"]), [{"params": r["params"], "rocAuc": r["rocAuc"]} for r in results]


def tree_arrays(estimator):
    tree = estimator.tree_
    value = tree.value[:, 0, :]
    value = value / value.sum(axis=1, keepdims=True)
    classes = list(estimator.classes_)
    positive = classes.index(1)
    leaf = tree.children_left == -1
    return {
        "feature": [int(f) if not l else -1 for f, l in zip(tree.feature, leaf)],
        "threshold": [float(t) if not l else 0.0 for t, l in zip(tree.threshold, leaf)],
        "left": [int(c) for c in tree.children_left],
        "right": [int(c) for c in tree.children_right],
        "value": [float(v) for v in value[:, positive]],
    }


def predict_with_contributions(trees, x):
    """Reference implementation mirrored by extension/core/rf.js (same order of operations)."""
    total, bias = 0.0, 0.0
    contributions = [0.0] * len(x)
    for tree in trees:
        node = 0
        bias += tree["value"][0]
        while tree["left"][node] != -1:
            feature = tree["feature"][node]
            child = tree["left"][node] if x[feature] <= tree["threshold"][node] else tree["right"][node]
            contributions[feature] += tree["value"][child] - tree["value"][node]
            node = child
        total += tree["value"][node]
    n = len(trees)
    return total / n, bias / n, [c / n for c in contributions]


def random_vectors(schema, count, seed):
    rng = np.random.default_rng(seed)
    out = []
    for _ in range(count):
        row = []
        for feature in schema["features"]:
            low, high = feature["min"], feature["max"]
            # Mostly small values, as on real pages, with occasional extremes.
            value = int(min(high, max(low, round(rng.exponential(5)) + low))) if rng.random() < 0.9 else int(rng.integers(low, high + 1))
            row.append(value)
        out.append(row)
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--train", required=True, type=Path)
    parser.add_argument("--test", required=True, type=Path)
    parser.add_argument("--model", required=True, type=Path, help="Browser model JSON output")
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--vectors", required=True, type=Path, help="Parity vectors JSON output")
    parser.add_argument("--max-fpr", type=float, default=0.02, help="Out-of-fold FPR target used to pick the threshold")
    parser.add_argument("--folds", type=int, default=5)
    parser.add_argument("--seed", type=int, default=2026)
    parser.add_argument("--bootstrap", type=int, default=10000)
    parser.add_argument("--quick", action="store_true", help="Small grid for pipeline tests")
    args = parser.parse_args()

    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    names = [f["name"] for f in schema["features"]]
    X_train, y_train, g_train, train_hash = load(args.train, schema)
    X_test, y_test, g_test, test_hash = load(args.test, schema)
    if set(g_train.tolist()) & set(g_test.tolist()):
        raise SystemExit("Train and test share site groups; regenerate the split with prepare_dataset.py.")

    if args.quick:
        grid = [{"n_estimators": 20, "max_depth": 6, "min_samples_leaf": 2}]
    else:
        grid = [{"n_estimators": n, "max_depth": d, "min_samples_leaf": leaf, "max_features": "sqrt"}
                for n in (100, 200) for d in (12, 16, None) for leaf in (1, 3)]
    folds = min(args.folds, len(np.unique(g_train)))
    best, search_log = search(X_train, y_train, g_train, grid, folds, args.seed)
    threshold = choose_threshold(y_train, best["oof"], args.max_fpr)

    model = RandomForestClassifier(random_state=args.seed, n_jobs=-1, class_weight="balanced", **best["params"])
    model.fit(X_train, y_train)
    trees = [tree_arrays(e) for e in model.estimators_]
    probability = model.predict_proba(X_test)[:, 1]

    # Our exported trees must reproduce scikit-learn before anything is written.
    mine = np.array([predict_with_contributions(trees, x)[0] for x in X_test])
    if np.max(np.abs(mine - probability)) > 1e-12:
        raise SystemExit("Exported trees do not reproduce scikit-learn predict_proba.")

    test_metrics = metrics(y_test, probability, threshold)
    importance = permutation_importance(model, X_test, y_test, scoring="balanced_accuracy",
                                        n_repeats=10, random_state=args.seed, n_jobs=-1)
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    model_json = {
        "kind": MODEL_KIND, "format": MODEL_FORMAT, "featureSchemaVersion": schema["version"], "featureNames": names,
        "threshold": threshold, "positiveClass": "phishing", "trainedAt": now,
        "trainSha256": train_hash, "params": best["params"], "trees": trees,
    }
    model_text = json.dumps(model_json, separators=(",", ":"))
    args.model.parent.mkdir(parents=True, exist_ok=True)
    args.model.write_text(model_text + "\n", encoding="utf-8")

    vectors = [x.astype(int).tolist() for x in X_test[:2000]] + random_vectors(schema, 500, args.seed)
    cases = []
    for x in vectors:
        p, bias, contributions = predict_with_contributions(trees, x)
        cases.append({"features": x, "probability": p, "bias": bias, "contributions": contributions})
    sk = model.predict_proba(np.array(vectors, dtype=np.float64))[:, 1]
    for case, reference in zip(cases, sk):
        case["sklearnProbability"] = float(reference)
    args.vectors.parent.mkdir(parents=True, exist_ok=True)
    args.vectors.write_text(json.dumps({
        "kind": "rf_parity_vectors", "modelSha256": hashlib.sha256((model_text + "\n").encode()).hexdigest(),
        "tolerance": 1e-6, "cases": cases}) + "\n", encoding="utf-8")

    report = {
        "kind": "rf_evaluation_report", "generatedAt": now, "featureSchemaVersion": schema["version"],
        "trainSha256": train_hash, "testSha256": test_hash,
        "trainRows": int(len(y_train)), "testRows": int(len(y_test)),
        "trainPhishing": int(y_train.sum()), "testPhishing": int(y_test.sum()),
        "trainGroups": int(len(np.unique(g_train))), "testGroups": int(len(np.unique(g_test))),
        "search": {"folds": folds, "grid": search_log, "selected": best["params"], "selectedOofRocAuc": best["rocAuc"]},
        "threshold": {"value": threshold, "maxOutOfFoldFpr": args.max_fpr,
                      "outOfFold": {k: v for k, v in metrics(y_train, best["oof"], threshold).items()}},
        "test": test_metrics,
        "test95ci": group_bootstrap(y_test, probability, g_test, threshold, args.bootstrap, args.seed),
        "importance": sorted([{"feature": n, "mdi": float(m), "permutationMean": float(pm), "permutationStd": float(ps)}
                              for n, m, pm, ps in zip(names, model.feature_importances_, importance.importances_mean,
                                                      importance.importances_std)], key=lambda r: -r["permutationMean"]),
        "modelBytes": len(model_text), "trees": len(trees), "nodes": int(sum(len(t["value"]) for t in trees)),
        "note": "Feature attributions in the extension are Saabas path contributions, not SHAP values.",
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    t = test_metrics
    print(f"Test: accuracy {t['accuracy']:.4f}, FPR {t['falsePositiveRate']:.4f}, recall {t['recall']:.4f}, "
          f"ROC-AUC {t['rocAuc']:.4f}, threshold {threshold:.4f}; model {len(model_text) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
