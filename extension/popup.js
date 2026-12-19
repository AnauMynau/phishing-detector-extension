import {collectDocument} from './core/collector.js';
import {analyze, present} from './core/analyzer.js';
import {renderResult, describeCoverage} from './core/render.js';
import {combine, presentHybrid} from './core/hybrid.js';
import {loadModel} from './core/rf.js';
import {DISPLAY_CONDITION} from './study-config.js';
const button = document.querySelector('#scan');
const status = document.querySelector('#status');
const statusDetail = document.querySelector('#status-detail');
const statusPanel = document.querySelector('#scan-status');
const domain = document.querySelector('#scan-domain');
const completedTime = document.querySelector('#scan-time');
const target = document.querySelector('#result');
const labels = {
  ready: 'Ready to scan', scanning: 'Scanning…', complete: 'Scan complete',
  partial: 'Partially checked', unavailable: 'Scan unavailable',
  changed: 'Page changed — scan again'
};
// The model ships inside the extension package; it is read locally, never downloaded.
let modelPromise = null;
function getModel() {
  modelPromise ??= fetch('model/rf-model.json').then(response => response.ok ? response.json() : null)
    .then(json => (json ? loadModel(json) : null)).catch(() => null);
  return modelPromise;
}
let generation = 0;
let scanTab = null;
let scanWindow = null;
let inFlight = false;
let attempted = false;
let disposed = false;
let phase = 'ready';

function updateControls() {
  button.disabled = inFlight;
  button.textContent = inFlight && phase === 'scanning' ? 'Scanning…'
    : attempted ? 'Scan again' : 'Scan this page';
  target.setAttribute('aria-busy', String(inFlight && phase === 'scanning'));
}

function setPhase(next, detail) {
  phase = next;
  statusPanel.dataset.state = next;
  status.textContent = labels[next];
  statusDetail.textContent = detail;
  updateControls();
}

function clearResult() {
  target.replaceChildren();
  delete target.dataset.category;
  target.hidden = true;
  domain.textContent = 'Not scanned yet';
  completedTime.textContent = 'Not completed';
  completedTime.removeAttribute('datetime');
}

function unavailable(detail) {
  clearResult();
  renderResult(target, present(analyze(null), DISPLAY_CONDITION));
  target.hidden = false;
  setPhase('unavailable', detail);
}

function pageChanged(detail = 'The previous result no longer applies. Scan the current page again.') {
  if (disposed) return;
  generation++;
  clearResult();
  setPhase('changed', detail);
}

// These listeners exist only while the popup is open. They never start a scan.
function onUpdated(tabId, change) {
  if (tabId === scanTab && (change.status === 'loading' || typeof change.url === 'string')) {
    pageChanged();
  }
}
function onActivated(info) {
  if (scanTab !== null && info.windowId === scanWindow && info.tabId !== scanTab) {
    pageChanged('The active tab changed. Open this extension on the page you want to check.');
  }
}
function onRemoved(tabId) {
  if (tabId === scanTab) pageChanged('The checked tab was closed. Open another page and start a new scan.');
}
chrome.tabs.onUpdated.addListener(onUpdated);
chrome.tabs.onActivated.addListener(onActivated);
chrome.tabs.onRemoved.addListener(onRemoved);
window.addEventListener('pagehide', () => {
  disposed = true;
  generation++;
  chrome.tabs.onUpdated.removeListener(onUpdated);
  chrome.tabs.onActivated.removeListener(onActivated);
  chrome.tabs.onRemoved.removeListener(onRemoved);
}, {once: true});

button.addEventListener('click', async () => {
  // Disabled buttons guard normal clicks; this guard also covers queued events.
  if (inFlight || disposed) return;
  inFlight = true;
  attempted = true;
  scanTab = null;
  scanWindow = null;
  const token = ++generation;
  const current = () => !disposed && token === generation;
  clearResult();
  setPhase('scanning', 'Reading a limited snapshot of this page. Input values are not collected.');
  try {
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    if (!current()) return;
    if (!tab?.id || !/^https?:/i.test(tab.url || '')) {
      unavailable('Open an HTTP or HTTPS website, then use its extension toolbar button. Browser pages and local files cannot be checked.');
      return;
    }
    scanTab = tab.id;
    scanWindow = tab.windowId;
    if (tab.status === 'loading') {
      unavailable('This page is still loading. Wait for it to finish, then scan again.');
      return;
    }
    // The full URL is used transiently to detect navigation, never displayed or saved.
    const before = tab.url;
    const values = await chrome.scripting.executeScript({
      target: {tabId: tab.id}, func: collectDocument, args: [null, {}]
    });
    if (!current()) return;
    const observed = values.find(value => value.frameId === 0);
    const snapshot = observed?.result;
    const result = analyze(snapshot);
    if (result.category === 'unavailable' || !observed?.documentId) {
      unavailable('A reliable page snapshot could not be obtained. No completed check or low-risk result is inferred.');
      return;
    }

    // A reload can keep the same URL: also compare Chrome's document identity.
    const verified = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => true});
    if (!current()) return;
    const documentStillMatches = verified.find(value => value.frameId === 0)?.documentId === observed.documentId;
    const [after, activeTabs] = await Promise.all([
      chrome.tabs.get(tab.id), chrome.tabs.query({active: true, currentWindow: true})
    ]);
    if (!current()) return;
    if (!documentStillMatches || after.url !== before || after.status === 'loading' || activeTabs[0]?.id !== tab.id) {
      pageChanged();
      return;
    }
    const expected = new URL(before);
    if (snapshot.page.hostname !== expected.hostname.toLowerCase() ||
        snapshot.page.scheme !== expected.protocol.slice(0, -1) || snapshot.page.port !== expected.port) {
      pageChanged();
      return;
    }

    const model = await getModel();
    if (!current()) return;
    const hybrid = combine(result, snapshot, model);
    const completedAt = new Date();
    renderResult(target, presentHybrid(hybrid, DISPLAY_CONDITION));
    target.hidden = false;
    domain.textContent = snapshot.page.hostname;
    completedTime.dateTime = completedAt.toISOString();
    completedTime.textContent = new Intl.DateTimeFormat(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short'
    }).format(completedAt);
    setPhase(hybrid.coverage.status === 'partial' ? 'partial' : 'complete', describeCoverage(result.coverage));
  } catch {
    if (current()) unavailable('Chrome could not provide access to this page. Reopen the extension from the page toolbar and try again; some protected pages cannot be inspected.');
  } finally {
    inFlight = false;
    if (!disposed) updateControls();
  }
});
