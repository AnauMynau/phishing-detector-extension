import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, dirname, basename} from 'node:path';
import {test} from 'node:test';
import {extractFeatures, FEATURE_NAMES, FEATURE_DEFINITIONS, FEATURE_SCHEMA_VERSION} from '../extension/core/features.js';
import {analyze, present} from '../extension/core/analyzer.js';
import {prepareFixtureFeatures} from '../scripts/prepare-ml-fixtures.mjs';
const location = (scheme = 'https', hostname = 'example.test') => ({scheme, hostname, port: ''});
const snapshot = (changes = {}) => ({schemaVersion: 1, page: location(), passwordPresent: false,
  forms: [], links: [], coverage: {status: 'complete', reasons: [], checkedFrames: 0, skippedFrames: 0, visitedElements: 8}, ...changes});
const indexed = value => Object.fromEntries(value.featureNames.map((name, index) => [name, value.values[index]]));

test('Python schema and JavaScript feature order/bounds agree exactly', async () => {
  const schema = JSON.parse(await readFile(new URL('./feature-schema.json', import.meta.url), 'utf8'));
  assert.equal(schema.version, FEATURE_SCHEMA_VERSION);
  assert.deepEqual(schema.features, FEATURE_DEFINITIONS);
  const features = extractFeatures(snapshot());
  assert.deepEqual(features.featureNames, FEATURE_NAMES);
  assert.equal(features.values.length, 35);
  assert.ok(features.values.every(Number.isInteger));
});

test('Observed password forms, transport and links produce numeric counts, never a verdict', () => {
  const value = extractFeatures(snapshot({page: location('http', 'login-123.example.test'), passwordPresent: true,
    forms: [{passwordPresent: true, destination: location('http', 'receiver.test'), hidden: true},
      {passwordPresent: true, destination: null, hidden: false}],
    links: [{destination: location('https', 'receiver.test'), displayedHostname: 'bank.test', hidden: false},
      {destination: location('https', 'receiver.test'), displayedHostname: 'bank.test', hidden: true}]}));
  const counts = indexed(value);
  assert.equal(counts.page_is_http, 1); assert.equal(counts.hostname_digit_count, 3);
  assert.equal(counts.hostname_hyphen_count, 1); assert.equal(counts.password_form_count, 2);
  assert.equal(counts.http_password_destination_count, 1); assert.equal(counts.cross_host_password_destination_count, 1);
  assert.equal(counts.unsupported_password_destination_count, 1); assert.equal(counts.hidden_password_form_count, 1);
  assert.equal(counts.visible_url_mismatch_count, 1); assert.equal(counts.cross_host_link_count, 2);
  assert.deepEqual(Object.keys(value), ['schemaVersion', 'featureNames', 'values']);
});

test('Missing frame counters are explicitly unknown, not falsely zero', () => {
  const counts = indexed(extractFeatures(snapshot({coverage: {status: 'partial', reasons: ['frame_contents_not_scanned']}})));
  assert.equal(counts.checked_frame_count, -1); assert.equal(counts.skipped_frame_count, -1);
  assert.equal(counts.visited_element_count, -1); assert.equal(counts.coverage_is_partial, 1);
  assert.throws(() => extractFeatures(snapshot({coverage: {status: 'complete', reasons: [], checkedFrames: -1}})));
});

test('Schema 2 URL and page statistics are numeric, bounded and -1 when absent', () => {
  const absent = indexed(extractFeatures(snapshot()));
  for (const name of ['url_length', 'url_path_depth', 'url_has_at_symbol', 'resource_count', 'null_link_count', 'input_count']) {
    assert.equal(absent[name], -1, name);
  }
  assert.equal(absent.page_has_nondefault_port, 0);
  const urlStats = {urlLength: 60, pathLength: 20, pathDepth: 3, queryLength: 9, queryParamCount: 2,
    specialCharCount: 4, digitCount: 5, hasAtSymbol: 1, hasDoubleSlashInPath: 0};
  const pageStats = {resources: 12, crossHostResources: 7, nullLinks: 3, inputs: 4};
  const present = indexed(extractFeatures(snapshot({page: {scheme: 'https', hostname: 'example.test', port: '8443'}, urlStats, pageStats})));
  assert.equal(present.page_has_nondefault_port, 1);
  assert.equal(present.url_length, 60); assert.equal(present.url_query_param_count, 2);
  assert.equal(present.url_has_at_symbol, 1); assert.equal(present.cross_host_resource_count, 7);
  assert.equal(present.null_link_count, 3); assert.equal(present.input_count, 4);
  assert.throws(() => extractFeatures(snapshot({urlStats: {...urlStats, urlLength: 5000}})));
  assert.throws(() => extractFeatures(snapshot({pageStats: [1, 2]})));
});

