// Preparation only: these numeric observations do not produce a risk verdict.
export const FEATURE_SCHEMA_VERSION = '2.0.0';
const definitions = [
  ['page_is_http', 0, 1], ['hostname_length', 1, 253], ['hostname_label_count', 1, 254],
  ['hostname_digit_count', 0, 253], ['hostname_hyphen_count', 0, 253],
  ['hostname_has_punycode', 0, 1], ['hostname_is_ip', 0, 1], ['password_present', 0, 1],
  ['form_count', 0, 100], ['password_form_count', 0, 100],
  ['http_password_destination_count', 0, 100], ['cross_host_password_destination_count', 0, 100],
  ['unsupported_password_destination_count', 0, 100], ['hidden_password_form_count', 0, 100],
  ['link_count', 0, 1000], ['visible_url_mismatch_count', 0, 1000],
  ['cross_host_link_count', 0, 1000], ['coverage_is_partial', 0, 1],
  ['checked_frame_count', -1, 10], ['skipped_frame_count', -1, 5000], ['visited_element_count', -1, 5000],
  // Schema 2: numeric address summaries and page composition. -1 marks snapshots without them.
  ['page_has_nondefault_port', 0, 1],
  ['url_length', -1, 2048], ['url_path_length', -1, 2048], ['url_path_depth', -1, 64],
  ['url_query_length', -1, 2048], ['url_query_param_count', -1, 100], ['url_special_char_count', -1, 2048],
  ['url_digit_count', -1, 2048], ['url_has_at_symbol', -1, 1], ['url_has_double_slash_path', -1, 1],
  ['resource_count', -1, 5000], ['cross_host_resource_count', -1, 5000], ['null_link_count', -1, 5000],
  ['input_count', -1, 5000]
];
const URL_STATS = [['urlLength', 2048], ['pathLength', 2048], ['pathDepth', 64], ['queryLength', 2048],
  ['queryParamCount', 100], ['specialCharCount', 2048], ['digitCount', 2048], ['hasAtSymbol', 1], ['hasDoubleSlashInPath', 1]];
const PAGE_STATS = [['resources', 5000], ['crossHostResources', 5000], ['nullLinks', 5000], ['inputs', 5000]];
export const FEATURE_DEFINITIONS = Object.freeze(definitions.map(([name, min, max]) =>
  Object.freeze({name, min, max, type: 'integer', ...(min === -1 ? {missingValue: -1} : {})})));
export const FEATURE_NAMES = Object.freeze(FEATURE_DEFINITIONS.map(item => item.name));

function location(value) {
  if (!value || !['http', 'https'].includes(value.scheme) || typeof value.hostname !== 'string' ||
      !value.hostname.length || value.hostname.length > 253 || /[\s/@?#]/.test(value.hostname) ||
      typeof value.port !== 'string' || !/^\d{0,5}$/.test(value.port)) return null;
  try {
    const url = new URL(`${value.scheme}://${value.hostname}${value.port ? `:${value.port}` : ''}/`);
    return url.hostname === value.hostname.toLowerCase() ? {scheme: value.scheme, hostname: url.hostname, port: url.port} : null;
  } catch { return null; }
}

function observedCount(record, name, max) {
  if (!record || !Object.hasOwn(record, name)) return -1;
  const value = record[name];
  if (!Number.isInteger(value) || value < 0 || value > max) throw new TypeError(`Invalid observed count: ${name}`);
  return value;
}
function optionalStats(record, fields, label) {
  if (record === undefined) return fields.map(() => -1);
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new TypeError(`Invalid ${label}.`);
  return fields.map(([name, max]) => observedCount(record, name, max));
}

export function extractFeatures(snapshot) {
  const page = location(snapshot?.page);
  if (!snapshot || snapshot.schemaVersion !== 1 || !page || typeof snapshot.passwordPresent !== 'boolean' ||
      !Array.isArray(snapshot.forms) || snapshot.forms.length > 100 ||
      !Array.isArray(snapshot.links) || snapshot.links.length > 1000 ||
      !['complete', 'partial'].includes(snapshot.coverage?.status) || !Array.isArray(snapshot.coverage.reasons) ||
      snapshot.coverage.reasons.some(reason => typeof reason !== 'string')) {
    throw new TypeError('Features require a completed or partial version-1 collector snapshot.');
  }
  const owner = record => {
    if (!Object.hasOwn(record, 'source')) return page;
    const source = location(record.source);
    if (!source || source.scheme !== page.scheme || source.hostname !== page.hostname || source.port !== page.port) {
      throw new TypeError('Feature schema 1 only supports records from the same origin as the page.');
    }
    return source;
  };
  let passwordForms = 0, httpDestinations = 0, crossHostForms = 0, unsupportedDestinations = 0, hiddenForms = 0;
  for (const form of snapshot.forms) {
    if (!form || Array.isArray(form) || typeof form.passwordPresent !== 'boolean' || typeof form.hidden !== 'boolean') {
      throw new TypeError('Invalid form observation.');
    }
    const source = owner(form);
    if (!form.passwordPresent) continue;
    passwordForms++;
    const destination = location(form.destination);
    if (!destination) unsupportedDestinations++;
    else {
      if (destination.scheme === 'http') httpDestinations++;
      if (destination.hostname !== source.hostname) crossHostForms++;
    }
    if (form.hidden) hiddenForms++;
  }
  let mismatches = 0, crossHostLinks = 0;
  for (const link of snapshot.links) {
    if (!link || Array.isArray(link) || typeof link.hidden !== 'boolean' ||
        (link.displayedHostname !== null && typeof link.displayedHostname !== 'string')) {
      throw new TypeError('Invalid link observation.');
    }
    const source = owner(link);
    const destination = location(link.destination);
    if (destination && destination.hostname !== source.hostname) crossHostLinks++;
    const displayed = link.displayedHostname === null ? null : location({scheme: 'https', hostname: link.displayedHostname, port: ''});
    if (link.displayedHostname !== null && !displayed) throw new TypeError('Invalid displayed hostname.');
    if (destination && displayed && !link.hidden && displayed.hostname !== destination.hostname) mismatches++;
  }
  const hostname = page.hostname;
  const values = [
    Number(page.scheme === 'http'), hostname.length, hostname.split('.').length,
    (hostname.match(/[0-9]/g) || []).length, (hostname.match(/-/g) || []).length,
    Number(hostname.split('.').some(label => label.startsWith('xn--'))),
    Number(hostname.startsWith('[') || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname)),
    Number(snapshot.passwordPresent), snapshot.forms.length, passwordForms, httpDestinations,
    crossHostForms, unsupportedDestinations, hiddenForms, snapshot.links.length, mismatches,
    crossHostLinks, Number(snapshot.coverage.status === 'partial' || snapshot.coverage.reasons.length > 0),
    observedCount(snapshot.coverage, 'checkedFrames', 10), observedCount(snapshot.coverage, 'skippedFrames', 5000),
    observedCount(snapshot.coverage, 'visitedElements', 5000),
    Number(page.port !== ''),
    ...optionalStats(snapshot.urlStats, URL_STATS, 'URL statistics'),
    ...optionalStats(snapshot.pageStats, PAGE_STATS, 'page statistics')
  ];
  return {schemaVersion: FEATURE_SCHEMA_VERSION, featureNames: [...FEATURE_NAMES], values};
}
