// AT-13, AT-14, AT-16 (contract part), AT-21 and the parity of the packaged evaluator.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze, present} from '../extension/core/analyzer.js';
import {loadModel, modelHash} from '../extension/core/model-guard.js';
import {applyModel, combine, rank} from '../extension/core/policy.js';
import {contributions, predict} from '../extension/core/infer.js';
import model from '../extension/core/model.js';

const loc = (scheme = 'https', hostname = 'fixture.test') => ({scheme, hostname, port: ''});
const base = (changes = {}) => ({schemaVersion: 1, page: loc(), passwordPresent: false, forms: [], links: [],
  coverage: {status: 'complete', reasons: []}, ...changes});
let seed = 42;
const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
const pick = list => list[rnd(list.length)];
const randomSnapshot = () => base({
  page: loc(pick(['http', 'https']), pick(['a.test', 'login-1-2-3.example.test', 'xn--e1afmkfd.test', '10.0.0.1'])),
  passwordPresent: rnd(2) === 1,
  forms: Array.from({length: rnd(6)}, () => ({passwordPresent: rnd(2) === 1, hidden: rnd(2) === 1,
    destination: pick([null, loc('http', 'b.test'), loc('https', 'b.test')])})),
  links: Array.from({length: rnd(12)}, () => ({destination: loc('https', pick(['a.test', 'c.test'])), hidden: rnd(2) === 1,
    displayedHostname: pick([null, 'a.test', 'bank.test'])})),
  coverage: pick([{status: 'complete', reasons: []}, {status: 'partial', reasons: ['element_limit']}])
});
const ml = probability => ({probability, threshold: 0.5, items: [{id: 'model-1', featureId: 'form_count', statement: 'x'}]});

test('AT-13 hybrid category is never below the rules-only category (1,000 random snapshots)', () => {
  let raised = 0;
  for (let i = 0; i < 1000; i++) {
    const snapshot = randomSnapshot();
    const rules = analyze(snapshot);
    const hybrid = applyModel(snapshot, rules, model);
    assert.equal(hybrid.mlStatus, model.placeholder ? 'placeholder' : 'used');
    assert.ok(rank(hybrid.category) >= rank(rules.category));
    assert.deepEqual(hybrid.evidence.slice(0, rules.evidence.length), rules.evidence);
    assert.deepEqual(hybrid.coverage, rules.coverage);
    if (hybrid.category === 'high') assert.equal(rules.category, 'high');
    if (hybrid.category !== rules.category) {
      raised++;
      assert.equal(hybrid.category, 'caution');
      assert.ok(hybrid.evidence.some(item => item.featureId));
    }
    const items = hybrid.evidence.filter(item => item.featureId);
    assert.ok(items.length <= 3 && items.every(item => item.statement.length <= 160));
  }
  console.log({snapshots: 1000, raisedToCaution: raised});
  assert.ok(raised > 0);
});
test('AT-14 partial coverage with a low model score stays insufficient coverage', () => {
  const rules = analyze(base({coverage: {status: 'partial', reasons: ['element_limit']}}));
  assert.equal(combine(rules, ml(0)).category, 'indeterminate');
  assert.equal(combine(rules, ml(0.9)).category, 'caution');
});
test('AT-16 E and L views agree on everything except the explanation', () => {
  const result = combine(analyze(base()), ml(0.9));
  const E = present(result, 'E'), L = present(result, 'L');
  assert.deepEqual({...E, condition: 0, explanation: 0}, {...L, condition: 0, explanation: 0});
  assert.ok(E.explanation.length > 0 && L.explanation.length === 0);
});
test('AT-21 wrong schema, wrong hash or a missing file gives rules only and no exception', async () => {
  const sha256 = await modelHash(model);
  assert.ok(await loadModel());
  assert.ok(await loadModel(async () => ({model, sha256})));
  const old = {...model, schemaVersion: '0.9.0'};
  assert.equal(await loadModel(async () => ({model: old, sha256: await modelHash(old)})), null);
  assert.equal(await loadModel(async () => ({model, sha256: '0'.repeat(64)})), null);
  assert.equal(await loadModel(async () => { throw new Error('missing'); }), null);
  const rules = analyze(base());
  const fallback = applyModel(base(), rules, null);
  assert.equal(fallback.category, rules.category);
  assert.equal(fallback.mlStatus, 'unavailable');
});
test('Unavailable pages are not scored', () => assert.equal(applyModel(null, analyze(null), model).category, 'unavailable'));
test('Packaged evaluator matches scikit-learn; contributions add up to the prediction', () => {
  // The placeholder model was exported by the PoC; a trained model ships its own parity vectors.
  const vectors = model.placeholder ? '../poc/vectors.json' : '../ml/phreshphish/parity-vectors.json';
  const {x, p} = JSON.parse(readFileSync(new URL(vectors, import.meta.url)));
  assert.ok(x.length >= 1000);
  const root = model.trees.reduce((sum, t) => sum + t.p[0], 0) / model.trees.length;
  x.forEach((v, i) => {
    const q = predict(model, v);
    assert.ok(Math.abs(q - p[i]) <= 1e-6);
    assert.ok(Math.abs(root + contributions(model, v).reduce((a, b) => a + b, 0) - q) <= 1e-9);
  });
});
