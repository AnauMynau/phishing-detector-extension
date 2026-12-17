/* Isolated unpacked MV3 smoke test. Never uses an existing user profile.
   Requires current Chromium CDP Extensions.loadUnpacked support.
   Does not simulate a toolbar click or grant activeTab permission. */
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {loadPlaywright, resolveBrowser, createProfile, removeProfile} = require('./scripts/browser-runtime.cjs');
const {playwright:pw, playwrightPackage:pwp} = loadPlaywright();
const executable = resolveBrowser(pw.chromium);
const root=__dirname, out=path.join(root,'evidence');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const report={generatedAt:new Date().toISOString(),kind:'isolated_actual_unpacked_MV3_smoke_test',
 environment:{node:process.version,playwright:pwp.version,executable},
 scope:'Load unpacked MV3 extension in a fresh automated browser, boot its actual popup, click scan without a toolbar activeTab grant, verify safe unavailable handling.',
 limitation:'This does not verify toolbar-driven activeTab grants, scanning of a user-selected web tab, Web Store installation or all Chrome/Edge versions.',
 status:'NOT_RUN'};
(async()=>{
 await fs.mkdir(out,{recursive:true});
 report.runnerSha256=hash(await fs.readFile(__filename));
 report.manifestSha256=hash(await fs.readFile(path.join(root,'extension/manifest.json')));
 report.extensionSourceSha256={};
 for(const name of ['manifest.json','popup.html','popup.js','study-config.js','styles.css','core/collector.js','core/analyzer.js','core/render.js'])report.extensionSourceSha256[name]=hash(await fs.readFile(path.join(root,'extension',name)));
 let browser,context,profile;
 try{
   profile=await createProfile();
   report.profilePolicy='New temporary persistent profile, created only for this run and removed after browser shutdown; no existing user profile.';
   context=await pw.chromium.launchPersistentContext(profile,{headless:true,executablePath:executable,viewport:{width:520,height:820},ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--no-first-run','--no-default-browser-check','--disable-background-networking']});
   browser=context.browser();
   report.environment.browser=browser.version();
   const cdp=await browser.newBrowserCDPSession();
   let loaded;
   try{loaded=await cdp.send('Extensions.loadUnpacked',{path:path.join(root,'extension')});}
   catch(error){process.exitCode=1;report.status='UNAVAILABLE';report.reason='This browser did not permit the CDP unpacked-extension load: '+String(error);return;}
   assert.ok(loaded.id);
   report.extensionId=loaded.id;
   const page=await context.newPage();
   const errors=[];page.on('pageerror',e=>errors.push(String(e)));
   await page.goto('chrome-extension://'+loaded.id+'/popup.html',{waitUntil:'load'});
   const actualManifest=await page.evaluate(()=>chrome.runtime.getManifest());
   assert.equal(actualManifest.manifest_version,3);
   assert.deepEqual(actualManifest.permissions,['activeTab','scripting']);
   assert.equal(actualManifest.host_permissions,undefined);
   report.actualManifest={manifest_version:actualManifest.manifest_version,name:actualManifest.name,version:actualManifest.version,permissions:actualManifest.permissions};
   await page.locator('#scan').click();
   await page.waitForFunction(()=>document.querySelector('#result').dataset.category==='unavailable');
   assert.equal(await page.locator('#result .risk').innerText(),'Unavailable');
   assert.deepEqual(errors,[]);
   const screenshot=path.join(out,'browser-mv3-unavailable.png');
   await page.screenshot({path:screenshot,fullPage:true});
   report.screenshot={file:'evidence/browser-mv3-unavailable.png',sha256:hash(await fs.readFile(screenshot)),origin:'Actual loaded extension popup after its scan button was clicked.'};
   report.observedStatus=await page.locator('#status').innerText();
   report.uncaughtPageErrors=errors;
   report.status='PASS';
 }catch(error){report.status='FAIL';report.error=String(error.stack||error);process.exitCode=1;}
 finally{
   try { if(context)await context.close(); }
   finally { if(profile)await removeProfile(profile); }
   report.finishedAt=new Date().toISOString();
   await fs.writeFile(path.join(out,'browser-mv3-smoke.json'),JSON.stringify(report,null,2)+'\n');
   console.log(JSON.stringify(report,null,2));
 }
})().catch(error=>{console.error(error);process.exitCode=1;});

