// BL-07: run saved PhreshPhish pages through the extension's own collector, offline.
// Each page's HTML is served at its original URL inside an isolated headless Chromium with
// page JavaScript disabled and every other request blocked, so nothing is fetched from the
// internet. The collector snapshot is converted to the 21 schema-1.0.0 features (ADR-01:
// no URL path, query or page text). Labels come from the dataset, never from the rules.
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import {createGunzip} from 'node:zlib';
import {createInterface} from 'node:readline';
import {resolve, join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectDocument} from '../../extension/core/collector.js';
import {extractFeatures} from '../../extension/core/features.js';
import {registrableDomain} from './domain.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));

export const siteGroup = hostname => 'g' + createHash('sha256').update(registrableDomain(hostname)).digest('hex').slice(0, 20);

export async function* readRows(file) {
  const input = createReadStream(file);
  const lines = createInterface({input: file.endsWith('.gz') ? input.pipe(createGunzip()) : input, crlfDelay: Infinity});
  for await (const line of lines) if (line.trim()) yield JSON.parse(line);
}

const isoDate = value => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
};

export function toObservation(row, snapshot, split) {
  const features = extractFeatures(snapshot);
  const date = isoDate(row.date) || new Date(0).toISOString();
  return {
    kind: 'labeled_observation',
    sampleId: 'p' + String(row.sha256).replace(/[^a-f0-9]/gi, '').slice(0, 40),
    siteGroup: siteGroup(new URL(row.url).hostname),
    featureSchemaVersion: features.schemaVersion, featureNames: features.featureNames, features: features.values,
    label: row.label,
    provenance: {type: 'independent_label', source: `phreshphish_${split}`, collectedAt: date, labelledAt: date}
  };
}

export async function snapshotHtml(context, url, html, collectorSource, timeout = 15000) {
  const page = await context.newPage();
  try {
    // Serve the saved HTML for the first main-frame navigation only (the browser may normalise
    // the URL: trailing slash, punycode, fragment). Later navigations, e.g. meta refresh, are blocked.
    let served = false;
    await page.route('**/*', route => {
      const request = route.request();
      if (!served && request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        served = true;
        return route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: html});
      }
      return route.abort('blockedbyclient');
    });
    // A hard limit for the whole page: a renderer stuck on a huge document must not block the run.
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timeout: page limit')), timeout * 2); });
    try {
      return await Promise.race([limit, (async () => {
        await page.goto(url, {waitUntil: 'domcontentloaded', timeout});
        return page.evaluate(`(${collectorSource})(document, {})`);
      })()]);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await Promise.race([page.close().catch(() => {}), new Promise(done => setTimeout(done, 5000))]);
  }
}

function parseArgs(argv) {
  const options = {input: 'ml/data/phreshphish', output: 'ml/data/phreshphish', concurrency: 4};
  for (let i = 0; i < argv.length; i += 2) {
    const [key, value] = [argv[i], argv[i + 1]];
    if (key === '--input') options.input = value;
    else if (key === '--output') options.output = value;
    else if (key === '--concurrency') options.concurrency = Math.max(1, Math.min(16, Number(value) || 4));
    else throw new Error(`Unknown option ${key}. Usage: node ml/phreshphish/snapshot.mjs [--input DIR] [--output DIR] [--concurrency 4]`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const {loadPlaywright, resolveBrowser} = require(join(root, 'scripts/browser-runtime.cjs'));
  const {playwright} = loadPlaywright();
  const launch = async () => {
    const browser = await playwright.chromium.launch({headless: true, executablePath: resolveBrowser(playwright.chromium),
      // Belt and braces: a dead proxy and failing DNS, so even a preconnect cannot reach the internet.
      proxy: {server: 'http://127.0.0.1:9'},
      args: ['--disable-extensions', '--no-first-run', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-background-networking', '--dns-prefetch-disable']});
    const context = await browser.newContext({javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false,
      viewport: {width: 1366, height: 900}});
    return {browser, context};
  };
  // A very large saved page can crash Chromium; relaunch once per crash and retry that page once.
  let session = await launch(), relaunching = null, restarts = 0;
  const recover = async broken => {
    if (session !== broken) return;
    relaunching ??= (async () => {
      restarts++;
      await broken.browser.close().catch(() => {});
      session = await launch();
      relaunching = null;
    })();
    await relaunching;
  };
  const collectorSource = collectDocument.toString();
  const summary = {};
  const groupsBySplit = {};
  try {
    for (const split of ['train', 'test']) {
      const file = resolve(options.input, `${split}-sample.jsonl.gz`);
      if (!existsSync(file)) throw new Error(`Missing ${file}. Run ml/phreshphish/sample.py first.`);
      const rows = [], outcomes = {};
      let done = 0;
      const queue = readRows(file)[Symbol.asyncIterator]();
      const worker = async () => {
        for (;;) {
          const next = await queue.next();
          if (next.done) return;
          const row = next.value;
          let outcome = 'ok';
          for (let attempt = 0; attempt < 2; attempt++) {
            const current = session;
            try {
              outcome = 'ok';
              const snapshot = await snapshotHtml(current.context, row.url, row.html, collectorSource);
              if (snapshot?.coverage?.status === 'unavailable') outcome = 'unavailable';
              else if ((snapshot.coverage.visitedElements || 0) < 15) outcome = 'near_empty';
              else rows.push(toObservation(row, snapshot, split));
              break;
            } catch (error) {
              outcome = /Timeout/i.test(error.message) ? 'timeout' : 'error';
              if (current.browser.isConnected() && !/closed|crash/i.test(error.message)) break;
              await recover(current);
              outcome = 'browser_crash';
            }
          }
          const key = `${row.label}:${outcome}`;
          outcomes[key] = (outcomes[key] || 0) + 1;
          if (++done % 500 === 0) console.log(`  ${split}: ${done} pages`, JSON.stringify(outcomes));
        }
      };
      // The async iterator is shared; serialise next() calls through a simple lock.
      let lock = Promise.resolve();
      const shared = queue.next.bind(queue);
      queue.next = () => (lock = lock.then(shared, shared));
      await Promise.all(Array.from({length: options.concurrency}, worker));
      groupsBySplit[split] = new Set(rows.map(r => r.siteGroup));
      summary[split] = {outcomes, rows};
    }
    // The official split can share sites between train and test; drop such test rows so groups never overlap.
    const overlap = summary.test.rows.filter(r => groupsBySplit.train.has(r.siteGroup));
    summary.test.rows = summary.test.rows.filter(r => !groupsBySplit.train.has(r.siteGroup));
    await mkdir(resolve(options.output), {recursive: true});
    for (const split of ['train', 'test']) {
      const rows = summary[split].rows.sort((a, b) => a.sampleId.localeCompare(b.sampleId));
      await writeFile(resolve(options.output, `${split}.jsonl`), rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    }
    const report = {
      collectorSha256: createHash('sha256').update(await readFile(join(root, 'extension/core/collector.js'))).digest('hex'),
      javaScript: 'disabled', browserRestarts: restarts, network: 'all requests blocked except the saved HTML',
      train: {outcomes: summary.train.outcomes, rows: summary.train.rows.length},
      test: {outcomes: summary.test.outcomes, rows: summary.test.rows.length, droppedForGroupOverlap: overlap.length}
    };
    await writeFile(resolve(options.output, 'snapshot-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await session.browser.close().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`PhreshPhish snapshot: ${error.message}`); process.exitCode = 1; });
}
