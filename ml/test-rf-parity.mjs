// Python → JavaScript parity for the Random Forest. Required tolerance: 1e-6.
// 1) If a trained model and its parity vectors are committed, they must agree.
// 2) The full pipeline (split → train → export → JS inference) is exercised end to end on
//    SYNTHETIC rows. Synthetic rows only test code; they say nothing about detection quality.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FEATURE_DEFINITIONS, FEATURE_NAMES, FEATURE_SCHEMA_VERSION} from '../extension/core/features.js';
import {loadModel, predict, topContributions} from '../extension/core/rf.js';

const here = import.meta.dirname;
const MODEL = join(here, '..', 'extension', 'model', 'rf-model.json');
const VECTORS = join(here, 'parity', 'vectors.json');

function pythonWithSklearn() {
  const candidates = [process.env.ML_PYTHON, join(here, '.venv', 'Scripts', 'python.exe'), join(here, '.venv', 'bin', 'python'),
    'python3', 'python'].filter(Boolean);
  for (const candidate of candidates) {
    try { execFileSync(candidate, ['-c', 'import sklearn, numpy'], {stdio: 'ignore'}); return candidate; } catch { /* next */ }
  }
  return null;
}

export function checkParity(modelJson, vectors, modelText) {
  const model = loadModel(modelJson);
  if (modelText) {
    assert.equal(createHash('sha256').update(modelText).digest('hex'), vectors.modelSha256, 'parity vectors belong to another model');
  }
  let worst = 0;
  for (const item of vectors.cases) {
    const result = predict(model, item.features);
    worst = Math.max(worst, Math.abs(result.probability - item.probability), Math.abs(result.probability - item.sklearnProbability),
      Math.abs(result.bias - item.bias));
    item.contributions.forEach((value, index) => { worst = Math.max(worst, Math.abs(result.contributions[index].contribution - value)); });
    const reconstructed = result.bias + result.contributions.reduce((sum, c) => sum + c.contribution, 0);
    worst = Math.max(worst, Math.abs(reconstructed - result.probability));
  }
  assert.ok(worst <= 1e-6, `max parity difference ${worst} exceeds 1e-6`);
  return worst;
}

test('Committed browser model reproduces Python predictions and contributions (≤1e-6)', {skip: !existsSync(MODEL) && 'no trained model committed yet'}, async () => {
  const text = await readFile(MODEL, 'utf8');
  const vectors = JSON.parse(await readFile(VECTORS, 'utf8'));
  assert.ok(vectors.cases.length >= 500);
  checkParity(JSON.parse(text), vectors, text);
});

function syntheticRows(count, seed) {
  let state = seed;
  const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
  const rows = [];
  for (let i = 0; i < count; i++) {
    const phishing = i % 2 === 0;
    const values = FEATURE_DEFINITIONS.map(def => {
      const scale = phishing ? 8 : 4;
      const raw = Math.floor(random() * scale * (def.max > 1 ? 1 : 0.3) + (phishing && random() < 0.3 ? 2 : 0));
      return Math.max(def.min, Math.min(def.max, def.max === 1 ? Number(random() < (phishing ? 0.6 : 0.2)) : raw));
    });
    rows.push({kind: 'labeled_observation', sampleId: `syn${i}`, siteGroup: `grp${Math.floor(i / 3)}`,
      featureSchemaVersion: FEATURE_SCHEMA_VERSION, featureNames: [...FEATURE_NAMES], features: values,
      label: phishing ? 'phishing' : 'legitimate',
      provenance: {type: 'independent_label', source: 'synthetic_pipeline_test',
        collectedAt: '2026-12-19T00:00:00Z', labelledAt: '2026-12-19T00:00:00Z'}});
  }
  return rows;
}

const python = pythonWithSklearn();
test('Pipeline: group split → train → export → JS inference agrees with scikit-learn (synthetic)', {skip: !python && 'scikit-learn not installed (pip install -r ml/requirements.txt)', timeout: 300000}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rf-parity-'));
  try {
    const input = join(dir, 'observations.jsonl');
    await writeFile(input, syntheticRows(400, 7).map(row => JSON.stringify(row)).join('\n') + '\n');
    execFileSync(python, [join(here, 'prepare_dataset.py'), '--input', input, '--output-dir', join(dir, 'split')], {stdio: 'ignore'});
    const model = join(dir, 'model.json'), vectors = join(dir, 'vectors.json');
    execFileSync(python, [join(here, 'train_rf.py'), '--train', join(dir, 'split', 'train.jsonl'), '--test', join(dir, 'split', 'test.jsonl'),
      '--model', model, '--report', join(dir, 'report.json'), '--vectors', vectors, '--quick', '--bootstrap', '200'], {stdio: 'ignore'});
    const text = await readFile(model, 'utf8');
    const parity = JSON.parse(await readFile(vectors, 'utf8'));
    checkParity(JSON.parse(text), parity, text);
    const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
    assert.equal(report.trees, 20);
    assert.ok(report.test95ci.accuracy[0] <= report.test.accuracy && report.test.accuracy <= report.test95ci.accuracy[1]);
    const loaded = loadModel(JSON.parse(text));
    const top = topContributions(predict(loaded, parity.cases[0].features), 3);
    assert.ok(top.length <= 3 && top.every(item => FEATURE_NAMES.includes(item.feature)));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('Malformed models are rejected before inference', () => {
  const base = {kind: 'random_forest_phishing_classifier', format: 1, featureSchemaVersion: FEATURE_SCHEMA_VERSION,
    featureNames: [...FEATURE_NAMES], threshold: 0.5,
    trees: [{feature: [0, -1, -1], threshold: [0.5, 0, 0], left: [1, -1, -1], right: [2, -1, -1], value: [0.5, 0.2, 0.9]}]};
  const model = loadModel(base);
  const low = predict(model, FEATURE_NAMES.map(() => 0));
  assert.equal(low.probability, 0.2); assert.equal(low.phishing, false);
  assert.ok(Math.abs(low.bias + low.contributions[0].contribution - 0.2) < 1e-12);
  assert.equal(predict(model, FEATURE_NAMES.map((_, i) => (i === 0 ? 1 : 0))).phishing, true);
  for (const broken of [{...base, featureSchemaVersion: '1.0.0'}, {...base, featureNames: [...FEATURE_NAMES].reverse()},
    {...base, threshold: 2}, {...base, trees: []},
    {...base, trees: [{...base.trees[0], left: [0, -1, -1]}]},
    {...base, trees: [{...base.trees[0], feature: [99, -1, -1]}]},
    {...base, trees: [{...base.trees[0], value: [0.5, 0.2]}]}]) {
    assert.throws(() => loadModel(broken));
  }
  assert.throws(() => predict(model, [1, 2, 3]));
});
