import assert from 'node:assert/strict';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import {analyze, present, CORE_VERSION} from './extension/core/analyzer.js';
const location = (scheme = 'https', hostname = 'fixture.test') => ({scheme, hostname, port: ''});
const snapshot = (changes = {}) => ({schemaVersion: 1, page: location(), passwordPresent: false,
  forms: [], links: [], coverage: {status: 'complete', reasons: []}, ...changes});
const form = (destination = location(), changes = {}) => ({passwordPresent: true, destination, hidden: false, ...changes});
const checks = [];
const test = (name, run) => { try { run(); checks.push({name, passed:true}); } catch (error) { checks.push({name, passed:false, error:error.message}); } };
test('No concern in a complete limited snapshot is low observed risk, not a safety guarantee', () => {
  const result = analyze(snapshot()); assert.equal(result.category, 'low'); assert.match(result.action, /not a safety guarantee/);
});
test('HTTPS same-host password form does not trigger a hostname warning', () => {
  assert.deepEqual(analyze(snapshot({passwordPresent:true, forms:[form()]})).evidence, []);
});
test('An HTTP credential destination is high even when the page is HTTPS', () => {
  const result = analyze(snapshot({passwordPresent:true, forms:[form(location('http'))]}));
  assert.equal(result.category, 'high'); assert.deepEqual(result.evidence.map(x => x.ruleId), ['A3-R01']);
});
test('A legitimate provider example produces a qualified caution, not a maliciousness claim', () => {
  const result = analyze(snapshot({passwordPresent:true, forms:[form(location('https','identity.example.net'))]}));
  assert.equal(result.category, 'caution'); assert.match(result.evidence[0].caveat, /may be legitimate/);
  assert.match(result.evidence[0].caveat, /exact hostname comparison/);
});
test('Same registrable-domain subdomains are intentionally still different exact hostnames', () => {
  const result = analyze(snapshot({page:location('https','www.example.co.uk'), forms:[form(location('https','login.example.co.uk'))]}));
  assert.equal(result.category, 'caution'); assert.equal(result.evidence[0].ruleId, 'A3-R02');
});
test('A displayed URL/destination mismatch is a caution with declared-destination limitation', () => {
  const result = analyze(snapshot({links:[{destination:location('https','redirect.test'), displayedHostname:'bank.test', hidden:false}]}));
  assert.equal(result.category, 'caution'); assert.match(result.evidence[0].caveat, /no link was followed/);
});
test('Plain labels and hidden URL labels do not trigger visible-URL mismatch', () => {
  const result = analyze(snapshot({links:[{destination:location('https','redirect.test'), displayedHostname:null}, {destination:location('https','redirect.test'), displayedHostname:'bank.test',hidden:true}]}));
  assert.equal(result.category, 'low');
});
test('HTTP document with password controls is high even with an HTTPS target', () => {
  const result = analyze(snapshot({page:location('http'),passwordPresent:true, forms:[form()]}));
  assert.equal(result.category, 'high'); assert.deepEqual(result.evidence.map(x => x.ruleId), ['A3-R04']);
});
test('A hidden same-host credential form alone is contextual, not a risk verdict', () => {
  const result = analyze(snapshot({passwordPresent:true,forms:[form(location(),{hidden:true})]}));
  assert.equal(result.category, 'low'); assert.equal(result.evidence[0].severity,'context');
});
test('Caps and unknown submission context cannot be mistaken for low risk', () => {
  for (const reason of ['element_limit','scripted_form_submission','frame_contents_not_scanned',
    'frame_origin_not_accessible','frame_document_not_ready','frame_document_unsupported','frame_limit','frame_depth_limit']) {
    assert.equal(analyze(snapshot({coverage:{status:'partial',reasons:[reason]}})).category,'indeterminate');
  }
});
test('A real observed concern remains high when coverage is incomplete', () => {
  const result = analyze(snapshot({passwordPresent:true,forms:[form(location('http'))],coverage:{status:'partial',reasons:['element_limit']}}));
  assert.equal(result.category,'high'); assert.equal(result.coverage.status,'partial');
});
test('Unavailable and malformed inputs fail closed to unavailable without throwing', () => {
  const invalidEntries = [null, 0, true, 'not-an-observation', []];
  const malformed = [null, {}, snapshot({page:null}),
    ...invalidEntries.map(entry => snapshot({forms:[entry]})),
    ...invalidEntries.map(entry => snapshot({links:[entry]})),
    ...[null, 'bad', {}, 12].map(reasons => snapshot({coverage:{status:'complete',reasons}})),
    snapshot({coverage:{status:'unavailable',reasons:[]}})];
  for (const item of malformed)
    assert.equal(analyze(item).category,'unavailable');
});
test('E/L share detector category, coverage, actions and limitations; only E reveals reasons', () => {
  const result = analyze(snapshot({passwordPresent:true,forms:[form(location('http','provider.test'))]}));
  const before = JSON.stringify(result); const E = present(result,'E'); const L = present(result,'L');
  assert.deepEqual({...E,condition:null,explanation:null},{...L,condition:null,explanation:null});
  assert.ok(E.explanation.length > 0); assert.equal(L.explanation.length,0); assert.equal(JSON.stringify(result),before);
  assert.throws(() => present(result,'invalid'));
});
test('Returned output does not retain extraneous raw input fields or supplied evidence IDs', () => {
  const result = analyze(snapshot({rawHtml:'HTML_SECRET',query:'QUERY_SECRET',forms:[{...form(),id:'ID_SECRET',value:'PASSWORD_SECRET'}],links:[],coverage:{status:'complete',reasons:['UNTRUSTED_SECRET']}}));
  assert.doesNotMatch(JSON.stringify(result),/SECRET/);
});

