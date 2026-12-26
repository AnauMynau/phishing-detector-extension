# Random Forest on PhreshPhish (BL-07)

The model is trained on [PhreshPhish](https://huggingface.co/datasets/phreshphish/phreshphish)
(CC BY 4.0, anti-phishing research only; paper: [arXiv:2507.10854](https://arxiv.org/abs/2507.10854)).
The dataset authors captured the HTML of live phishing and benign pages. Using it means nobody
on the team has to open live phishing sites.

The pipeline keeps the Capstone decisions: 21 features of schema 1.0.0 with no URL path, query
or page text (ADR-01), the model shipped as a JS module with a SHA-256 check (ADR-02), and the
model can raise a result only to Caution (ADR-03, `extension/core/policy.js`, unchanged).

## Steps

```powershell
python -m pip install -r ml/phreshphish/requirements.txt
python ml/phreshphish/sample.py                 # downloads ~3 GB of Parquet shards, writes ml/data/phreshphish/*-sample.jsonl.gz
node ml/phreshphish/snapshot.mjs                # saved HTML -> collector.js -> 21 features, offline
python ml/phreshphish/train.py                  # GroupKFold search, threshold, test metrics, parity vectors
node ml/phreshphish/package.mjs                 # writes extension/core/model.js and model-hash.js
npm run test:hybrid                             # parity JS vs scikit-learn <= 1e-6, ADR-03 policy
python ml/phreshphish/report_table.py           # metrics table for the paper
```

`ml/data/` is git-ignored: the sampled HTML stays local. The committed outputs are
`extension/core/model.js`, `model-hash.js`, `ml/phreshphish/parity-vectors.json`,
`ml/phreshphish/rf-report.json` and the sample/snapshot manifests.

## What each step does

1. **sample.py** keeps the official train/test split and the dataset commit (`revision`).
   It takes an equal quota from 4 random shards per split, so the sample spans the collection
   period, at most 3 pages per hostname, and 5000 + 5000 train / 1500 + 1500 test pages.
2. **snapshot.mjs** serves each saved page at its original URL in headless Chromium with page
   JavaScript disabled. Every other request is blocked, plus a dead proxy and failing DNS, so
   nothing is fetched from the internet. It runs the extension's own `collector.js` and
   `features.js`. Pages with fewer than 15 elements are dropped. Test pages whose site group
   (approximate registrable domain) also appears in train are dropped, so no site is in both.
3. **train.py** picks hyperparameters by ROC-AUC with GroupKFold on train only, then the
   threshold with the best balanced accuracy at out-of-fold FPR at or below 2% (margin for the
   3% goal). Leaf caps keep the model under 2 MB (PC-2). The test split is used once.
   It reports accuracy, balanced accuracy, precision, recall, F1, FPR and ROC-AUC with
   group-bootstrap 95% CIs, plus permutation importance.
4. **package.mjs** writes the model module and its hash; `model-guard.js` refuses a model whose
   hash does not match.

## Limitations to state in the paper

- Saved HTML is not the live page: with JavaScript disabled, content that scripts would build
  is missing, and frames are not loaded. Both classes are processed the same way.
- Labels come from the dataset's own verification, not from us.
- Feature attributions in the popup are Saabas path contributions, not SHAP values.
