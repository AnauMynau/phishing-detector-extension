/* Actual browser DOM checks for the bounded same-origin frame scope.
   Every page/resource is fulfilled from authored strings or local fixture files.
   No live website, native toolbar grant, model accuracy or participant study is tested. */
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {loadPlaywright, resolveBrowser} = require('./scripts/browser-runtime.cjs');
const root = __dirname;
const evidenceDir = path.join(root, 'evidence');
const {playwright, playwrightPackage} = loadPlaywright();
const executable = resolveBrowser(playwright.chromium);
const report = {
  generatedAt: new Date().toISOString(),
  scope: 'Real browser DOM collection in authored local HTTP/HTTPS documents, with genuine origin/sandbox boundaries. No live network or successful native toolbar action is claimed.',
  environment: {node:process.version, playwright:playwrightPackage.version, executable},
  network: {fulfilledLocally:0, blockedUnknown:[], continuedToNetwork:0}, tests:[]
};
const origin = 'https://fixture.test';
const location = {scheme:'https', hostname:'fixture.test', port:''};
const documents = new Map();
const key = value => {const url=new URL(value);return url.origin+url.pathname;};
const html = (body, head='') => `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-src http: https:">${head}<title>Inert coverage test</title></head><body>${body}</body></html>`;
const add = (name, body, head='') => {const url=/^https?:/.test(name)?name:origin+name;documents.set(key(url),html(body,head));return url;};
const frame = (src, attributes='') => `<iframe ${attributes} title="Authored inert child" src="${src}"></iframe>`;
const passwordForm = (action='/session', extras='') => `<form action="${action}"><input type="password" value="PASSWORD_SECRET" ${extras}><button type="button">Inert</button></form>`;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
async function test(name, fn) {
  const start=performance.now();
  try {const detail=await fn();report.tests.push({name,status:'PASS',durationMs:Math.round(performance.now()-start),...detail});}
  catch(error){report.tests.push({name,status:'FAIL',durationMs:Math.round(performance.now()-start),error:String(error.stack||error)});}
}

