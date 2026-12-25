# PoC: Random Forest export and in-extension inference

Run from the repository root. Needs Python 3 with scikit-learn, Node 20+, Chrome, and `npm ci`.

    python -m pip install scikit-learn==1.10.0
    python poc/train_export.py
    node --test poc/parity.test.mjs
    node poc/csp_check.mjs
    node poc/package_model.mjs
    npm run test:hybrid
    npm run test:slice

| File | Purpose |
|---|---|
| train_export.py | Trains on synthetic vectors, writes model.js and vectors.json |
| infer.js | Tree evaluator; the extension copy adds path contributions |
| parity.test.mjs | PC-1 parity, PC-2 size, PC-3 latency |
| csp_check.mjs | PC-4: static import and fetch behaviour under the project's CSP |
| package_model.mjs | Writes extension/core/model.js and its SHA-256 |

Set `BROWSER_EXECUTABLE` if Chrome is not in a standard folder.
Logs of the recorded run are in `evidence/a2/`. Labels are synthetic: nothing here measures phishing detection.

To see the slice by hand, set `MODEL_MODE = 'on'` in `extension/study-config.js`, load `extension/` unpacked and scan a page.
Set it back to `'off'` afterwards: the placeholder model has no detection meaning.
