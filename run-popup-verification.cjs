/* Actual popup DOM/module tests with a controlled Chrome API boundary.
   This does not simulate a native toolbar click or prove an activeTab grant. */
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const {loadPlaywright, resolveBrowser} = require('./scripts/browser-runtime.cjs');
const root = __dirname;
const evidenceDir = path.join(root, 'evidence');
const {playwright, playwrightPackage} = loadPlaywright();
const executable = resolveBrowser(playwright.chromium);
const report = {
  generatedAt: new Date().toISOString(),
  kind: 'popup_DOM_integration_with_controlled_Chrome_API',
  scope: 'Real popup HTML, styles and application modules in Chrome; real collector snapshots from inert local fixtures; controlled chrome.tabs and chrome.scripting responses and navigation events.',
  limitation: 'Not a native toolbar / activeTab integration test, live-site accuracy benchmark or participant study. Chrome APIs are mocked at the popup boundary; the separate MV3 smoke checks actual extension loading.',
  environment: {node:process.version, playwright:playwrightPackage.version, executable, locale:'en-GB', timezone:'Asia/Qyzylorda'},
  network: {fulfilledLocally:0, blockedUnknown:[]}, tests:[], screenshots:[]
};
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
async function sourceHashes() {
  const files = ['extension/popup.html', 'extension/popup.js', 'extension/styles.css',
    'extension/core/collector.js', 'extension/core/analyzer.js', 'extension/core/render.js', 'extension/study-config.js'];
  return Object.fromEntries(await Promise.all(files.map(async file => [file, hash(await fs.readFile(path.join(root,file)))])));
}
async function test(name, run) {
  const start = performance.now();
  try { const details=await run();report.tests.push({name,status:'PASS',durationMs:Math.round(performance.now()-start), ...details}); }
  catch (error) { report.tests.push({name,status:'FAIL',durationMs:Math.round(performance.now()-start),error:String(error.stack || error)}); }
}

// The returned snapshot is captured at injection time so a later navigation cannot
// magically rewrite an already pending scan. This deliberately tests stale replies.
function installChromeBoundary() {
  const NativeDate = Date;
  const event = () => {
    const listeners = new Set();
    return {addListener:fn=>listeners.add(fn), removeListener:fn=>listeners.delete(fn),
      hasListener:fn=>listeners.has(fn), emit:(...args)=>{for(const fn of [...listeners])fn(...args);}};
  };
  const updated = event(), activated = event(), removed = event();
  const qa = window.__qa = {
    nowMs: NativeDate.parse('2026-11-12T01:00:00.000Z'),
    tab:{id:17,windowId:1,active:true,status:'complete',url:'https://fixture.test/01-benign.html'},
    snapshot:null, documentId:'document-1', verificationDocumentId:null,
    hold:false, rejectInjection:false, collectionCalls:0, verificationCalls:0,
    queryCalls:0, getCalls:0, pending:[], errors:[],
    configure(options){Object.assign(this,options);},
    release(){for(const resolve of this.pending.splice(0))resolve();},
    updated:(id,change)=>updated.emit(id,change),
    activated:info=>activated.emit(info), removed:(id,info={windowId:1})=>removed.emit(id,info)
  };
  class ClockDate extends NativeDate {
    constructor(...args){super(...(args.length ? args : [qa.nowMs]));}
    static now(){return qa.nowMs;}
  }
  window.Date = ClockDate;
  Object.defineProperty(window,'chrome',{configurable:true,value:{
    tabs:{
      query:async()=>{qa.queryCalls++;return qa.tab ? [structuredClone(qa.tab)] : [];},
      get:async id=>{qa.getCalls++;if(!qa.tab || id!==qa.tab.id)throw new Error('Tab closed');return structuredClone(qa.tab);},
      onUpdated:updated,onActivated:activated,onRemoved:removed
    },
    scripting:{executeScript:async options=>{
      if(options.func.name==='collectDocument') {
        qa.collectionCalls++;
        const snapshot = structuredClone(qa.snapshot), documentId = qa.documentId;
        if(qa.hold)await new Promise(resolve=>qa.pending.push(resolve));
        if(qa.rejectInjection)throw new Error('Cannot access contents of this page');
        return [{frameId:0,documentId,result:snapshot}];
      }
      qa.verificationCalls++;
      return [{frameId:0,documentId:qa.verificationDocumentId || qa.documentId,result:true}];
    }}
  }});
}

