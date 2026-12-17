/* Optional isolated toolbar walkthrough. All page requests are fulfilled locally. */
const fs = require('node:fs/promises');
const path = require('node:path');
const {loadPlaywright, resolveBrowser, createProfile, removeProfile} = require('./scripts/browser-runtime.cjs');
const root = __dirname;
(async () => {
  const {playwright} = loadPlaywright();
  const executable = resolveBrowser(playwright.chromium);
  const smokeOnly = process.argv.includes('--smoke');
  const profile = await createProfile();
  let context;
  const stop = () => { if (context) context.close().catch(console.error); };
  try {
    context = await playwright.chromium.launchPersistentContext(profile, {
      headless: smokeOnly, executablePath: executable, viewport: null,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--window-size=1200,850']
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const closed = new Promise(resolve => context.once('close', resolve));
    const mime = {'.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8'};
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (!['127.0.0.1', 'fixture.test'].includes(url.hostname)) return route.abort();
      const relative = url.hostname === 'fixture.test' ? 'fixtures/' + path.basename(url.pathname) : url.pathname.replace(/^\/+/, '');
      const file = path.resolve(root, relative);
      if (!file.startsWith(root + path.sep) || !mime[path.extname(file)]) return route.abort();
      try { await route.fulfill({status:200, contentType:mime[path.extname(file)], body:await fs.readFile(file)}); }
      catch { await route.fulfill({status:404, body:'Local test file not found'}); }
    });
    const browser = context.browser();
    const cdp = await browser.newBrowserCDPSession();
    const loaded = await cdp.send('Extensions.loadUnpacked', {path:path.join(root, 'extension')});
    const evidence = path.join(root, 'evidence');
    await fs.mkdir(evidence, {recursive:true});
    const session = {startedAt:new Date().toISOString(), browser:browser.version(), executable, extensionId:loaded.id,
      scope:'Isolated interactive launcher; a READY message is not proof of a successful toolbar scan.'};
    await fs.writeFile(path.join(evidence, 'interactive-session.json'), JSON.stringify(session,null,2)+'\n');
    const page = context.pages()[0] || await context.newPage();
    await page.goto('http://127.0.0.1:4173/fixtures/01-benign.html');
    console.log(JSON.stringify({status:'READY', ...session}, null, 2));
    console.log('Use the extension toolbar action, then Scan this page. Try https://fixture.test/02-same-host-login.html in this window.');
    console.log('Close this browser window or press Ctrl+C to stop and remove its temporary profile.');
    if (!smokeOnly) await closed;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    try { if (context) await context.close(); }
    finally { await removeProfile(profile); }
  }
})().catch(error => {console.error(error);process.exitCode=1;});