"""PoC: train a Random Forest on SYNTHETIC vectors and export it for JavaScript.
The labels are artificial: this tests parity, size and speed only, never detection quality."""
import json, random, pathlib
from sklearn.ensemble import RandomForestClassifier

HERE = pathlib.Path(__file__).resolve().parent
schema = HERE.parent / "ml" / "feature-schema.json"
if schema.exists():
    B = [(f["min"], f["max"]) for f in json.loads(schema.read_text(encoding="utf-8"))["features"]]
else:  # same bounds as extension/core/features.js, schema 1.0.0
    B = [(0,1),(1,253),(1,254),(0,253),(0,253),(0,1),(0,1),(0,1),(0,100),(0,100),(0,100),(0,100),
         (0,100),(0,100),(0,1000),(0,1000),(0,1000),(0,1),(-1,10),(-1,5000),(-1,5000)]
assert len(B) == 21
rng = random.Random(42)
def vec():  # mostly small values, sometimes the full range
    return [rng.randint(lo, min(hi, lo + 20)) if rng.random() < 0.8 else rng.randint(lo, hi) for lo, hi in B]
def label(v):
    s = v[0] + v[5] + v[6] + (v[10] > 3) + (v[11] > 3) + (v[1] > 30)
    return int(s + rng.random() > 2.2)
X = [vec() for _ in range(4000)]
y = [label(v) for v in X]
clf = RandomForestClassifier(n_estimators=50, max_depth=10, random_state=42).fit(X, y)

trees = []
for est in clf.estimators_:
    t = est.tree_
    p = [float(v[0][1] / v[0].sum()) for v in t.value]
    trees.append({"f": t.feature.tolist(), "t": t.threshold.tolist(),
                  "l": t.children_left.tolist(), "r": t.children_right.tolist(), "p": p})
model = {"schemaVersion": "1.0.0", "modelVersion": "poc-synthetic", "trees": trees}
(HERE / "model.js").write_text("export default " + json.dumps(model, separators=(",", ":")) + ";\n")
test = [vec() for _ in range(2000)]
(HERE / "vectors.json").write_text(json.dumps({"x": test, "p": clf.predict_proba(test)[:, 1].tolist()}))
print("exported", len(trees), "trees")
