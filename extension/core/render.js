const coverageReasons = {
  unsupported_or_unavailable_document: 'This page is unavailable or cannot be inspected by the extension.',
  frame_contents_not_scanned: 'Embedded frames were not inspected.',
  frame_origin_not_accessible: 'Some embedded frames are from another origin or are blocked by browser access rules.',
  frame_document_not_ready: 'An embedded frame was still loading or its document was unavailable. Wait, then scan again.',
  frame_document_unsupported: 'An embedded frame uses a document type outside the supported HTTP/HTTPS scope.',
  frame_limit: 'The scan reached its limit for embedded frames. Some frame contents were not inspected.',
  frame_depth_limit: 'Some embedded frames are nested beyond the supported scan depth.',
  shadow_dom_not_scanned: 'Some encapsulated page components were not inspected.',
  element_limit: 'The page is larger than the element limit for one scan.',
  collection_timeout: 'The scan reached its time limit before inspecting the whole supported snapshot.',
  form_limit: 'Some forms were outside the scan limit.',
  link_limit: 'Some links were outside the scan limit.',
  unsupported_form_destination: 'A form destination could not be assessed.',
  scripted_form_submission: 'A form uses a script that may change where it submits.',
  submitter_destination_override: 'A form control may override its form’s destination.',
  password_control_without_scanned_form: 'A password field could not be matched to an inspected form.',
  visibility_unknown: 'The visibility of some page elements could not be determined.'
};

export function describeCoverage(coverage) {
  if (coverage.status === 'complete') {
    return 'The supported snapshot was checked. This does not cover every page behaviour.';
  }
  const reasons = [...new Set(coverage.reasons || [])].map(reason =>
    coverageReasons[reason] || 'Some page information could not be inspected.');
  return reasons.join(' ') || (coverage.status === 'unavailable'
    ? 'This page is unavailable or cannot be inspected by the extension.'
    : 'Some page information could not be inspected.');
}

export function renderResult(container, view) {
  container.replaceChildren();
  container.dataset.category = view.category;
  const add = (tag, text, className) => {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    container.append(el);
    return el;
  };
  add('h2', view.label, 'risk');
  const coverageLabel = {
    complete: 'Coverage: supported snapshot checked',
    partial: 'Coverage: partially checked',
    unavailable: 'Coverage: unavailable'
  };
  add('p', coverageLabel[view.coverage.status] || 'Coverage: unavailable', 'coverage');
  add('p', describeCoverage(view.coverage), 'coverage-reasons');
  const mlText = {
    used: 'Model: local estimate included',
    placeholder: 'Model: placeholder trained on synthetic data, no detection meaning',
    unavailable: 'Model: unavailable, rules only'
  }[view.mlStatus];
  if (mlText) add('p', mlText, 'coverage-reasons ml-status');
  const scopeFields = [
    ['checkedDocuments', 'Documents inspected'],
    ['checkedFrames', 'Frames inspected'],
    ['skippedFrames', 'Frames skipped'],
    ['visitedElements', 'Elements visited'],
    ['sampledForms', 'Forms inspected'],
    ['sampledLinks', 'Links inspected']
  ].filter(([key]) => Number.isSafeInteger(view.coverage[key]) && view.coverage[key] >= 0);
  // Scope counts are neutral collection metadata, shared by both research conditions.
  // Missing counters are omitted rather than presented as an invented zero.
  if (view.coverage.status !== 'unavailable' && scopeFields.length) {
    const scope = add('div', '', 'scan-scope');
    const heading = document.createElement('h3');
    heading.className = 'result-heading';
    heading.textContent = 'Scan scope';
    const counts = document.createElement('dl');
    counts.className = 'scope-grid';
    for (const [key, label] of scopeFields) {
      const pair = document.createElement('div');
      pair.dataset.scope = key;
      const term = document.createElement('dt'); term.textContent = label;
      const value = document.createElement('dd'); value.textContent = String(view.coverage[key]);
      pair.append(term, value);
      counts.append(pair);
    }
    const note = document.createElement('p');
    note.className = 'scope-note';
    note.textContent = 'Counts describe this snapshot; they are not a safety score.';
    scope.append(heading, counts, note);
  }
  if (view.explanation.length) {
    add('h3', 'Observed reasons', 'result-heading');
    const list = add('ul', '', 'evidence');
    for (const item of view.explanation) {
      const li = document.createElement('li');
      const reason = document.createElement('p'); reason.textContent = item.statement;
      const caveat = document.createElement('p'); caveat.textContent = item.caveat; caveat.className = 'caveat';
      const trace = document.createElement('details'); trace.className = 'trace';
      const summary = document.createElement('summary'); summary.textContent = 'Evidence reference';
      const ids = document.createElement('small'); ids.textContent = `${item.ruleId || item.featureId} · ${item.observationId} · ${item.id}`;
      trace.append(summary, ids);
      li.append(reason, caveat, trace);
      list.append(li);
    }
  }
  add('h3', 'What to do', 'result-heading');
  add('p', view.action, 'action');
  add('p', view.limitations, 'limitations');
}
