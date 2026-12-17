import {collectDocument} from '../extension/core/collector.js';
import {analyze, present} from '../extension/core/analyzer.js';
import {renderResult} from '../extension/core/render.js';
const selector = document.querySelector('#fixture');
const frame = document.querySelector('#fixture-frame');
const button = document.querySelector('#scan');
const status = document.querySelector('#status');
const manifest = await fetch('../fixtures/manifest.json').then(r => r.json());
for (const entry of manifest.cases) { const option = document.createElement('option'); option.value = entry.id; option.textContent = entry.id; selector.append(option); }
let generation = 0;
function load() { generation++; button.disabled = true; document.querySelector('#view-e').replaceChildren(); document.querySelector('#view-l').replaceChildren(); document.querySelector('#trace').textContent = ''; status.textContent = 'Loading inert fixture…'; frame.src = `../fixtures/${manifest.cases.find(x => x.id === selector.value).file}`; }
frame.addEventListener('load', () => { button.disabled = false; status.textContent = 'Ready to inspect the actual iframe DOM.'; });
selector.addEventListener('change', load);
button.addEventListener('click', () => {
  const token = generation;
  try {
    const entry = manifest.cases.find(x => x.id === selector.value);
    const fixtureDocument = frame.contentDocument;
    if (!fixtureDocument || !/^https?:/i.test(fixtureDocument.URL)) throw new Error('Fixture document unavailable');
    const snapshot = collectDocument(fixtureDocument, entry.options || {});
    const result = analyze(snapshot);
    if (token !== generation) return;
    renderResult(document.querySelector('#view-e'), present(result, 'E'));
    renderResult(document.querySelector('#view-l'), present(result, 'L'));
    document.querySelector('#trace').textContent = JSON.stringify({snapshot, result}, null, 2);
    window.lastDemoRun = {snapshot, result};
    status.textContent = `Completed one actual DOM scan. E and L share: ${result.label}.`;
  } catch {
    const result = analyze(null);
    renderResult(document.querySelector('#view-e'), present(result, 'E'));
    renderResult(document.querySelector('#view-l'), present(result, 'L'));
    document.querySelector('#trace').textContent = '';
    window.lastDemoRun = {snapshot: null, result};
    status.textContent = 'Fixture unavailable; no low-risk result is inferred.';
  }
});
load();