test('Frame provenance accepts only the current exact origin and retains no private extras', () => {
  const source = {...location(), path:'SOURCE_PATH_SECRET', query:'SOURCE_QUERY_SECRET'};
  const valid = analyze(snapshot({forms:[form(location(),{source})]}));
  assert.equal(valid.category,'low');assert.doesNotMatch(JSON.stringify(valid),/SECRET/);
  for (const invalidSource of [null, {}, 'SOURCE_SECRET', location('http'), location('https','other.test'), {...location(),port:'8443'}]) {
    assert.equal(analyze(snapshot({forms:[form(location(),{source:invalidSource})]})).category,'unavailable');
    assert.equal(analyze(snapshot({links:[{destination:location(),source:invalidSource}]})).category,'unavailable');
  }
});

test('Scope counters survive presentation without accepting raw strings or unrelated fields', () => {
  const counts={checkedDocuments:3,checkedFrames:2,skippedFrames:1,visitedElements:25,sampledForms:1,sampledLinks:2};
  const result=analyze(snapshot({coverage:{status:'partial',reasons:['frame_origin_not_accessible'],...counts,frameURLs:'FRAME_SECRET'}}));
  for(const [key,value] of Object.entries(counts))assert.equal(result.coverage[key],value);
  assert.doesNotMatch(JSON.stringify(result),/FRAME_SECRET/);
  const E=present(result,'E'),L=present(result,'L');assert.deepEqual(E.coverage,L.coverage);
  const malformed=analyze(snapshot({coverage:{status:'complete',reasons:[],checkedFrames:'COUNT_SECRET',skippedFrames:-1,checkedDocuments:Infinity}}));
  assert.equal(malformed.coverage.checkedFrames,undefined);assert.equal(malformed.coverage.skippedFrames,undefined);assert.equal(malformed.coverage.checkedDocuments,undefined);
});
test('Manifest names 15 distinct authored fixtures with independent expected outcomes', () => {
  // File content is checked below using async I/O; this verifies the contract after loading.
  assert.equal(CORE_VERSION,'0.3.0');
});
const manifest = JSON.parse(await readFile(new URL('./fixtures/manifest.json',import.meta.url),'utf8'));
try {
  assert.equal(manifest.cases.length,15); assert.equal(new Set(manifest.cases.map(x=>x.id)).size,15);
  for (const entry of manifest.cases) {
    const source = await readFile(new URL(`./fixtures/${entry.file}`,import.meta.url),'utf8');
    assert.match(source,/Content-Security-Policy/); assert.match(source,/form-action 'none'/); assert.doesNotMatch(source,/<script\b/i);
    assert.ok(['low','caution','high','indeterminate'].includes(entry.expectedCategory));
  }
} catch(error) { const last=checks.at(-1); last.passed=false; last.error=error.message; }
const report = {artifact:'Assignment 3 functional readiness core', version:CORE_VERSION, ranAt:new Date().toISOString(),
  environment:{node:process.version,platform:process.platform,architecture:process.arch},
  scope:'Deterministic core contracts and inert fixture integrity. Does not execute browser DOM or establish real-world detection accuracy.',
  passed:checks.filter(x=>x.passed).length,total:checks.length,checks};
await mkdir(new URL('./evidence/',import.meta.url),{recursive:true});
await writeFile(new URL('./evidence/node-results.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
if(report.passed!==report.total)process.exitCode=1;
