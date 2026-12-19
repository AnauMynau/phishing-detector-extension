// Corpus crawler: opens listed pages in an isolated headless Chromium and records the
// SAME collector snapshot the extension uses, converted to schema features.
// Labels come only from the list a URL was taken from (phishing feed or Tranco),
// never from the extension's rules. URLs are logged only to the git-ignored ml/data folder.
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readFile, appendFile, mkdir, stat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {basename, dirname, resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectDocument} from '../../extension/core/collector.js';
import {extractFeatures} from '../../extension/core/features.js';
import {registrableDomain} from './domain.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));

// Pages that are no longer the reported content (takedowns, parking, errors). Text is read
// transiently to filter, never stored. Applied to both classes so the filter is not a label proxy.
const DEAD_PAGE = /account (has been )?suspended|this (site|account|page) (has been|is) (suspended|disabled|removed|blocked)|domain (is )?for sale|buy this domain|parked (free|domain)|site can.?t be reached|page not found|404 not found|403 forbidden|access denied|deceptive site ahead|reported (as )?phishing|phishing (site|page) (has been )?(removed|detected)|bandwidth limit exceeded|index of \//i;
const LOGIN_LINK = /\b(log ?in|sign ?in|my account|account login|войти|вход)\b/i;

export function sampleId(url, label) {
  return 's' + createHash('sha256').update(`${label}\n${url}`).digest('hex').slice(0, 24);
}
export function siteGroup(hostname) {
  return 'g' + createHash('sha256').update(registrableDomain(hostname)).digest('hex').slice(0, 20);
}

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
export function shuffle(items, seed) {
  const random = mulberry32(seed), copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function readList(file, label) {
  const source = basename(file).replace(/-\d{4}-\d{2}-\d{2}\.txt$/, '').replace(/\.txt$/, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'list';
  const listedAt = (await stat(file)).mtime.toISOString();
  const urls = (await readFile(file, 'utf8')).split(/\r?\n/).map(x => x.trim()).filter(x => /^https?:\/\//i.test(x));
  return urls.map(url => ({url, label, source, listedAt}));
}

export function selectTargets({phishing, legit, limitPhishing, limitLegit, legitPool, perHost, seed, done}) {
  const pick = (entries, limit) => {
    const perHostCount = new Map(), out = [];
    for (const entry of entries) {
      if (out.length >= limit) break;
      let host;
      try { host = new URL(entry.url).hostname.toLowerCase(); } catch { continue; }
      if (done.has(sampleId(entry.url, entry.label))) continue;
      const seen = perHostCount.get(host) || 0;
      if (seen >= perHost) continue;
      perHostCount.set(host, seen + 1);
      out.push(entry);
    }
    return out;
  };
  const uniquePhish = [...new Map(phishing.map(entry => [entry.url, entry])).values()];
  return {
    phishing: pick(shuffle(uniquePhish, seed), limitPhishing),
    // Random sample of the top `legitPool` domains rather than only the very largest sites.
    legit: pick(shuffle(legit.slice(0, legitPool), seed + 1), limitLegit)
  };
}

async function snapshotPage(page, collectorSource) {
  // Evaluated as a CDP expression so page CSP cannot block it; the function is self-contained.
  const snapshot = await page.evaluate(`(${collectorSource})(document, {})`);
  const text = await page.evaluate(() => `${document.title}\n${(document.body?.innerText || '').slice(0, 4000)}`);
  return {snapshot, dead: DEAD_PAGE.test(text)};
}

async function visit(browser, entry, options, collectorSource) {
  const context = await browser.newContext({
    bypassCSP: true, acceptDownloads: false, serviceWorkers: 'block', ignoreHTTPSErrors: true,
    viewport: {width: 1366, height: 900}, locale: 'en-US',
    userAgent: options.userAgent
  });
  // Never grant permissions or let pages open popups that keep running.
  let mainPage = null;
  context.on('page', extra => { if (mainPage && extra !== mainPage) extra.close().catch(() => {}); });
  mainPage = await context.newPage();
  const records = [];
  try {
    const response = await mainPage.goto(entry.url, {waitUntil: 'load', timeout: options.timeout});
    const status = response?.status() ?? 0;
    if (status >= 400 || status === 0) return {outcome: `http_${status}`, records};
    await mainPage.waitForTimeout(options.settle);
    const finalURL = new URL(mainPage.url());
    if (!['http:', 'https:'].includes(finalURL.protocol)) return {outcome: 'unsupported_final_url', records};
    const first = await snapshotPage(mainPage, collectorSource);
    if (first.snapshot?.coverage?.status === 'unavailable') return {outcome: 'unavailable', records};
    if ((first.snapshot.coverage.visitedElements || 0) < options.minElements) return {outcome: 'near_empty', records};
    if (first.dead) return {outcome: 'dead_or_parked', records};
    records.push({entry, finalHost: finalURL.hostname, snapshot: first.snapshot, kind: 'landing'});
    // Legitimate homepages rarely contain sign-in forms while phishing pages usually do. To keep
    // "has a password form" from becoming a shortcut, also record the site's own sign-in page.
    if (entry.label === 'legitimate' && options.followLogin) {
      const href = await mainPage.evaluate(pattern => {
        const re = new RegExp(pattern, 'i');
        const link = [...document.querySelectorAll('a[href]')].find(a => re.test((a.textContent || '').trim().slice(0, 60)));
        return link ? link.href : null;
      }, LOGIN_LINK.source);
      if (href && /^https?:/i.test(href)) {
        const target = new URL(href);
        if (registrableDomain(target.hostname) === registrableDomain(finalURL.hostname) && target.href !== finalURL.href) {
          try {
            const loginResponse = await mainPage.goto(target.href, {waitUntil: 'load', timeout: options.timeout});
            if ((loginResponse?.status() ?? 0) < 400) {
              await mainPage.waitForTimeout(options.settle);
              const login = await snapshotPage(mainPage, collectorSource);
              const loginURL = new URL(mainPage.url());
              if (login.snapshot?.coverage?.status !== 'unavailable' && !login.dead &&
                  (login.snapshot.coverage.visitedElements || 0) >= options.minElements &&
                  registrableDomain(loginURL.hostname) === registrableDomain(finalURL.hostname)) {
                records.push({entry: {...entry, url: target.href}, finalHost: loginURL.hostname, snapshot: login.snapshot, kind: 'login'});
              }
            }
          } catch { /* the landing page record is still valid */ }
        }
      }
    }
    return {outcome: 'ok', records};
  } catch (error) {
    return {outcome: /Timeout/i.test(error.message) ? 'timeout' : 'navigation_error', records};
  } finally {
    await context.close().catch(() => {});
  }
}

export function toObservation(record, collectedAt) {
  const features = extractFeatures(record.snapshot);
  // The group is the registrable domain of the URL as listed, so redirect chains stay together.
  const listedHost = new URL(record.entry.url).hostname;
  return {
    kind: 'labeled_observation',
    sampleId: sampleId(record.entry.url, record.entry.label),
    siteGroup: siteGroup(listedHost),
    featureSchemaVersion: features.schemaVersion, featureNames: features.featureNames, features: features.values,
    label: record.entry.label,
    provenance: {type: 'independent_label', source: record.entry.source, collectedAt, labelledAt: record.entry.listedAt},
    pageKind: record.kind
  };
}

function parseArgs(argv) {
  const options = {phishing: [], legit: [], out: 'ml/data/observations.jsonl', log: 'ml/data/crawl-log.jsonl',
    limitPhishing: 5000, limitLegit: 5000, legitPool: 100000, perHost: 3, concurrency: 4, timeout: 20000,
    settle: 1500, minElements: 15, seed: 2026, followLogin: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i], value = argv[i + 1];
    const number = () => { const n = Number(value); if (!Number.isFinite(n) || n < 0) throw new Error(`${key} needs a number`); i++; return n; };
    if (key === '--phishing') { options.phishing.push(...value.split(',')); i++; }
    else if (key === '--legit') { options.legit.push(...value.split(',')); i++; }
    else if (key === '--out') { options.out = value; i++; }
    else if (key === '--log') { options.log = value; i++; }
    else if (key === '--limit-phishing') options.limitPhishing = number();
    else if (key === '--limit-legit') options.limitLegit = number();
    else if (key === '--legit-pool') options.legitPool = number();
    else if (key === '--per-host') options.perHost = number();
    else if (key === '--concurrency') options.concurrency = Math.max(1, Math.min(16, number()));
    else if (key === '--timeout') options.timeout = number();
    else if (key === '--seed') options.seed = number();
    else if (key === '--no-login-follow') options.followLogin = false;
    else throw new Error(`Unknown option ${key}`);
  }
  if (!options.phishing.length && !options.legit.length) {
    throw new Error('Usage: node ml/crawler/crawl.mjs --phishing ml/data/feeds/openphish-DATE.txt[,...] --legit ml/data/feeds/tranco-DATE.txt [--limit-phishing 5000] [--limit-legit 5000] [--concurrency 4]');
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const out = resolve(options.out), log = resolve(options.log);
  await mkdir(dirname(out), {recursive: true});
  const done = new Set();
  for (const file of [out, log]) {
    if (!existsSync(file)) continue;
    for (const line of (await readFile(file, 'utf8')).split('\n')) {
      if (!line.trim()) continue;
      try { const row = JSON.parse(line); if (row.sampleId) done.add(row.sampleId); } catch { /* ignore partial line */ }
    }
  }
  const phishing = (await Promise.all(options.phishing.map(file => readList(resolve(file), 'phishing')))).flat();
  const legit = (await Promise.all(options.legit.map(file => readList(resolve(file), 'legitimate')))).flat();
  const targets = selectTargets({...options, phishing, legit, done});
  // Interleave classes so an interrupted run still yields a balanced corpus.
  const interleaved = [];
  for (let i = 0; i < Math.max(targets.phishing.length, targets.legit.length); i++) {
    if (targets.phishing[i]) interleaved.push(targets.phishing[i]);
    if (targets.legit[i]) interleaved.push(targets.legit[i]);
  }
  console.log(`Queued ${targets.phishing.length} phishing and ${targets.legit.length} legitimate URLs (${done.size} already done).`);

  const {loadPlaywright, resolveBrowser} = require(join(root, 'scripts/browser-runtime.cjs'));
  const {playwright} = loadPlaywright();
  const browser = await playwright.chromium.launch({headless: true, executablePath: resolveBrowser(playwright.chromium), args: ['--disable-extensions', '--no-first-run', '--mute-audio']});
  const collectorSource = collectDocument.toString();
  const counts = {};
  let index = 0, finished = 0;
  const worker = async () => {
    while (index < interleaved.length) {
      const entry = interleaved[index++];
      const id = sampleId(entry.url, entry.label);
      const result = await visit(browser, entry, options, collectorSource);
      const collectedAt = new Date().toISOString();
      let written = 0;
      for (const record of result.records) {
        try {
          const row = toObservation(record, collectedAt);
          if (done.has(row.sampleId)) continue;
          done.add(row.sampleId);
          await appendFile(out, JSON.stringify(row) + '\n', 'utf8');
          written++;
        } catch (error) { result.outcome = `feature_error`; }
      }
      counts[`${entry.label}:${result.outcome}`] = (counts[`${entry.label}:${result.outcome}`] || 0) + 1;
      await appendFile(log, JSON.stringify({sampleId: id, url: entry.url, label: entry.label, source: entry.source,
        outcome: result.outcome, records: written, at: collectedAt}) + '\n', 'utf8');
      finished++;
      if (finished % 25 === 0 || finished === interleaved.length) {
        console.log(`${finished}/${interleaved.length}`, JSON.stringify(counts));
      }
    }
  };
  try {
    await Promise.all(Array.from({length: options.concurrency}, worker));
  } finally {
    await browser.close();
  }
  console.log('Done.', JSON.stringify(counts));
  console.log(`Observations: ${out}\nNext: python ml/prepare_dataset.py --input ${options.out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`Crawler: ${error.message}`); process.exitCode = 1; });
}
