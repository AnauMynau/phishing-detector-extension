export const CORE_VERSION = '0.2.0';
export const LIMITATIONS = 'This snapshot checks declared URLs and selected DOM metadata in the page and accessible same-origin HTTP(S) frames. It cannot prove intent or observe JavaScript-intercepted submissions, shadow roots, future changes or unscanned frames. No reputation database or ML model is used.';
const validHost = value => typeof value === 'string' && value.length > 0 && value.length <= 253 && !/[\s/@?#]/.test(value);
const safeLocation = value => value && ['http', 'https'].includes(value.scheme) && validHost(value.hostname)
  ? {scheme: value.scheme, hostname: value.hostname.toLowerCase(), port: /^\d{0,5}$/.test(value.port || '') ? value.port || '' : ''} : null;
const allowedReasons = new Set(['unsupported_or_unavailable_document', 'frame_contents_not_scanned', 'shadow_dom_not_scanned',
  'element_limit', 'collection_timeout', 'form_limit', 'link_limit', 'unsupported_form_destination',
  'scripted_form_submission', 'submitter_destination_override', 'password_control_without_scanned_form', 'visibility_unknown',
  'frame_origin_not_accessible', 'frame_document_not_ready', 'frame_document_unsupported', 'frame_limit', 'frame_depth_limit']);
export function analyze(snapshot) {
  const page = safeLocation(snapshot?.page);
  const sameOriginSource = source => {
    if (source === undefined) return true; // Original top-document snapshots remain supported.
    const location = safeLocation(source);
    return location && page && location.scheme === page.scheme && location.hostname === page.hostname && location.port === page.port;
  };
  const invalid = !snapshot || snapshot.schemaVersion !== 1 || !page || !Array.isArray(snapshot.forms) || !Array.isArray(snapshot.links)
    || snapshot.forms.length > 100 || snapshot.links.length > 1000
    || snapshot.forms.some(x => !x || typeof x !== 'object' || Array.isArray(x) || !sameOriginSource(x.source))
    || snapshot.links.some(x => !x || typeof x !== 'object' || Array.isArray(x) || !sameOriginSource(x.source))
    || !Array.isArray(snapshot.coverage?.reasons)
    || !['complete', 'partial', 'unavailable'].includes(snapshot.coverage?.status);
  if (invalid || snapshot.coverage.status === 'unavailable') return {version: CORE_VERSION, category: 'unavailable',
    label: 'Unavailable', coverage: {status: 'unavailable', reasons: ['unsupported_or_unavailable_document']},
    evidence: [], limitations: LIMITATIONS, action: 'Open a supported HTTP or HTTPS page and request a new scan.'};
  const coverage = {status: snapshot.coverage.status, reasons: [...new Set((snapshot.coverage.reasons || []).filter(x => allowedReasons.has(x)))]};
  for (const key of ['checkedDocuments', 'checkedFrames', 'skippedFrames', 'visitedElements', 'sampledLinks', 'sampledForms']) {
    const value = snapshot.coverage[key];
    if (Number.isSafeInteger(value) && value >= 0 && value <= 5000) coverage[key] = value;
  }
  if (coverage.reasons.length) coverage.status = 'partial';
  const evidence = [];
  const add = (ruleId, observationId, severity, statement, caveat) => evidence.push({
    id: `evidence-${evidence.length + 1}`, ruleId, observationId, severity, statement, caveat
  });
  for (const [index, form] of snapshot.forms.entries()) {
    if (form.passwordPresent !== true) continue;
    const destination = safeLocation(form.destination);
    const id = `form-${index + 1}`;
    if (!destination) { coverage.status = 'partial'; if (!coverage.reasons.includes('unsupported_form_destination')) coverage.reasons.push('unsupported_form_destination'); continue; }
    if (destination.scheme === 'http') add('A3-R01', id, 'high',
      `A password form is set to submit to ${destination.hostname} over unencrypted HTTP.`,
      'This is its declared destination; scripts may change actual submission behaviour. Password values were not read.');
    if (destination.hostname !== page.hostname) add('A3-R02', id, 'caution',
      `A password form declares ${destination.hostname}, which differs from this page’s hostname ${page.hostname}.`,
      'A separate sign-in provider or subdomain may be legitimate. This is exact hostname comparison, not registrable-domain analysis.');
    if (form.hidden === true) add('A3-O01', id, 'context',
      'A sampled password form or password control is hidden in this snapshot.',
      'Hidden controls can be legitimate; visibility alone does not establish malicious intent.');
  }
  for (const [index, link] of snapshot.links.entries()) {
    const destination = safeLocation(link.destination);
    if (destination && validHost(link.displayedHostname) && link.displayedHostname.toLowerCase() !== destination.hostname && link.hidden !== true)
      add('A3-R03', `link-${index + 1}`, 'caution',
        `A visible link displays ${link.displayedHostname.toLowerCase()} but its declared destination hostname is ${destination.hostname}.`,
        'Tracking and redirects can be legitimate. Only the declared destination is checked; no link was followed.');
  }
  if (page.scheme === 'http' && snapshot.passwordPresent === true) add('A3-R04', 'page', 'high',
    'This HTTP page contains a password control.',
    'The page itself is not protected by HTTPS; the form destination may differ. No password value was read.');
  const category = evidence.some(x => x.severity === 'high') ? 'high'
    : evidence.some(x => x.severity === 'caution') ? 'caution'
    : coverage.status === 'partial' ? 'indeterminate' : 'low';
  const label = {high: 'High risk indicators', caution: 'Caution', low: 'Low observed risk', indeterminate: 'Insufficient coverage'}[category];
  return {version: CORE_VERSION, category, label, coverage, evidence, limitations: LIMITATIONS,
    action: category === 'high' ? 'Do not enter credentials here; open the service through a known official address.'
      : category === 'caution' ? 'Verify the destination through a known official address before entering credentials.'
      : category === 'indeterminate' ? 'Treat this as an incomplete scan and verify the page independently.'
      : 'No implemented rule found a concern in the inspected snapshot. This is not a safety guarantee.'};
}
export function present(result, condition = 'E') {
  if (!['E', 'L'].includes(condition)) throw new Error('Display condition must be E or L.');
  return {condition, category: result.category, label: result.label, coverage: result.coverage,
    action: result.action, limitations: result.limitations,
    ...(result.mlStatus ? {mlStatus: result.mlStatus} : {}),
    explanation: condition === 'E' ? result.evidence : []};
}
