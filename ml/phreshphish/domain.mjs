// Approximate registrable domain for grouping related pages. Deliberately conservative:
// common two-level public suffixes are recognised, everything else uses the last two labels.
// Over-grouping (e.g. many campaigns on one hosting domain) only makes the split stricter.
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'mil', 'nic', 'ltd', 'plc', 'sch']);
// Shared hosting where each subdomain belongs to a different owner.
const SHARED_HOSTS = new Set(['github.io', 'gitlab.io', 'web.app', 'firebaseapp.com', 'pages.dev', 'workers.dev',
  'netlify.app', 'vercel.app', 'herokuapp.com', 'blogspot.com', 'wixsite.com', 'weebly.com', 'square.site',
  'glitch.me', 'repl.co', 'replit.dev', 'azurewebsites.net', 'appspot.com', 'r2.dev', 'ngrok-free.app', 'webflow.io']);

export function registrableDomain(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, '');
  if (/^\[.*\]$/.test(host) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return host;
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const lastTwo = labels.slice(-2).join('.');
  if (SHARED_HOSTS.has(lastTwo) || SHARED_HOSTS.has(labels.slice(-3).join('.'))) {
    const base = SHARED_HOSTS.has(lastTwo) ? 3 : 4;
    return labels.slice(-base).join('.');
  }
  const tld = labels.at(-1), second = labels.at(-2);
  if (tld.length === 2 && SECOND_LEVEL.has(second)) return labels.slice(-3).join('.');
  return lastTwo;
}
