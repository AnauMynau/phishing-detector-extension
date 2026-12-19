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

export const FEATURE_LABELS = {
  page_is_http: 'Page uses unencrypted HTTP', hostname_length: 'Length of the hostname',
  hostname_label_count: 'Number of dot-separated parts in the hostname', hostname_digit_count: 'Digits in the hostname',
  hostname_hyphen_count: 'Hyphens in the hostname', hostname_has_punycode: 'Internationalised (punycode) hostname',
  hostname_is_ip: 'Hostname is an IP address', password_present: 'Password field present', form_count: 'Number of forms',
  password_form_count: 'Forms with a password field', http_password_destination_count: 'Password forms submitting over HTTP',
  cross_host_password_destination_count: 'Password forms submitting to another hostname',
  unsupported_password_destination_count: 'Password forms with an unassessable destination',
  hidden_password_form_count: 'Hidden password forms', link_count: 'Number of links',
  visible_url_mismatch_count: 'Links whose visible address differs from the destination',
  cross_host_link_count: 'Links to other hostnames', coverage_is_partial: 'Scan was partial',
  checked_frame_count: 'Frames inspected', skipped_frame_count: 'Frames skipped', visited_element_count: 'Elements on the page',
  page_has_nondefault_port: 'Non-standard port in the address', url_length: 'Length of the address',
  url_path_length: 'Length of the address path', url_path_depth: 'Depth of the address path',
  url_query_length: 'Length of the address query', url_query_param_count: 'Number of query parameters',
  url_special_char_count: 'Special characters in the address', url_digit_count: 'Digits in the address path and query',
  url_has_at_symbol: '“@” in the address', url_has_double_slash_path: '“//” inside the address path',
  resource_count: 'Number of loaded resources', cross_host_resource_count: 'Resources loaded from other hostnames',
  null_link_count: 'Links that go nowhere (“#” or script)', input_count: 'Number of input fields'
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
      const ids = document.createElement('small'); ids.textContent = `${item.ruleId} · ${item.observationId} · ${item.id}`;
      trace.append(summary, ids);
      li.append(reason, caveat, trace);
      list.append(li);
    }
  }
  if (view.model?.status === 'ok') {
    add('h3', 'Model estimate', 'result-heading');
    const percent = value => `${Math.round(value * 100)}%`;
    add('p', `The on-device model estimates a ${percent(view.model.probability)} phishing likelihood `
      + `(decision threshold ${percent(view.model.threshold)}).`, 'model-estimate');
    if (view.model.top?.length) {
      const list = add('ul', '', 'contributions');
      for (const item of view.model.top) {
        const li = document.createElement('li');
        li.dataset.direction = item.contribution > 0 ? 'up' : 'down';
        const points = Math.abs(item.contribution * 100).toFixed(1);
        li.textContent = `${FEATURE_LABELS[item.feature] || item.feature} (value ${item.value}): `
          + `${item.contribution > 0 ? 'raised' : 'lowered'} the estimate by ${points} points`;
        list.append(li);
      }
      add('p', 'Path contributions show how each feature moved this model’s estimate. They describe the model, not proof about the site.', 'caveat');
    }
  } else if (view.model?.status === 'not_installed' || view.model?.status === 'error') {
    add('p', view.model.status === 'error' ? 'The on-device model could not run on this snapshot; the result uses rules only.'
      : 'No on-device model is installed; the result uses rules only.', 'model-estimate');
  }
  if (view.trace?.length) {
    const details = add('details', '', 'rule-trace');
    const summary = document.createElement('summary'); summary.textContent = 'How the rules were applied';
    const list = document.createElement('ul');
    for (const rule of view.trace) {
      const li = document.createElement('li');
      li.dataset.fired = String(rule.fired);
      li.textContent = `${rule.ruleId} · ${rule.title}: ${rule.fired ? `matched (${rule.observations.join(', ')})` : 'not matched'}`;
      list.append(li);
    }
    details.append(summary, list);
  }
  add('h3', 'What to do', 'result-heading');
  add('p', view.action, 'action');
  add('p', view.limitations, 'limitations');
}

// Plain-language summary shown under the verdict (condition E only).
export function renderExplanation(container, {text, source, note, action}) {
  let box = container.querySelector('.plain-explanation');
  if (!box) {
    box = document.createElement('section');
    box.className = 'plain-explanation';
    box.setAttribute('aria-live', 'polite');
    container.querySelector('.risk')?.after(box);
  }
  box.replaceChildren();
  box.dataset.source = source;
  const body = document.createElement('p');
  body.textContent = text;
  const meta = document.createElement('p');
  meta.className = 'explanation-source';
  meta.textContent = (source === 'llm' ? 'Written by an on-device language model from the findings below.'
    : 'Standard explanation generated from the findings below.') + (note ? ` ${note}` : '');
  box.append(body, meta);
  if (action) box.append(action);
  return box;
}
