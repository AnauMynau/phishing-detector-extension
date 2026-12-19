/* Self-contained because chrome.scripting serializes this function. No input values are read. */
export function collectDocument(doc = null, options = {}) {
  doc = doc || document;
  const started = performance.now();
  const limits = {
    elements: Math.max(1, Math.min(5000, Number(options.maxElements) || 5000)),
    links: Math.max(1, Math.min(1000, Number(options.maxLinks) || 1000)),
    forms: Math.max(1, Math.min(100, Number(options.maxForms) || 100)),
    milliseconds: Math.max(1, Math.min(2000, Number(options.maxMilliseconds) || 2000)),
    frames: Math.max(1, Math.min(10, Number(options.maxFrames) || 10)),
    frameDepth: Math.max(1, Math.min(3, Number(options.maxFrameDepth) || 3))
  };
  const reasons = new Set();
  const safeURL = (value, base) => {
    try {
      const url = new URL(value, base);
      return {scheme: url.protocol.slice(0, -1), hostname: url.hostname.toLowerCase(), port: url.port};
    } catch { return null; }
  };
  const page = safeURL(doc.URL);
  const result = {schemaVersion: 1, page, forms: [], links: [], passwordPresent: false,
    coverage: {status: 'complete', reasons: [], visitedElements: 0, sampledLinks: 0, sampledForms: 0,
      checkedDocuments: 0, checkedFrames: 0, skippedFrames: 0}};
  const count = (text, pattern) => (String(text).match(pattern) || []).length;
  if (!page || !['http', 'https'].includes(page.scheme) || !doc.documentElement) {
    result.coverage = {...result.coverage, status: 'unavailable', reasons: ['unsupported_or_unavailable_document']};
    return result;
  }
  const isHidden = (node, context) => {
    if (context.hidden || node.closest('[hidden]')) return true;
    try {
      let current = node;
      while (current) {
        const style = context.doc.defaultView.getComputedStyle(current);
        if (style.display === 'none' || style.visibility === 'hidden') return true;
        current = current.parentElement;
      }
    } catch { reasons.add('visibility_unknown'); }
    return false;
  };
  const topURL = new URL(doc.URL);
  const topOrigin = topURL.origin;
  // Numeric summaries of the address only: the path, query and fragment themselves are never stored.
  const cap = (value, max) => Math.min(max, value);
  result.urlStats = {
    urlLength: cap(topURL.href.length, 2048),
    pathLength: cap(topURL.pathname.length, 2048),
    pathDepth: cap(topURL.pathname.split('/').filter(Boolean).length, 64),
    queryLength: cap(Math.max(0, topURL.search.length - 1), 2048),
    queryParamCount: cap([...topURL.searchParams.keys()].length, 100),
    specialCharCount: cap(count(topURL.pathname + topURL.search, /[@~%=&_!$*+,;]/g), 2048),
    digitCount: cap(count(topURL.pathname + topURL.search, /[0-9]/g), 2048),
    hasAtSymbol: Number(topURL.href.includes('@')),
    hasDoubleSlashInPath: Number(topURL.pathname.includes('//'))
  };
  result.pageStats = {resources: 0, crossHostResources: 0, nullLinks: 0, inputs: 0};
  const documents = [{doc, depth: 0, hidden: false}];
  const seenDocuments = new Set([doc]);
  const formNodes = new Map();
  const passwordNodes = [];
  let encounteredFrames = 0;
  const withinBudget = () => {
    if (result.coverage.visitedElements >= limits.elements) { reasons.add('element_limit'); return false; }
    if (performance.now() - started >= limits.milliseconds) { reasons.add('collection_timeout'); return false; }
    return true;
  };
  const queueFrame = (frame, context) => {
    const skip = reason => { reasons.add(reason); result.coverage.skippedFrames++; };
    encounteredFrames++;
    if (encounteredFrames > limits.frames) { skip('frame_limit'); return; }
    if (context.depth >= limits.frameDepth) { skip('frame_depth_limit'); return; }
    try {
      // The browser enforces access. Also compare exact origins, even if a page
      // relaxed document.domain. Never inject into or fetch an inaccessible frame.
      const child = frame.contentDocument;
      if (!child) { skip('frame_origin_not_accessible'); return; }
      const childURL = new URL(child.URL);
      if (!['http:', 'https:'].includes(childURL.protocol)) { skip('frame_document_unsupported'); return; }
      if (childURL.origin !== topOrigin) { skip('frame_origin_not_accessible'); return; }
      if (child.readyState !== 'complete' || !child.documentElement) { skip('frame_document_not_ready'); return; }
      if (seenDocuments.has(child)) { skip('frame_document_unsupported'); return; }
      seenDocuments.add(child);
      documents.push({doc: child, depth: context.depth + 1, hidden: isHidden(frame, context)});
    } catch { skip('frame_origin_not_accessible'); }
  };
  for (let index = 0; index < documents.length; index++) {
    if (!withinBudget()) {
      result.coverage.skippedFrames += documents.slice(index).filter(context => context.depth > 0).length;
      break;
    }
    const context = documents[index];
    const currentDoc = context.doc;
    const source = safeURL(currentDoc.URL);
    result.coverage.checkedDocuments++;
    if (context.depth > 0) result.coverage.checkedFrames++;
    const walker = currentDoc.createTreeWalker(currentDoc.documentElement, 1);
    let node = currentDoc.documentElement;
    while (node) {
      if (!withinBudget()) break;
      result.coverage.visitedElements++;
      const tag = node.tagName;
      if (tag === 'IFRAME' || tag === 'FRAME') queueFrame(node, context);
      if (node.shadowRoot) reasons.add('shadow_dom_not_scanned');
      if (tag === 'FORM') {
        if (result.forms.length >= limits.forms) reasons.add('form_limit');
        else {
          const destination = safeURL(node.getAttribute('action') || currentDoc.URL, currentDoc.baseURI);
          const record = {id: `form-${result.forms.length + 1}`, passwordPresent: false, source,
            hidden: isHidden(node, context), destination,
            destinationState: destination && ['http', 'https'].includes(destination.scheme) ? 'declared' : 'unsupported'};
          if (record.destinationState !== 'declared') reasons.add('unsupported_form_destination');
          if (node.hasAttribute('onsubmit')) reasons.add('scripted_form_submission');
          formNodes.set(node, record);
          result.forms.push(record);
        }
      }
      if (tag === 'INPUT' && String(node.getAttribute('type')).toLowerCase() === 'password') {
        result.passwordPresent = true;
        passwordNodes.push({input: node, context});
      }
      if ((tag === 'BUTTON' || tag === 'INPUT') && node.hasAttribute('formaction')) reasons.add('submitter_destination_override');
      if (tag === 'INPUT') result.pageStats.inputs++;
      const resource = tag === 'IMG' || tag === 'SCRIPT' || tag === 'IFRAME' || tag === 'AUDIO' || tag === 'VIDEO' || tag === 'SOURCE' || tag === 'EMBED'
        ? node.getAttribute('src') : tag === 'LINK' ? node.getAttribute('href') : null;
      if (resource) {
        const target = safeURL(resource, currentDoc.baseURI);
        if (target && ['http', 'https'].includes(target.scheme)) {
          result.pageStats.resources++;
          if (target.hostname !== page.hostname) result.pageStats.crossHostResources++;
        }
      }
      if (tag === 'A' && node.hasAttribute('href')) {
        const rawHref = node.getAttribute('href').trim();
        if (rawHref === '' || rawHref === '#' || /^javascript:/i.test(rawHref)) result.pageStats.nullLinks++;
        if (result.links.length >= limits.links) reasons.add('link_limit');
        else {
          const destination = safeURL(node.getAttribute('href'), currentDoc.baseURI);
          const text = (node.textContent || '').trim().slice(0, 2048);
          let displayed = null;
          if (/^https?:\/\/[^\s]+$/i.test(text)) displayed = safeURL(text);
          else if (/^(?:[a-z0-9-]+\.)+[a-z]{2,63}(?::\d+)?(?:\/[^\s]*)?$/i.test(text)) displayed = safeURL(`https://${text}`);
          result.links.push({id: `link-${result.links.length + 1}`, destination, source,
            displayedHostname: displayed && ['http', 'https'].includes(displayed.scheme) ? displayed.hostname : null,
            hidden: isHidden(node, context)});
        }
      }
      node = walker.nextNode();
    }
  }
  for (const {input, context} of passwordNodes) {
    const form = formNodes.get(input.form);
    if (form) { form.passwordPresent = true; form.hidden = form.hidden || isHidden(input, context); }
    else reasons.add('password_control_without_scanned_form');
  }
  result.coverage.sampledLinks = result.links.length;
  result.coverage.sampledForms = result.forms.length;
  result.coverage.reasons = [...reasons].sort();
  result.coverage.status = reasons.size ? 'partial' : 'complete';
  // Deliberately omit paths, query strings, fragments, page text, cookies and input values.
  return result;
}
