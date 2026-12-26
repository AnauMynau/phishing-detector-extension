/* Thin end-to-end slice in a real unpacked MV3 extension: popup, collector, rules, features, local model, policy, render.
   A temporary copy of the extension gets test-only host access to fixture.test, because a toolbar click (activeTab)
   cannot be automated, and MODEL_MODE on. chrome.tabs.query is pointed at the fixture tab. Everything else is the shipped code. */
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {loadPlaywright, resolveBrowser, createProfile, removeProfile} = require('./scripts/browser-runtime.cjs');
const {playwright, playwrightPackage} = loadPlaywright();
const executablePath = resolveBrowser(playwright.chromium);
const root = __dirname;
const out = path.join(root, 'evidence', 'a2');
const rank = {low: 0, indeterminate: 1, caution: 2, high: 3};

async function variant(dir, name, {condition, mode, breakHash}) {
  const target = path.join(dir, name);
  await fs.cp(path.join(root, 'extension'), target, {recursive: true});
  const manifest = JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['*://fixture.test/*'];
  await fs.writeFile(path.join(target, 'manifest.json'), JSON.stringify(manifest));
  await fs.writeFile(path.join(target, 'study-config.js'),
    `export const DISPLAY_CONDITION = '${condition}';\nexport const MODEL_MODE = '${mode}';\n`);
  if (breakHash) await fs.writeFile(path.join(target, 'core', 'model-hash.js'), `export const MODEL_SHA256 = '${'0'.repeat(64)}';\n`);
  return target;
}

(async () => {
  await fs.mkdir(out, {recursive: true});
  const {cases} = JSON.parse(await fs.readFile(path.join(root, 'fixtures', 'manifest.json'), 'utf8'));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'thin-slice-'));
  const profile = await createProfile();
  const context = await playwright.chromium.launchPersistentContext(profile, {headless: true, executablePath,
    viewport: {width: 430, height: 1000}, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--disable-background-networking']});
  const report = {generatedAt: new Date().toISOString(), scope: 'Packaged model (placeholder or trained); checks the ADR-03 policy, not detection quality.',
    environment: {node: process.version, playwright: playwrightPackage.version, browser: context.browser().version(), platform: process.platform},
    extensionRequests: [], rows: []};
  try {
    await context.route(/^https?:/, async route => {
      const url = new URL(route.request().url());
      const entry = cases.find(item => new URL(item.url).pathname === url.pathname);
      if (url.hostname === 'fixture.test' && entry) {
        return route.fulfill({contentType: 'text/html; charset=utf-8', body: await fs.readFile(path.join(root, 'fixtures', entry.file))});
      }
      return url.hostname === 'unavailable.test' ? route.fulfill({contentType: 'text/html', body: '<p>Inert frame</p>'}) : route.abort();
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const settings = {rules: {condition: 'E', mode: 'off'}, E: {condition: 'E', mode: 'on'}, L: {condition: 'L', mode: 'on'},
      badHash: {condition: 'E', mode: 'on', breakHash: true}};
    const ids = {};
    for (const [name, options] of Object.entries(settings)) {
      ids[name] = (await cdp.send('Extensions.loadUnpacked', {path: await variant(temp, name, options)})).id;
    }
    async function scan(name, entry, shot) {
      const popup = await context.newPage();
      const errors = [];
      popup.on('pageerror', error => errors.push(String(error)));
      popup.on('request', request => { if (!request.url().startsWith('chrome-extension://')) report.extensionRequests.push(request.url()); });
      await popup.goto(`chrome-extension://${ids[name]}/popup.html`);
      await popup.evaluate(async url => {
        const [tab] = await chrome.tabs.query({url: url.split('?')[0] + '*'});
        const query = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = async options => options.active ? [await chrome.tabs.get(tab.id)] : query(options);
      }, entry.url);
      const started = performance.now();
      await popup.locator('#scan').click();
      await popup.waitForFunction(() => document.querySelector('#result').dataset.category);
      const ms = performance.now() - started;
      const view = await popup.evaluate(() => ({
        category: document.querySelector('#result').dataset.category,
        status: document.querySelector('#status').textContent,
        coverage: document.querySelector('#result .coverage').textContent,
        action: document.querySelector('#result .action').textContent,
        ml: document.querySelector('#result .ml-status')?.textContent || null,
        ids: [...document.querySelectorAll('#result .trace small')].map(node => node.textContent.split(' · ')[0])
      }));
      if (shot) await popup.screenshot({path: path.join(out, shot), fullPage: true});
      await popup.close();
      assert.deepEqual(errors, []);
      return {...view, ms: Math.round(ms * 10) / 10};
    }
    for (const entry of cases) {
      const page = await context.newPage();
      await page.goto(entry.url, {waitUntil: 'load'});
      const rules = await scan('rules', entry), E = await scan('E', entry, entry.id === '06-http-page' ? 'thin-slice-popup.png' : null);
      const L = await scan('L', entry), bad = await scan('badHash', entry);
      await page.close();
      const row = {fixture: entry.id, rules: rules.category, hybrid: E.category, coverage: E.coverage, evidence: E.ids, scanMs: E.ms};
      report.rows.push(row);
      // Fixture 11 needs a collector option that the popup does not expose, so its manifest expectation does not apply here.
      if (entry.id !== '11-cap') {
        assert.equal(rules.category, entry.expectedCategory, entry.id);
        assert.deepEqual([...new Set(rules.ids)], entry.expectedRuleIds, entry.id);
      }
      assert.ok(rank[E.category] >= rank[rules.category], entry.id);
      assert.deepEqual(E.ids.slice(0, rules.ids.length), rules.ids, entry.id);
      assert.equal(E.coverage, rules.coverage, entry.id);
      assert.match(E.ml, /placeholder|local estimate included/);
      for (const key of ['category', 'status', 'coverage', 'action', 'ml']) assert.equal(L[key], E[key], entry.id);
      assert.deepEqual(L.ids, []);
      assert.equal(bad.category, rules.category);
      assert.match(bad.ml, /unavailable/);
    }
    assert.deepEqual(report.extensionRequests, []);
    report.status = 'PASS';
  } catch (error) {
    report.status = 'FAIL';
    report.error = String(error.stack || error);
    process.exitCode = 1;
  } finally {
    await context.close();
    await removeProfile(profile);
    await fs.rm(temp, {recursive: true, force: true});
    await fs.writeFile(path.join(out, 'thin-slice.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
