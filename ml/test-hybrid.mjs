import assert from 'node:assert/strict';
import {test} from 'node:test';
import {analyze} from '../extension/core/analyzer.js';
import {combine, presentHybrid, ruleTrace, RULES} from '../extension/core/hybrid.js';
import {loadModel} from '../extension/core/rf.js';
import {FEATURE_NAMES, FEATURE_SCHEMA_VERSION} from '../extension/core/features.js';

const location = (scheme = 'https', hostname = 'example.test') => ({scheme, hostname, port: ''});
const snapshot = (changes = {}) => ({schemaVersion: 1, page: location(), passwordPresent: false, forms: [], links: [],
  coverage: {status: 'complete', reasons: [], checkedFrames: 0, skippedFrames: 0, visitedElements: 50}, ...changes});
// One stump on password_present: 0.1 without a password field, 0.9 with one.
const stump = threshold => loadModel({kind: 'random_forest_phishing_classifier', format: 1, featureSchemaVersion: FEATURE_SCHEMA_VERSION,
  featureNames: [...FEATURE_NAMES], threshold,
  trees: [{feature: [FEATURE_NAMES.indexOf('password_present'), -1, -1], threshold: [0.5, 0, 0], left: [1, -1, -1], right: [2, -1, -1], value: [0.5, 0.1, 0.9]}]});
const withPassword = snapshot({passwordPresent: true, forms: [{passwordPresent: true, hidden: false, destination: location()}]});

test('Without a model the result stays rules-only and says so', () => {
  const result = combine(analyze(withPassword), withPassword, null);
  assert.equal(result.category, 'low'); assert.equal(result.model.status, 'not_installed');
  assert.doesNotMatch(result.action, /model/);
  assert.equal(result.trace.length, RULES.length);
});

test('The model can raise a rules-low page to high and explains it with contributions', () => {
  const result = combine(analyze(withPassword), withPassword, stump(0.5));
  assert.equal(result.category, 'high'); assert.equal(result.decidedBy, 'model');
  assert.equal(result.model.probability, 0.9);
  assert.equal(result.model.top[0].feature, 'password_present');
  assert.ok(Math.abs(result.model.bias + result.model.top[0].contribution - 0.9) < 1e-12);
  assert.match(result.limitations, /Random Forest/);
});

test('The model never lowers a rule finding or hides partial coverage', () => {
  const http = snapshot({page: location('http'), passwordPresent: true, forms: [{passwordPresent: true, hidden: false, destination: location('http')}]});
  const high = combine(analyze(http), http, stump(0.99));
  assert.equal(high.category, 'high'); assert.equal(high.decidedBy, 'rules');
  const partial = snapshot({coverage: {status: 'partial', reasons: ['element_limit'], checkedFrames: 0, skippedFrames: 0, visitedElements: 5000}});
  assert.equal(combine(analyze(partial), partial, stump(0.5)).category, 'indeterminate');
});

test('Unavailable snapshots skip the model; feature errors fall back to rules', () => {
  assert.equal(combine(analyze(null), null, stump(0.5)).model.status, 'not_run');
  const odd = snapshot({urlStats: {urlLength: 999999}});
  assert.equal(combine(analyze(odd), odd, stump(0.5)).model.status, 'error');
});

test('E and L share category and action; only E shows reasons, trace and contributions', () => {
  const result = combine(analyze(withPassword), withPassword, stump(0.5));
  const e = presentHybrid(result, 'E'), l = presentHybrid(result, 'L');
  for (const key of ['category', 'label', 'action', 'coverage', 'limitations']) assert.deepEqual(e[key], l[key]);
  assert.ok(e.trace.length && e.model.top.length);
  assert.deepEqual(l.trace, []); assert.deepEqual(l.explanation, []);
  assert.deepEqual(l.model, {status: 'hidden'});
  assert.throws(() => presentHybrid(result, 'X'));
});

test('Rule trace lists every rule with matched observations', () => {
  const trace = ruleTrace([{id: 'evidence-1', ruleId: 'A3-R03', observationId: 'link-2'}]);
  assert.deepEqual(trace.find(rule => rule.ruleId === 'A3-R03'), {ruleId: 'A3-R03', title: RULES[2].title, severity: 'caution',
    fired: true, observations: ['link-2'], evidenceIds: ['evidence-1']});
  assert.equal(trace.filter(rule => rule.fired).length, 1);
});
