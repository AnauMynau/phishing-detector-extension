import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {predict} from './infer.js';
import model from './model.js';
const {x, p} = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url)));

test('parity with sklearn (diff <= 1e-6, same class)', () => {
  let max = 0, mismatch = 0;
  x.forEach((v, i) => {
    const q = predict(model, v);
    max = Math.max(max, Math.abs(q - p[i]));
    if ((q >= 0.5) !== (p[i] >= 0.5)) mismatch++;
  });
  console.log({vectors: x.length, maxAbsDiff: max, classMismatches: mismatch});
  assert.ok(x.length >= 1000 && max <= 1e-6 && mismatch === 0);
});
test('artifact size <= 2 MB', () => {
  const bytes = statSync(new URL('./model.js', import.meta.url)).size;
  console.log({bytes});
  assert.ok(bytes <= 2 * 1024 * 1024);
});
test('median inference <= 20 ms', () => {
  const times = x.slice(0, 1000).map(v => { const s = performance.now(); predict(model, v); return performance.now() - s; }).sort((a, b) => a - b);
  console.log({medianMs: times[500], p95Ms: times[949]});
  assert.ok(times[500] <= 20);
});
test('wrong vector length is rejected', () => assert.throws(() => predict(model, [1, 2])));