test('IP and IDN features record structure without claiming these domains are malicious', () => {
  assert.equal(indexed(extractFeatures(snapshot({page: location('https', 'xn--e1afmkfd.test')}))).hostname_has_punycode, 1);
  assert.equal(indexed(extractFeatures(snapshot({page: location('https', '[::1]')}))).hostname_is_ip, 1);
  assert.equal(indexed(extractFeatures(snapshot({page: location('https', '127.0.0.1')}))).hostname_is_ip, 1);
});

test('Unsupported, malformed and cross-origin mixed observations are rejected', () => {
  for (const input of [null, {}, snapshot({schemaVersion: 2}), snapshot({passwordPresent: undefined}),
    snapshot({coverage: {status: 'unavailable', reasons: []}}), snapshot({forms: [null]}),
    snapshot({links: [true]}), snapshot({page: location('https', 'example.test/path')}),
    snapshot({forms: [{passwordPresent: true, hidden: false, destination: location(), source: location('http')}]}),
    snapshot({links: [{destination: location(), displayedHostname: 'invalid/path', hidden: false}]})]) {
    assert.throws(() => extractFeatures(input));
  }
});

test('Feature extraction is deterministic, ignores E/L and does not touch values or retain secrets', () => {
  const input = snapshot({rawHtml: 'HTML_SECRET', query: 'QUERY_SECRET', category: 'phishing',
    forms: [{passwordPresent: true, hidden: false, destination: location(),
      get value() { throw new Error('Input values must never be read'); }}]});
  const first = extractFeatures(input);
  assert.deepEqual(first, extractFeatures({...input, condition: 'E'}));
  assert.deepEqual(first, extractFeatures({...input, condition: 'L'}));
  assert.doesNotMatch(JSON.stringify(first), /SECRET|example\.test|phishing/);
  const detected = analyze(input);
  assert.equal(present(detected, 'E').category, present(detected, 'L').category);
});

test('Fixture export preserves missing labels, strips raw fields and rejects missing/failed observations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hybrid-edge-ai-ml-test-'));
  try {
    const input = join(directory, 'report.json'), output = join(directory, 'features.jsonl'), manifestPath = join(directory, 'manifest.json');
    const report = {kind: 'actual_isolated_headless_browser_verification', generatedAt: '2026-11-27T00:00:00Z',
      tests: [{name: 'DOM unit-fixture', status: 'PASS', category: 'high', snapshot: snapshot({url: 'URL_SECRET'})}]};
    await writeFile(input, JSON.stringify(report));
    await writeFile(manifestPath, JSON.stringify({kind: 'authored_inert_functional_fixtures_not_a_real_phishing_dataset', cases: [{id: 'unit-fixture'}]}));
    assert.equal(await prepareFixtureFeatures({input, output, manifestPath}), 1);
    const text = await readFile(output, 'utf8'), row = JSON.parse(text);
    assert.equal(row.label, null); assert.equal(row.siteGroup, null);
    assert.equal(row.kind, 'authored_fixture_feature_smoke');
    assert.doesNotMatch(text, /URL_SECRET|"category"|"high"/);
    await assert.rejects(prepareFixtureFeatures({input, output: input, manifestPath}));
    const manifestBefore = await readFile(manifestPath, 'utf8');
    await assert.rejects(prepareFixtureFeatures({input, output: manifestPath, manifestPath}), /fixture manifest/);
    assert.equal(await readFile(manifestPath, 'utf8'), manifestBefore);
    report.tests[0].status = 'FAIL'; await writeFile(input, JSON.stringify(report));
    await assert.rejects(prepareFixtureFeatures({input, output, manifestPath}));
  } finally {
    const absolute = resolve(directory);
    if (dirname(absolute) !== resolve(tmpdir()) || !basename(absolute).startsWith('hybrid-edge-ai-ml-test-')) {
      throw new Error('Unexpected temporary directory; refusing cleanup.');
    }
    await rm(absolute, {recursive: true, force: true});
  }
});