(async()=>{
  const {collectDocument}=await import(pathToFileURL(path.join(root,'extension/core/collector.js')).href);
  const {analyze,present}=await import(pathToFileURL(path.join(root,'extension/core/analyzer.js')).href);
  const source=collectDocument.toString();
  report.collectorSha256=sha256(await fs.readFile(path.join(root,'extension/core/collector.js')));
  const browser=await playwright.chromium.launch({headless:true,executablePath:executable,
    args:['--no-first-run','--no-default-browser-check','--disable-background-networking']});
  report.environment.browser=browser.version();
  const context=await browser.newContext({viewport:{width:1100,height:800},serviceWorkers:'block'});
  await context.addInitScript(()=>{
    window.__privateReads=[];
    for(const prototype of [HTMLInputElement.prototype,HTMLTextAreaElement.prototype,HTMLSelectElement.prototype]){
      Object.defineProperty(prototype,'value',{configurable:true,get(){window.__privateReads.push('field.value');throw new Error('Private value read');}});
    }
    Object.defineProperty(document,'cookie',{configurable:true,get(){window.__privateReads.push('document.cookie');throw new Error('Private cookie read');}});
  });
  await context.route('**/*',async route=>{
    const url=route.request().url();
    const body=documents.get(key(url));
    if(body!==undefined){report.network.fulfilledLocally++;return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body});}
    report.network.blockedUnknown.push(key(url));return route.abort('blockedbyclient');
  });
  const collect=(page,options={})=>page.evaluate(({source,options})=>(0,eval)('('+source+')')(document,options),{source,options});
  const privateReads=async page=>{
    for(const current of page.frames())assert.deepEqual(await current.evaluate(()=>window.__privateReads||[]),[]);
  };
  const checked=(snapshot,result)=>{
    assert.doesNotMatch(JSON.stringify({snapshot,result}),/SECRET|private-path|private-fragment/);
    const E=present(result,'E'),L=present(result,'L');
    const {condition:ec,explanation:ee,...e}=E,{condition:lc,explanation:le,...l}=L;
    assert.deepEqual(e,l);assert.deepEqual(ee,result.evidence);assert.deepEqual(le,[]);
    for(const name of ['checkedDocuments','checkedFrames','skippedFrames','visitedElements','sampledLinks','sampledForms']){
      assert.ok(Number.isInteger(snapshot.coverage[name]) && snapshot.coverage[name]>=0,'Valid coverage count '+name);
    }
    assert.equal(snapshot.coverage.checkedDocuments,snapshot.coverage.checkedFrames+1);
    assert.ok(snapshot.coverage.visitedElements<=5000);
    assert.ok(snapshot.forms.length<=100);assert.ok(snapshot.links.length<=1000);
  };
  const run=async(url,options,assertions,prepare)=>{
    const page=await context.newPage();
    try{
      await page.goto(url,{waitUntil:'load'});
      if(prepare)await prepare(page);
      const snapshot=await collect(page,options||{}),result=analyze(snapshot);
      checked(snapshot,result);await privateReads(page);await assertions(snapshot,result,page);
      return {category:result.category,coverage:snapshot.coverage,ruleIds:result.evidence.map(x=>x.ruleId),EandLShareResult:true,privateGetterReads:0};
    }finally{await page.close();}
  };
  try{
    await test('Loaded same-origin child contributes links and a complete two-document scope',async()=>{
      const child=add('/benign-child.html','<a href="/catalogue">Catalogue</a>');
      const top=add('/benign-root.html',frame(child));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'low');assert.equal(result.coverage.status,'complete');
        assert.equal(snapshot.links.length,1);assert.equal(snapshot.coverage.checkedFrames,1);assert.equal(snapshot.coverage.skippedFrames,0);
        assert.deepEqual(snapshot.links[0].source,location);
      });
    });
    await test('Nested frames resolve each document base URL and preserve sanitised source provenance',async()=>{
      add('/nested/leaf.html',passwordForm('submit?token=ACTION_SECRET')+'<a href="https://destination.test/private-path?token=LINK_SECRET">https://shown.test/</a>','<base href="http://fixture.test/target/">');
      add('/nested/child.html',frame('leaf.html'));
      const top=add('/nested-root.html',frame('child.html'),'<base href="/nested/">');
      return run(top+'?token=PAGE_SECRET#private-fragment',{},(snapshot,result)=>{
        assert.equal(result.category,'high');assert.equal(result.coverage.status,'complete');
        assert.deepEqual(result.evidence.map(item=>item.ruleId),['A3-R01','A3-R03']);
        assert.equal(snapshot.coverage.checkedFrames,2);assert.deepEqual(snapshot.forms[0].destination,{scheme:'http',hostname:'fixture.test',port:''});
        assert.deepEqual(snapshot.forms[0].source,location);assert.deepEqual(snapshot.links[0].source,location);
      });
    });
    await test('Nested password values and child page/query text never enter the snapshot',async()=>{
      add('/secret-child.html','<p>PAGE_TEXT_SECRET</p>'+passwordForm('/private-path?token=ACTION_SECRET'));
      const top=add('/secret-root.html',frame('/secret-child.html?token=FRAME_QUERY_SECRET#private-fragment'));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'low');assert.equal(snapshot.forms.length,1);assert.equal(snapshot.passwordPresent,true);
        assert.equal(snapshot.coverage.checkedFrames,1);
      });
    });
    await test('Missing and empty form actions use the child document URL despite a different base URL',async()=>{
      add('/default-action-child.html','<form><input type="password" value="PASSWORD_SECRET"></form><form action=""><input type="password" value="PASSWORD_SECRET"></form>',
        '<base href="http://destination.test/private-path?token=BASE_SECRET">');
      const top=add('/default-action-root.html',frame('/default-action-child.html?token=DOCUMENT_SECRET'));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'low');assert.equal(result.coverage.status,'complete');assert.equal(snapshot.forms.length,2);
        for(const form of snapshot.forms){assert.deepEqual(form.destination,location);assert.deepEqual(form.source,location);}
      });
    });
    await test('A real different-host child stays inaccessible and its risky form is not claimed as inspected',async()=>{
      add('https://different.test/risky.html',passwordForm('http://different.test/session'));
      const top=add('/cross-origin-root.html',frame('https://different.test/risky.html'));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.forms.length,0);assert.equal(snapshot.passwordPresent,false);
        assert.equal(snapshot.coverage.checkedFrames,0);assert.equal(snapshot.coverage.skippedFrames,1);
        assert.ok(snapshot.coverage.reasons.includes('frame_origin_not_accessible'));
      });
    });
    await test('Different port and different scheme are different origins even when hostname matches',async()=>{
      add('https://fixture.test:8443/port-child.html',passwordForm());
      add('/scheme-child.html',passwordForm());
      const cases=[add('/port-root.html',frame('https://fixture.test:8443/port-child.html')),
        add('http://fixture.test/scheme-root.html',frame('https://fixture.test/scheme-child.html'))];
      for(const top of cases)await run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.forms.length,0);assert.equal(snapshot.coverage.checkedFrames,0);
        assert.equal(snapshot.coverage.skippedFrames,1);assert.ok(snapshot.coverage.reasons.includes('frame_origin_not_accessible'));
      });
      return {checkedOriginDimensions:['hostname','scheme','port']};
    });
    await test('Sandboxed frame without allow-same-origin remains inaccessible',async()=>{
      add('/sandbox-child.html',passwordForm('http://fixture.test/session'));
      const top=add('/sandbox-root.html',frame('/sandbox-child.html','sandbox'));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.forms.length,0);assert.equal(snapshot.coverage.checkedFrames,0);
        assert.equal(snapshot.coverage.skippedFrames,1);assert.ok(snapshot.coverage.reasons.includes('frame_origin_not_accessible'));
      });
    });
    await test('About blank and srcdoc are explicit unsupported frames, not complete empty scans',async()=>{
      const top=add('/unsupported-root.html','<iframe title="Blank" src="about:blank"></iframe><iframe title="Srcdoc" srcdoc="&lt;p&gt;Inert&lt;/p&gt;"></iframe>');
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,0);assert.equal(snapshot.coverage.skippedFrames,2);
        assert.ok(snapshot.coverage.reasons.includes('frame_document_unsupported'));
      });
    });
    await test('A still-loading accessible child is skipped with a readiness reason',async()=>{
      add('/loading-child.html','<p>Loaded before the controlled document restart</p>');
      const top=add('/loading-root.html',frame('/loading-child.html'));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,0);assert.equal(snapshot.coverage.skippedFrames,1);
        assert.ok(snapshot.coverage.reasons.includes('frame_document_not_ready'));
      },page=>page.evaluate(()=>{
        const child=document.querySelector('iframe').contentDocument;
        child.open();child.write('<!doctype html><html><body><p>Parser remains open until test cleanup.</p>');
      }));
    });
    await test('Frame count budget is shared across siblings and records skipped frames',async()=>{
      add('/limit-child.html','<a href="/same">Same host</a>');
      const top=add('/count-root.html',Array.from({length:4},()=>frame('/limit-child.html')).join(''));
      return run(top,{maxFrames:2},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,2);assert.equal(snapshot.coverage.skippedFrames,2);
        assert.equal(snapshot.links.length,2);assert.ok(snapshot.coverage.reasons.includes('frame_limit'));
      });
    });
    await test('Default frame-count limit is ten and cannot be expanded by caller options',async()=>{
      const top=add('/default-count-root.html',Array.from({length:12},()=>frame('/limit-child.html')).join(''));
      return run(top,{maxFrames:999},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,10);assert.equal(snapshot.coverage.skippedFrames,2);
        assert.ok(snapshot.coverage.reasons.includes('frame_limit'));
      });
    });
    await test('Inaccessible frames also consume the frame budget before a later accessible frame',async()=>{
      const top=add('/attempt-budget-root.html',frame('https://different.test/risky.html')+frame('https://different.test/risky.html')+frame('/limit-child.html'));
      return run(top,{maxFrames:2},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,0);assert.equal(snapshot.coverage.skippedFrames,3);
        assert.equal(snapshot.links.length,0);assert.ok(snapshot.coverage.reasons.includes('frame_origin_not_accessible'));
        assert.ok(snapshot.coverage.reasons.includes('frame_limit'));
      });
    });
    await test('Frame depth budget stops nested content and leaves a partial result',async()=>{
      add('/depth-3.html','<a href="/deep">Deep link</a>');
      add('/depth-2.html',frame('/depth-3.html'));
      add('/depth-1.html',frame('/depth-2.html'));
      const top=add('/depth-root.html',frame('/depth-1.html'));
      return run(top,{maxFrameDepth:1},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,1);assert.equal(snapshot.coverage.skippedFrames,1);
        assert.equal(snapshot.links.length,0);assert.ok(snapshot.coverage.reasons.includes('frame_depth_limit'));
      });
    });
    await test('Default nesting depth is at most three even with an excessive option',async()=>{
      add('/depth-4.html','<a href="/too-deep">Too deep</a>');
      add('/depth-3.html',frame('/depth-4.html'));
      return run(origin+'/depth-root.html',{maxFrameDepth:999},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,3);assert.equal(snapshot.coverage.skippedFrames,1);
        assert.equal(snapshot.links.length,0);assert.ok(snapshot.coverage.reasons.includes('frame_depth_limit'));
      });
    });
    await test('Element budget is global across documents, not reset per child',async()=>{
      add('/large-child.html',Array.from({length:50},()=>'<div>Inert element</div>').join(''));
      const top=add('/elements-root.html',frame('/large-child.html'));
      return run(top,{maxElements:16},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.visitedElements,16);
        assert.equal(snapshot.coverage.checkedFrames,1);assert.ok(snapshot.coverage.reasons.includes('element_limit'));
      });
    });
    await test('Frames queued before a parent hits its element budget are reported as skipped',async()=>{
      const top=add('/queued-root.html',frame('/limit-child.html')+frame('/limit-child.html')+'<div>One</div><div>Two</div><div>Three</div>');
      return run(top,{maxElements:10},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.coverage.checkedFrames,0);assert.equal(snapshot.coverage.skippedFrames,2);
        assert.equal(snapshot.links.length,0);assert.ok(snapshot.coverage.reasons.includes('element_limit'));
      });
    });
    await test('Link and form budgets are shared between the parent and child',async()=>{
      const content='<a href="/one">One</a><a href="/two">Two</a><form action="/one"></form><form action="/two"></form>';
      add('/caps-child.html',content);
      const top=add('/caps-root.html',content+frame('/caps-child.html'));
      return run(top,{maxLinks:3,maxForms:3},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.equal(snapshot.links.length,3);assert.equal(snapshot.forms.length,3);
        assert.equal(snapshot.coverage.checkedFrames,1);assert.equal(snapshot.coverage.sampledLinks,3);assert.equal(snapshot.coverage.sampledForms,3);
        assert.ok(snapshot.coverage.reasons.includes('form_limit'));assert.ok(snapshot.coverage.reasons.includes('link_limit'));
      });
    });
    await test('A hidden ancestor iframe makes child forms and URL labels hidden',async()=>{
      add('/hidden-child.html',passwordForm()+'<a href="https://destination.test/">https://shown.test/</a>');
      add('/hidden-nested.html',frame('/hidden-child.html'));
      const top=add('/hidden-root.html','<section hidden>'+frame('/hidden-nested.html')+'</section>');
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'low');assert.equal(result.coverage.status,'complete');assert.equal(snapshot.coverage.checkedFrames,2);
        assert.equal(snapshot.forms[0].hidden,true);assert.equal(snapshot.links[0].hidden,true);
        assert.deepEqual(result.evidence.map(x=>x.ruleId),['A3-O01']);
      });
    });
    await test('High risk found in an accessible child remains visible beside skipped cross-origin coverage',async()=>{
      add('/risky-child.html',passwordForm('http://fixture.test/session'));
      const top=add('/high-partial-root.html',frame('/risky-child.html')+frame('https://different.test/risky.html'));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'high');assert.equal(result.coverage.status,'partial');assert.deepEqual(result.evidence.map(x=>x.ruleId),['A3-R01']);
        assert.equal(snapshot.coverage.checkedFrames,1);assert.equal(snapshot.coverage.skippedFrames,1);
      });
    });
    await test('A password in an HTTP same-origin child triggers the existing page transport rule',async()=>{
      add('http://fixture.test/http-child.html',passwordForm('https://fixture.test/session'));
      const top=add('http://fixture.test/http-root.html',frame('/http-child.html'));
      return run(top,{},(snapshot,result)=>{
        assert.equal(result.category,'high');assert.deepEqual(result.evidence.map(x=>x.ruleId),['A3-R04']);
        assert.equal(snapshot.passwordPresent,true);assert.deepEqual(snapshot.forms[0].source,{scheme:'http',hostname:'fixture.test',port:''});
      });
    });
    await test('A cooperative timeout is shared across parent and child traversal',async()=>{
      add('/timed-child.html','<p>Child marker</p>'+passwordForm());
      const top=add('/timed-root.html',frame('/timed-child.html'));
      return run(top,{maxMilliseconds:260},(snapshot,result)=>{
        assert.equal(result.category,'indeterminate');assert.ok(snapshot.coverage.reasons.includes('collection_timeout'));
        assert.equal(snapshot.coverage.checkedFrames,1,'The budget must expire after entering the child, not before finding it');
        assert.equal(snapshot.forms.length,0,'The unvisited password form must not be reported as checked');
        assert.ok(snapshot.coverage.visitedElements<17);
      },page=>page.evaluate(()=>{
        let ticks=0;
        Object.defineProperty(performance,'now',{configurable:true,value:()=>{ticks+=20;return ticks;}});
      }));
    });
    await test('No page request reaches the network and permissions remain narrow',async()=>{
      assert.deepEqual(report.network.blockedUnknown,[]);assert.equal(report.network.continuedToNetwork,0);
      const manifest=JSON.parse(await fs.readFile(path.join(root,'extension/manifest.json'),'utf8'));
      assert.deepEqual([...manifest.permissions].sort(),['activeTab','scripting']);
      assert.equal(manifest.host_permissions,undefined);
      return {network:report.network,permissions:manifest.permissions};
    });
  }finally{await context.close();await browser.close();}
  report.finishedAt=new Date().toISOString();
  report.summary={passed:report.tests.filter(x=>x.status==='PASS').length,failed:report.tests.filter(x=>x.status==='FAIL').length,total:report.tests.length};
  await fs.mkdir(evidenceDir,{recursive:true});
  await fs.writeFile(path.join(evidenceDir,'coverage-verification.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({summary:report.summary,browser:report.environment.browser,report:'evidence/coverage-verification.json'},null,2));
  if(report.summary.failed){process.exitCode=1;for(const item of report.tests.filter(x=>x.status==='FAIL'))console.error(item.name+'\n'+item.error);}
})().catch(async error=>{
  report.fatalError=String(error.stack||error);
  await fs.mkdir(evidenceDir,{recursive:true});
  await fs.writeFile(path.join(evidenceDir,'coverage-verification.json'),JSON.stringify(report,null,2)+'\n');
  console.error(report.fatalError);process.exitCode=1;
});