(async()=>{
  await fs.mkdir(evidenceDir,{recursive:true});
  report.sourceSha256 = await sourceHashes();
  report.runnerSha256 = hash(await fs.readFile(__filename));
  const {collectDocument} = await import(pathToFileURL(path.join(root,'extension/core/collector.js')).href);
  const collectorSource = collectDocument.toString();
  const browser = await playwright.chromium.launch({headless:true,executablePath:executable,
    args:['--no-first-run','--no-default-browser-check','--disable-background-networking']});
  report.environment.browser = browser.version();
  const context = await browser.newContext({viewport:{width:430,height:720},deviceScaleFactor:1,locale:'en-GB',timezoneId:'Asia/Qyzylorda'});
  const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
  await context.route('**/*',async route=>{
    const url = new URL(route.request().url());
    if(!['popup-e.test','popup-l.test','fixture.test'].includes(url.hostname)) {
      report.network.blockedUnknown.push(url.origin+url.pathname);return route.abort('blockedbyclient');
    }
    // Rules-only behaviour is verified here; model integration is covered by ml/test-hybrid.mjs.
    if(url.pathname==='/extension/model/rf-model.json') return route.fulfill({status:404,body:'No model in popup verification'});
    if(url.hostname==='popup-l.test' && url.pathname==='/extension/study-config.js') {
      report.network.fulfilledLocally++;
      return route.fulfill({contentType:mime['.js'],body:"export const DISPLAY_CONDITION = 'L'; export const EXPLANATION_MODE = 'llm';"});
    }
    const relative = url.hostname==='fixture.test' ? path.join('fixtures',path.basename(url.pathname)) : url.pathname.replace(/^\/+/, '');
    const file = path.resolve(root,relative);
    if(!file.startsWith(root+path.sep) || !mime[path.extname(file)]) {
      report.network.blockedUnknown.push(url.origin+url.pathname);return route.abort('blockedbyclient');
    }
    try {report.network.fulfilledLocally++;return route.fulfill({contentType:mime[path.extname(file)],body:await fs.readFile(file)});}
    catch {return route.fulfill({status:404,body:'Local test resource not found'});}
  });
  const readFixture = async(file, addFrame=false)=>{
    const page = await context.newPage();
    try {
      await page.goto('https://fixture.test/'+file+'?session=QUERY_SENTINEL#FRAGMENT_SENTINEL');
      if(addFrame)await page.evaluate(()=>document.body.append(document.createElement('iframe')));
      return await page.evaluate(source=>(0,eval)('('+source+')')(document),collectorSource);
    } finally {await page.close();}
  };
  const snapshots = {
    low:await readFixture('02-same-host-login.html'),
    high:await readFixture('03-http-form.html'),
    caution:await readFixture('05-url-label-mismatch.html'),
    frames:await readFixture('09-unscanned-frame.html'),
    partial:await readFixture('13-cross-origin-frame.html'),
    highPartial:await readFixture('03-http-form.html',true)
  };
  const openPopup = async(options={},condition='E')=>{
    const page = await context.newPage();
    await page.addInitScript(installChromeBoundary);
    const errors=[];page.on('pageerror',error=>errors.push(String(error)));
    page.popupErrors=errors;
    await page.goto('http://popup-'+condition.toLowerCase()+'.test/extension/popup.html');
    await page.waitForFunction(()=>document.querySelector('#scan-status')?.dataset.state==='ready');
    await page.evaluate(options=>window.__qa.configure(options),{snapshot:snapshots.low,...options});
    return page;
  };
  const state = (page,wanted)=>page.waitForFunction(wanted=>document.querySelector('#scan-status').dataset.state===wanted,wanted,{timeout:5000});
  const scan = async(page,wanted='complete')=>{await page.locator('#scan').click();await state(page,wanted);};
  const noMetadata = async page=>{
    assert.equal(await page.locator('#scan-domain').innerText(),'Not scanned yet');
    assert.equal(await page.locator('#scan-time').innerText(),'Not completed');
    assert.ok(!await page.locator('#scan-time').getAttribute('datetime'));
  };
  const cleared = async page=>{
    await noMetadata(page);
    assert.equal(await page.locator('#result').innerText(),'');
    assert.ok(!await page.locator('#result').getAttribute('data-category'));
  };
  const screenshot = async(page,name)=>{
    const file = path.join(evidenceDir,name);
    await page.screenshot({path:file,fullPage:true});
    report.screenshots.push({file:'evidence/'+name,sha256:hash(await fs.readFile(file)),origin:'Actual popup DOM with controlled Chrome API responses; no image compositing.'});
  };
  const withPopup = async(options,run,condition='E')=>{
    const page=await openPopup(options,condition);
    try {const result=await run(page);assert.deepEqual(page.popupErrors,[]);return result;}
    finally {await page.close();}
  };
  try {
    await test('Ready popup has no invented domain, timestamp or automatic collection',()=>withPopup({},async page=>{
      await noMetadata(page);
      assert.equal(await page.locator('#result').isVisible(),false);
      assert.equal(await page.locator('.scan-scope').count(),0);
      assert.equal(await page.evaluate(()=>window.__qa.collectionCalls),0);
      assert.equal(await page.locator('#scan').isEnabled(),true);
      assert.equal(await page.locator('#scan-status').getAttribute('role'),'status');
      assert.equal(await page.locator('#scan-status').getAttribute('aria-atomic'),'true');
      assert.equal(await page.locator('#scan-status #status-detail').count(),1);
    }));
    await test('Successful scan binds a sanitised domain and local completion time to the collected snapshot',()=>withPopup({hold:true},async page=>{
      await page.locator('#scan').click();await state(page,'scanning');await noMetadata(page);
      assert.equal(await page.locator('#scan').isDisabled(),true);
      const finished='2026-11-12T02:03:04.000Z';
      await page.evaluate(iso=>{window.__qa.nowMs=Date.parse(iso);window.__qa.release();},finished);
      await state(page,'complete');
      assert.equal(await page.locator('#scan-domain').innerText(),'fixture.test');
      assert.equal(await page.locator('#scan-time').getAttribute('datetime'),finished);
      assert.match(await page.locator('#scan-time').innerText(),/0?7:03:04/);
      assert.equal(await page.locator('#result .risk').innerText(),'Low observed risk');
      assert.equal(await page.locator('#result').getAttribute('data-category'),'low');
      assert.doesNotMatch(await page.locator('body').innerText(),/QUERY_SENTINEL|FRAGMENT_SENTINEL|INPUT_SECRET|ACTION_QUERY_SECRET|02-same-host-login/);
      assert.equal(await page.locator('#scan').isEnabled(),true);
      assert.match(await page.locator('#scan').innerText(),/again/i);
      await screenshot(page,'popup-complete.png');
      return {category:'low',hostname:'fixture.test',completedAt:finished,localTimeZone:'Asia/Qyzylorda'};
    }));
    await test('A repeat scan replaces the result and completion time',()=>withPopup({},async page=>{
      await scan(page);
      const previous=await page.locator('#scan-time').getAttribute('datetime');
      await page.evaluate(snapshot=>{window.__qa.snapshot=snapshot;window.__qa.nowMs+=90000;},snapshots.caution);
      await scan(page);
      assert.equal(await page.locator('#result').getAttribute('data-category'),'caution');
      assert.notEqual(await page.locator('#scan-time').getAttribute('datetime'),previous);
      assert.equal(await page.evaluate(()=>window.__qa.collectionCalls),2);
    }));
    await test('Partial coverage has a readable reason and its own scan status',()=>withPopup({snapshot:snapshots.partial},async page=>{
      await scan(page,'partial');
      assert.equal(await page.locator('#result').getAttribute('data-category'),'indeterminate');
      assert.match(await page.locator('#status-detail').innerText(),/frame|embedded/i);
      assert.doesNotMatch(await page.locator('#status').innerText(),/complete/i);
      assert.equal(await page.locator('#scan-domain').innerText(),'fixture.test');
      assert.ok(await page.locator('#scan-time').getAttribute('datetime'));
      await screenshot(page,'popup-partial.png');
    }));
    await test('High risk remains visible together with partial coverage',()=>withPopup({snapshot:snapshots.highPartial},async page=>{
      await scan(page,'partial');
      assert.equal(await page.locator('#result .risk').innerText(),'High risk indicators');
      assert.equal(await page.locator('#result').getAttribute('data-category'),'high');
      assert.match(await page.locator('#result .coverage').innerText(),/partial/i);
      assert.ok(await page.locator('#result .evidence li').count()>0);
      await screenshot(page,'popup-high-partial.png');
    }));
    await test('Scope summary shows actual parent and child counts from the collector',()=>withPopup({snapshot:snapshots.frames},async page=>{
      await scan(page,'complete');
      assert.equal(await page.locator('#result .risk').innerText(),'Low observed risk');
      assert.equal(await page.locator('.scan-scope').count(),1);
      for(const [name,value] of Object.entries({checkedDocuments:2,checkedFrames:1,skippedFrames:0,sampledForms:0,sampledLinks:1})){
        assert.equal(await page.locator(`[data-scope="${name}"] dd`).innerText(),String(value));
      }
      assert.equal(await page.locator('[data-scope="visitedElements"] dd').innerText(),String(snapshots.frames.coverage.visitedElements));
      await screenshot(page,'popup-same-origin-frames.png');
    }));
    await test('Legacy snapshots without counters do not claim a measured scope',async()=>{
      const snapshot=structuredClone(snapshots.low);
      for(const key of ['checkedDocuments','checkedFrames','skippedFrames','visitedElements','sampledLinks','sampledForms'])delete snapshot.coverage[key];
      return withPopup({snapshot},async page=>{
        await scan(page,'complete');assert.equal(await page.locator('.scan-scope').count(),0);
        assert.equal(await page.locator('#result .risk').innerText(),'Low observed risk');
      });
    });
    await test('Unsupported page is unavailable without an invented successful scan',()=>withPopup({tab:{id:17,windowId:1,active:true,status:'complete',url:'chrome://settings/'}},async page=>{
      await scan(page,'unavailable');await noMetadata(page);
      assert.equal(await page.locator('#result').getAttribute('data-category'),'unavailable');
      assert.equal(await page.locator('.scan-scope').count(),0);
      assert.equal(await page.evaluate(()=>window.__qa.collectionCalls),0);
      assert.ok((await page.locator('#status-detail').innerText()).length>20);
    }));
    await test('Denied page access clears previous metadata and offers retry',()=>withPopup({},async page=>{
      await scan(page);
      await page.evaluate(()=>window.__qa.rejectInjection=true);
      await scan(page,'unavailable');await noMetadata(page);
      assert.equal(await page.locator('#result .risk').innerText(),'Unavailable');
      assert.equal(await page.locator('#scan').isEnabled(),true);
    }));
    await test('Malformed collector output cannot be displayed as a completed scan',()=>withPopup({snapshot:{}},async page=>{
      await scan(page,'unavailable');await noMetadata(page);
      assert.equal(await page.locator('#result').getAttribute('data-category'),'unavailable');
    }));
    await test('Missing document identity prevents a claimed completed scan',()=>withPopup({documentId:null},async page=>{
      await scan(page,'unavailable');await noMetadata(page);
      assert.equal(await page.locator('#result').getAttribute('data-category'),'unavailable');
    }));
    await test('Repeated clicks while collection is pending never start overlapping collectors',()=>withPopup({hold:true},async page=>{
      await page.locator('#scan').click();await state(page,'scanning');
      await page.evaluate(()=>{for(let i=0;i<3;i++)document.querySelector('#scan').dispatchEvent(new MouseEvent('click',{bubbles:true}));});
      assert.equal(await page.evaluate(()=>window.__qa.collectionCalls),1);
      await page.evaluate(()=>window.__qa.release());await state(page,'complete');
      assert.equal(await page.evaluate(()=>window.__qa.collectionCalls),1);
    }));
    await test('Navigation after completion invalidates the old result, domain and time',()=>withPopup({},async page=>{
      await scan(page);
      await page.evaluate(()=>{window.__qa.tab.url='https://different.test/next';window.__qa.updated(17,{url:window.__qa.tab.url,status:'loading'});});
      await state(page,'changed');await cleared(page);
      assert.equal(await page.locator('#scan').isEnabled(),true);
    }));
    await test('Navigation during a pending scan rejects its late result and keeps collection serial',()=>withPopup({hold:true},async page=>{
      await page.locator('#scan').click();await state(page,'scanning');
      await page.evaluate(()=>{window.__qa.tab.url='https://different.test/next';window.__qa.updated(17,{url:window.__qa.tab.url,status:'loading'});});
      await state(page,'changed');await cleared(page);
      assert.equal(await page.locator('#scan').isDisabled(),true);
      await page.evaluate(()=>{document.querySelector('#scan').dispatchEvent(new MouseEvent('click',{bubbles:true}));window.__qa.release();});
      await page.waitForFunction(()=>!document.querySelector('#scan').disabled);
      await state(page,'changed');await cleared(page);
      assert.equal(await page.evaluate(()=>window.__qa.collectionCalls),1);
    }));
    await test('A replaced document with an unchanged URL cannot reuse the old result',()=>withPopup({verificationDocumentId:'replacement-document'},async page=>{
      await scan(page,'changed');await cleared(page);
    }));
    await test('Switching tabs invalidates a completed result',()=>withPopup({},async page=>{
      await scan(page);
      await page.evaluate(()=>{window.__qa.tab={id:18,windowId:1,active:true,status:'complete',url:'https://different.test/'};window.__qa.activated({tabId:18,windowId:1});});
      await state(page,'changed');await cleared(page);
    }));
    await test('Closing the scanned tab invalidates a completed result',()=>withPopup({},async page=>{
      await scan(page);
      await page.evaluate(()=>{window.__qa.tab=null;window.__qa.removed(17);});
      await state(page,'changed');await cleared(page);
    }));
    await test('Keyboard activation works and a long hostname wraps without horizontal overflow',async()=>{
      const hostname=Array.from({length:4},()=> 'a'.repeat(55)).join('.')+'.test';
      const snapshot=structuredClone(snapshots.low);snapshot.page.hostname=hostname;
      for(const form of snapshot.forms){form.destination.hostname=hostname;if(form.source)form.source.hostname=hostname;}
      for(const link of snapshot.links)if(link.source)link.source.hostname=hostname;
      return withPopup({snapshot,tab:{id:17,windowId:1,active:true,status:'complete',url:'https://'+hostname+'/private?secret=NOT_FOR_UI'}},async page=>{
        await page.locator('#scan').focus();await page.keyboard.press('Enter');await state(page,'complete');
        assert.equal(await page.locator('#scan-domain').innerText(),hostname);
        assert.doesNotMatch(await page.locator('body').innerText(),/NOT_FOR_UI|\/private/);
        const layout=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,domain:document.querySelector('#scan-domain').getBoundingClientRect().toJSON()}));
        assert.ok(layout.scroll<=layout.client+1,'Popup must not scroll horizontally');
        assert.ok(layout.domain.right<=layout.client+1,'Domain stays inside popup');
        await screenshot(page,'popup-long-domain.png');
        return {hostnameLength:hostname.length,viewportWidth:layout.client};
      });
    });
    await test('E and L keep the same status and detector output; only E displays evidence',async()=>{
      const results={};
      for(const condition of ['E','L'])await withPopup({snapshot:snapshots.highPartial},async page=>{
        await scan(page,'partial');
        results[condition]=await page.evaluate(()=>({status:document.querySelector('#status').textContent,detail:document.querySelector('#status-detail').textContent,
          domain:document.querySelector('#scan-domain').textContent,time:document.querySelector('#scan-time').getAttribute('datetime'),category:document.querySelector('#result').dataset.category,
          risk:document.querySelector('.risk').textContent,coverage:document.querySelector('.coverage').textContent,action:document.querySelector('.action').textContent,
          limitations:document.querySelector('.limitations').textContent,scope:document.querySelector('.scan-scope')?.textContent,
          evidence:document.querySelectorAll('.evidence li').length}));
      },condition);
      const {evidence:e,...sharedE}=results.E, {evidence:l,...sharedL}=results.L;
      assert.deepEqual(sharedE,sharedL);assert.ok(e>0);assert.equal(l,0);
      return {sharedState:sharedE.status,sharedCategory:sharedE.category,evidenceCounts:{E:e,L:l}};
    });
    await test('Popup verification uses only local resources and leaves sources unchanged',async()=>{
      assert.deepEqual(report.network.blockedUnknown,[]);
      assert.deepEqual(await sourceHashes(),report.sourceSha256);
      return {fulfilledLocally:report.network.fulfilledLocally,sourceFiles:Object.keys(report.sourceSha256).length};
    });
  } finally {await context.close();await browser.close();}
  report.finishedAt=new Date().toISOString();
  report.summary={passed:report.tests.filter(t=>t.status==='PASS').length,failed:report.tests.filter(t=>t.status==='FAIL').length,total:report.tests.length};
  await fs.writeFile(path.join(evidenceDir,'popup-verification.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({summary:report.summary,browser:report.environment.browser,report:'evidence/popup-verification.json',scope:report.limitation},null,2));
  if(report.summary.failed){process.exitCode=1;for(const test of report.tests.filter(t=>t.status==='FAIL'))console.error(test.name+'\n'+test.error);}
})().catch(async error=>{
  report.fatalError=String(error.stack||error);
  await fs.mkdir(evidenceDir,{recursive:true});
  await fs.writeFile(path.join(evidenceDir,'popup-verification.json'),JSON.stringify(report,null,2)+'\n');
  console.error(report.fatalError);process.exitCode=1;
});
