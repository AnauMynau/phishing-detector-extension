/* Reproducible, isolated, real-browser checks. No user browser profile is opened.
   Run npm ci once; all test dependencies are local to this project.
   BROWSER_EXECUTABLE may select another installed Chromium browser. */
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const root = __dirname;
const evidenceDir = path.join(root, 'evidence');
const {loadPlaywright, resolveBrowser} = require('./scripts/browser-runtime.cjs');
const {playwright, playwrightPackage} = loadPlaywright();
const executable = resolveBrowser(playwright.chromium);
const report = {
  generatedAt: new Date().toISOString(),
  kind: 'actual_isolated_headless_browser_verification',
  fixtures: 'Authored inert HTML; not real-world phishing observations or participant data.',
  environment: {node: process.version, playwright: playwrightPackage.version, executable, platform: process.platform},
  network: {requests: 0, fulfilledLocally: 0, blockedUnknown: [], continuedToNetwork: 0},
  tests: [], screenshots: [], observedLimitations: [],
  extensionInstallation: 'Not tested: this runner verifies the shared collector/analyzer/presentation path and actual demo DOM, not MV3 toolbar grants or extension installation.'
};
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
async function hashFiles(dir, prefix='') {
  const out={};
  for (const entry of await fs.readdir(dir, {withFileTypes:true})) {
    const relative=path.posix.join(prefix,entry.name);
    if (entry.isDirectory()) Object.assign(out, await hashFiles(path.join(dir,entry.name),relative));
    else out[relative]=hash(await fs.readFile(path.join(dir,entry.name)));
  }
  return out;
}
async function test(name, fn) {
  const start=performance.now();
  try { const details=await fn(); report.tests.push({name,status:'PASS',durationMs:Math.round((performance.now()-start)*100)/100,...details}); }
  catch (error) { report.tests.push({name,status:'FAIL',durationMs:Math.round((performance.now()-start)*100)/100,error:String(error.stack||error)}); }
}
const independentlySpecified = {
  '01-benign': ['low',[], 'complete',1,0],
  '02-same-host-login': ['low',[], 'complete',0,1],
  '03-http-form': ['high',['A3-R01'], 'complete',0,1],
  '04-legitimate-provider': ['caution',['A3-R02'], 'complete',0,1],
  '05-url-label-mismatch': ['caution',['A3-R03'], 'complete',1,0],
  '06-http-page': ['high',['A3-R04'], 'complete',0,1],
  '07-hidden-form': ['low',['A3-O01'], 'complete',0,1],
  '08-scripted-submit': ['indeterminate',[], 'partial',0,1],
  '09-unscanned-frame': ['low',[], 'complete',1,0],
  '10-unsupported-action': ['indeterminate',[], 'partial',0,1],
  '11-cap': ['indeterminate',[], 'partial',0,0],
  '12-plain-link-label': ['low',[], 'complete',1,0],
  '13-cross-origin-frame': ['indeterminate',[], 'partial',0,0],
  '14-same-origin-frame-risk': ['high',['A3-R01'], 'complete',0,1],
  '15-sandboxed-frame': ['indeterminate',[], 'partial',0,0]
};
(async()=>{
  await fs.mkdir(evidenceDir,{recursive:true});
  const {collectDocument}=await import(pathToFileURL(path.join(root,'extension/core/collector.js')).href);
  const {analyze,present}=await import(pathToFileURL(path.join(root,'extension/core/analyzer.js')).href);
  const manifest=JSON.parse(await fs.readFile(path.join(root,'fixtures/manifest.json'),'utf8'));
  const before={...(await hashFiles(path.join(root,'extension'),'extension')),...(await hashFiles(path.join(root,'fixtures'),'fixtures')),...(await hashFiles(path.join(root,'demo'),'demo'))};
  report.sourceSha256=before;
  report.runnerSha256=hash(await fs.readFile(__filename));
  const collectorSource=collectDocument.toString();
  const browser=await playwright.chromium.launch({headless:true,executablePath:executable,
    args:['--no-first-run','--no-default-browser-check','--disable-background-networking']});
  report.environment.browser=browser.version();
  const context=await browser.newContext({viewport:{width:1440,height:1100},deviceScaleFactor:1,locale:'en-US'});
  const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8'};
  await context.route('**/*',async route=>{
    report.network.requests++;
    const url=new URL(route.request().url());
    if (url.hostname==='unavailable.test') {
      report.network.fulfilledLocally++;
      return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Inert inaccessible frame</title><p>Cross-origin authored QA page; no network service contacted.</p>'});
    }
    if (!['fixture.test','127.0.0.1'].includes(url.hostname)) {
      report.network.blockedUnknown.push({url:url.origin+url.pathname,method:route.request().method()});
      return route.abort('blockedbyclient');
    }
    let relative;
    const fixture=manifest.cases.find(x=>new URL(x.url).pathname===url.pathname);
    if (fixture) relative=path.join('fixtures',fixture.file);
    else relative=url.pathname.replace(/^\/+/,'');
    const resolved=path.resolve(root,relative);
    if (!resolved.startsWith(root+path.sep) || !mime[path.extname(resolved)]) {
      report.network.blockedUnknown.push({url:url.origin+url.pathname,method:route.request().method()});
      return route.abort('blockedbyclient');
    }
    try {
      const body=await fs.readFile(resolved);
      report.network.fulfilledLocally++;
      return route.fulfill({status:200,contentType:mime[path.extname(resolved)],body});
    } catch {
      report.network.blockedUnknown.push({url:url.origin+url.pathname,method:route.request().method()});
      return route.abort('blockedbyclient');
    }
  });
  const collect=async(page,options={})=>page.evaluate(({source,options})=>{
    const fn=(0,eval)('('+source+')');
    return fn(document,options);
  },{source:collectorSource,options});
  try {
    for (const entry of manifest.cases) await test('DOM '+entry.id,async()=>{
      const page=await context.newPage();
      try {
        await page.goto(entry.url,{waitUntil:'load'});
        await page.evaluate(()=>{
          window.__privateReads=[];
          Object.defineProperty(HTMLInputElement.prototype,'value',{get(){window.__privateReads.push('input.value');throw new Error('Private input read');},configurable:true});
          Object.defineProperty(document,'cookie',{get(){window.__privateReads.push('document.cookie');throw new Error('Cookie read');},configurable:true});
        });
        const snapshot=await collect(page,entry.options||{});
        const result=analyze(snapshot);
        const expected=independentlySpecified[entry.id];
        assert.ok(expected,'Independent expectation exists');
        assert.equal(result.category,expected[0]);
        assert.deepEqual(result.evidence.map(x=>x.ruleId),expected[1]);
        assert.equal(result.coverage.status,expected[2]);
        assert.equal(snapshot.links.length,expected[3]);
        assert.equal(snapshot.forms.length,expected[4]);
        assert.deepEqual(await page.evaluate(()=>window.__privateReads),[]);
        const serial=JSON.stringify({snapshot,result});
        for (const secret of ['INPUT_SECRET_02','QUERY_SECRET_02','ACTION_QUERY_SECRET_02','PAGE_TEXT_SECRET_02','LINK_QUERY_SECRET_05','HIDDEN_SECRET_07']) assert.equal(serial.includes(secret),false,'No sentinel disclosure: '+secret);
        const e=present(result,'E'), l=present(result,'L');
        const {condition:ec,explanation:ee,...eShared}=e;
        const {condition:lc,explanation:le,...lShared}=l;
        assert.deepEqual(eShared,lShared);
        assert.deepEqual(ee,result.evidence);
        assert.deepEqual(le,[]);
        assert.ok(snapshot.coverage.visitedElements<=5000);
        if (entry.id==='11-cap') { assert.equal(snapshot.coverage.visitedElements,12); assert.ok(snapshot.coverage.reasons.includes('element_limit')); }
        if (entry.id==='04-legitimate-provider') assert.ok(result.evidence[0].caveat.includes('may be legitimate'));
        return {url:entry.url.replace(/\?.*$/,'?[redacted test query]'),category:result.category,ruleIds:result.evidence.map(x=>x.ruleId),coverage:result.coverage,visitedElements:snapshot.coverage.visitedElements,inputAndCookieGetterReads:0,displayConditionsShareRisk:true,snapshot};
      } finally {await page.close();}
    });
    await test('Actual DOM link/form limits and open shadow-root coverage',async()=>{
      const page=await context.newPage();
      try {
        await page.goto('https://fixture.test/01-benign.html');
        await page.evaluate(()=>{
          document.body.innerHTML='<h1>Bounded DOM QA</h1>'+Array.from({length:5},(_,i)=>'<a href="/item-'+i+'">Item</a><form action="/session"></form>').join('')+'<div id="shadow-host"></div>';
          document.querySelector('#shadow-host').attachShadow({mode:'open'}).innerHTML='<p>Unscanned</p>';
        });
        const snapshot=await collect(page,{maxLinks:2,maxForms:2});
        assert.equal(snapshot.links.length,2);assert.equal(snapshot.forms.length,2);
        for(const reason of ['link_limit','form_limit','shadow_dom_not_scanned'])assert.ok(snapshot.coverage.reasons.includes(reason));
        assert.equal(analyze(snapshot).category,'indeterminate');
        return {coverage:snapshot.coverage};
      }finally{await page.close();}
    });
    await test('Unsupported document gives unavailable, never low observed risk',async()=>{
      const page=await context.newPage();
      try{
        const result=analyze(await collect(page));
        assert.equal(result.category,'unavailable');
        return {document:'about:blank',category:result.category};
      }finally{await page.close();}
    });
    await test('Documented static-analysis limitation: registered submit listener is not detected',async()=>{
      const page=await context.newPage();
      try{
        await page.goto('https://fixture.test/02-same-host-login.html');
        await page.evaluate(()=>document.querySelector('form').addEventListener('submit',event=>event.preventDefault()));
        const result=analyze(await collect(page));
        assert.equal(result.category,'low');assert.equal(result.coverage.status,'complete');
        assert.ok(result.limitations.includes('JavaScript-intercepted submissions'));
        const limitation='A form listener registered with addEventListener was not detected: the authored HTTPS same-host page retained low observed risk and complete static coverage. The displayed limitation warns that JavaScript-intercepted submissions are not observed. No form was submitted.';
        report.observedLimitations.push(limitation);
        return {observedCategory:result.category,observedCoverage:result.coverage.status,interpretation:'Known limitation observed, not evidence of safety.'};
      }finally{await page.close();}
    });
    await test('Actual demo click renders E/L from one scan and safe failure',async()=>{
      const page=await context.newPage();
      try{
        const errors=[];page.on('pageerror',e=>errors.push(String(e)));
        await page.goto('http://127.0.0.1:4173/demo/index.html',{waitUntil:'networkidle'});
        await page.locator('#fixture').selectOption('03-http-form');
        await page.locator('#scan').waitFor({state:'visible'});
        await page.waitForFunction(()=>!document.querySelector('#scan').disabled);
        await page.locator('#scan').click();
        await page.waitForFunction(()=>window.lastDemoRun?.result?.category==='high');
        assert.equal(await page.locator('#view-e').getAttribute('data-category'),'high');
        assert.equal(await page.locator('#view-l').getAttribute('data-category'),'high');
        assert.equal(await page.locator('#view-e .risk').innerText(),await page.locator('#view-l .risk').innerText());
        assert.ok(await page.locator('#view-e .evidence li').count()>0);
        assert.equal(await page.locator('#view-l .evidence li').count(),0);
        const screenshot=async(name,locator)=>{const target=path.join(evidenceDir,name);await locator.screenshot({path:target});report.screenshots.push({file:'evidence/'+name,sha256:hash(await fs.readFile(target)),origin:'Actual Playwright screenshot of executed demo DOM; no compositing'});};
        await screenshot('browser-demo-explanations.png',page.locator('.views section').nth(0));
        await screenshot('browser-demo-labels.png',page.locator('.views section').nth(1));
        await screenshot('browser-demo-label-content.png',page.locator('#view-l'));
        await screenshot('browser-demo-comparison.png',page.locator('main'));
        const failureNavigation=page.waitForEvent('framenavigated',frame=>frame.url()==='https://unavailable.test/inert.html');
        await page.evaluate(()=>document.querySelector('#fixture-frame').src='https://unavailable.test/inert.html');
        const failureFrame=await failureNavigation;
        await failureFrame.waitForLoadState('load');
        assert.equal(await page.evaluate(()=>document.querySelector('#fixture-frame').contentDocument),null);
        await page.waitForFunction(()=>!document.querySelector('#scan').disabled);
        await page.locator('#scan').press('Enter');
        try { await page.waitForFunction(()=>window.lastDemoRun?.result?.category==='unavailable',null,{timeout:5000}); }
        catch(error) {
          const state=await page.evaluate(()=>({status:document.querySelector('#status').textContent,buttonDisabled:document.querySelector('#scan').disabled,lastDemoRun:window.lastDemoRun,e:document.querySelector('#view-e').textContent,l:document.querySelector('#view-l').textContent}));
          throw new Error(String(error)+'\nActual state: '+JSON.stringify(state)+'\nPage errors: '+JSON.stringify(errors));
        }
        assert.equal(await page.locator('#view-e').getAttribute('data-category'),'unavailable');
        assert.equal(await page.locator('#view-l').getAttribute('data-category'),'unavailable');
        assert.equal(await page.locator('#trace').innerText(),'');
        assert.equal(await page.evaluate(()=>window.lastDemoRun.snapshot),null);
        await screenshot('browser-demo-failure.png',page.locator('main'));
        await screenshot('browser-demo-failure-content.png',page.locator('.views'));
        assert.deepEqual(errors,[]);
        return {actualDemoURL:'http://127.0.0.1:4173/demo/index.html',transport:'Locally fulfilled requests; no listening server required',risk:'high',sharedEandLRisk:true,failure:'cross-origin inaccessible iframe rendered unavailable in both modes',uncaughtPageErrors:errors};
      }finally{await page.close();}
    });
    await test('No unfulfilled external requests during verification',async()=>{
      assert.deepEqual(report.network.blockedUnknown,[]);
      assert.equal(report.network.continuedToNetwork,0);
      assert.equal(report.network.requests,report.network.fulfilledLocally);
      return {...report.network};
    });
    await test('Source stability during browser run',async()=>{
      const after={...(await hashFiles(path.join(root,'extension'),'extension')),...(await hashFiles(path.join(root,'fixtures'),'fixtures')),...(await hashFiles(path.join(root,'demo'),'demo'))};
      assert.deepEqual(after,before);
      return {sourceFiles:Object.keys(before).length};
    });
  }finally{await context.close();await browser.close();}
  report.summary={passed:report.tests.filter(x=>x.status==='PASS').length,failed:report.tests.filter(x=>x.status==='FAIL').length,total:report.tests.length};
  report.finishedAt=new Date().toISOString();
  await fs.writeFile(path.join(evidenceDir,'browser-verification.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({summary:report.summary,browser:report.environment.browser,report:'evidence/browser-verification.json'},null,2));
  if(report.summary.failed){for(const t of report.tests.filter(x=>x.status==='FAIL'))console.error(t.name+'\n'+t.error);process.exitCode=1;}
})().catch(async error=>{
  report.fatalError=String(error.stack||error);
  await fs.mkdir(evidenceDir,{recursive:true});
  await fs.writeFile(path.join(evidenceDir,'browser-verification.json'),JSON.stringify(report,null,2)+'\n');
  console.error(report.fatalError);process.exitCode=1;
});

