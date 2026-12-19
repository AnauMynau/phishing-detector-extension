import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deflateRawSync, crc32} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registrableDomain} from './domain.mjs';
import {phishtankCsv, trancoCsv, unzipSingle} from './feeds.mjs';
import {selectTargets, sampleId, siteGroup, toObservation, shuffle} from './crawl.mjs';

test('Registrable-domain grouping keeps subdomains together and separates shared-hosting tenants', () => {
  assert.equal(registrableDomain('login.example.com'), 'example.com');
  assert.equal(registrableDomain('www.bank.co.uk'), 'bank.co.uk');
  assert.equal(registrableDomain('a.b.secure-paypa1.net'), 'secure-paypa1.net');
  assert.equal(registrableDomain('evil.github.io'), 'evil.github.io');
  assert.equal(registrableDomain('x.y.evil.web.app'), 'evil.web.app');
  assert.equal(registrableDomain('192.0.2.7'), '192.0.2.7');
  assert.equal(siteGroup('a.example.com'), siteGroup('b.example.com'));
  assert.notEqual(siteGroup('a.github.io'), siteGroup('b.github.io'));
  assert.match(siteGroup('example.com'), /^g[a-f0-9]{20}$/);
});

test('Feed parsers extract only HTTP(S) URLs', () => {
  const csv = 'phish_id,url,phish_detail_url,submission_time,verified,verification_time,online,target\n' +
    '1,https://a.test/login,http://www.phishtank.com/phish_detail.php?phish_id=1,2026,yes,2026,yes,Other\n' +
    '2,"https://b.test/x,y?""q""",http://d,2026,yes,2026,yes,Other\n3,ftp://c.test/,x,2026,yes,2026,yes,Other\n';
  assert.deepEqual(phishtankCsv(csv), ['https://a.test/login', 'https://b.test/x,y?"q"']);
  assert.deepEqual(trancoCsv('1,google.com\n2,bad domain\n3,example.org\r\n'), ['https://google.com/', 'https://example.org/']);
});

test('Single-entry ZIP reader inflates the Tranco archive format', () => {
  const content = Buffer.from('1,google.com\n2,example.org\n');
  const data = deflateRawSync(content), name = Buffer.from('top-1m.csv');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(content), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const centralOffset = local.length + name.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(centralOffset, 16);
  const zip = Buffer.concat([local, name, data, central, name, end]);
  assert.equal(unzipSingle(zip), content.toString());
  assert.throws(() => unzipSingle(Buffer.from('not a zip at all')));
});

test('Target selection is reproducible, caps pages per host and skips completed samples', () => {
  const phishing = Array.from({length: 10}, (_, i) => ({url: `https://same.test/${i}`, label: 'phishing'}))
    .concat([{url: 'https://other.test/', label: 'phishing'}]);
  const legit = Array.from({length: 20}, (_, i) => ({url: `https://site${i}.test/`, label: 'legitimate'}));
  const done = new Set([sampleId('https://site0.test/', 'legitimate')]);
  const options = {phishing, legit, limitPhishing: 100, limitLegit: 5, legitPool: 20, perHost: 2, seed: 7, done};
  const first = selectTargets(options), second = selectTargets(options);
  assert.deepEqual(first, second);
  assert.equal(first.phishing.filter(entry => entry.url.startsWith('https://same.test/')).length, 2);
  assert.equal(first.legit.length, 5);
  assert.ok(!first.legit.some(entry => entry.url === 'https://site0.test/'));
  assert.deepEqual(shuffle([1, 2, 3, 4], 1).sort(), [1, 2, 3, 4]);
});

test('Crawled snapshots become rows accepted by the Python dataset validator', async () => {
  const snapshot = {schemaVersion: 1, page: {scheme: 'https', hostname: 'login.example.test', port: ''}, passwordPresent: true,
    forms: [{passwordPresent: true, hidden: false, destination: {scheme: 'https', hostname: 'collector.test', port: ''}}],
    links: [], coverage: {status: 'complete', reasons: [], checkedFrames: 0, skippedFrames: 0, visitedElements: 120},
    urlStats: {urlLength: 40, pathLength: 10, pathDepth: 2, queryLength: 0, queryParamCount: 0, specialCharCount: 0,
      digitCount: 0, hasAtSymbol: 0, hasDoubleSlashInPath: 0},
    pageStats: {resources: 5, crossHostResources: 2, nullLinks: 1, inputs: 2}};
  const row = toObservation({entry: {url: 'https://login.example.test/a?b=1', label: 'phishing', source: 'openphish',
    listedAt: '2026-12-19T00:00:00.000Z'}, snapshot, kind: 'landing'}, '2026-12-19T01:00:00.000Z');
  assert.doesNotMatch(JSON.stringify(row), /example\.test|collector\.test|\?b=1/);
  assert.equal(row.features.length, row.featureNames.length);
  const directory = await mkdtemp(join(tmpdir(), 'crawler-test-'));
  try {
    const file = join(directory, 'rows.jsonl');
    await writeFile(file, JSON.stringify(row) + '\n');
    let python = null;
    for (const candidate of ['python3', 'python']) {
      try { execFileSync(candidate, ['--version'], {stdio: 'ignore'}); python = candidate; break; } catch { /* try next */ }
    }
    if (!python) return;
    const output = execFileSync(python, [join(import.meta.dirname, '..', 'prepare_dataset.py'), '--input', file], {encoding: 'utf8'});
    assert.match(output, /Validated 1 independently labelled/);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});
