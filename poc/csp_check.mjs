// Loads a throwaway MV3 extension with the project's CSP and checks ADR-02.
import {chromium} from 'playwright';
import {mkdtempSync, writeFileSync, copyFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
let externalHits = 0;
const server = createServer((req, res) => { externalHits++; res.setHeader('access-control-allow-origin', '*'); res.end('{}'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const external = `http://127.0.0.1:${server.address().port}/`;
const dir = mkdtempSync(join(tmpdir(), 'poc-'));
for (const f of ['model.js', 'infer.js']) copyFileSync(new URL(f, import.meta.url), join(dir, f));
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({manifest_version: 3, name: 'poc', version: '1.0',
  background: {service_worker: 'sw.js'},
  content_security_policy: {extension_pages: "script-src 'self'; object-src 'none'; connect-src 'none'"}}));
writeFileSync(join(dir, 'sw.js'), '');
writeFileSync(join(dir, 'data.json'), '{}');
writeFileSync(join(dir, 'page.html'), '<script type="module" src="page.js"></script>');
writeFileSync(join(dir, 'page.js'), `import m from './model.js'; import {predict} from './infer.js';
const out = {};
const x = [0,20,3,0,0,0,0,1,1,1,0,0,0,0,5,0,1,0,0,0,50];
const s = performance.now(); for (let i = 0; i < 1000; i++) predict(m, x);
out.meanMs = (performance.now() - s) / 1000;
out.staticImport = true;
const blocked = url => fetch(url).then(() => false, () => true);
out.ownFileFetchBlocked = await blocked('data.json');
out.externalFetchBlocked = await blocked('${external}');
document.title = JSON.stringify(out);`);
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'prof-')), {
  ...(process.env.BROWSER_EXECUTABLE ? {executablePath: process.env.BROWSER_EXECUTABLE} : {channel: 'chrome'}),
  headless: true, ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'], 
});
// Same loading method as run-extension-smoke.cjs (CDP Extensions.loadUnpacked).
const cdp = await ctx.browser().newBrowserCDPSession();
const {id} = await cdp.send('Extensions.loadUnpacked', {path: dir});
const page = await ctx.newPage();
await page.goto(`chrome-extension://${id}/page.html`);
await page.waitForFunction(() => document.title.startsWith('{'), null, {timeout: 15000});
console.log('browser', ctx.browser().version(), await page.title(), 'externalHits', externalHits);
await ctx.close();
server.close();
