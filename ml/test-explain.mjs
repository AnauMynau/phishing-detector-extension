import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildFacts, templateExplanation, buildPrompt, validateExplanation, explain} from '../extension/core/explain.js';

const view = {
  category: 'high', label: 'High risk indicators', action: 'Do not enter credentials here; open the service through a known official address.',
  coverage: {status: 'complete', reasons: []},
  explanation: [{severity: 'caution', statement: 'A password form declares collector.example, which differs from this page’s hostname login-bank.example.'},
    {severity: 'context', statement: 'A sampled password form or password control is hidden in this snapshot.'}],
  model: {status: 'ok', probability: 0.87, threshold: 0.4, top: [
    {feature: 'cross_host_password_destination_count', value: 1, contribution: 0.2},
    {feature: 'url_length', value: 90, contribution: 0.1}, {feature: 'link_count', value: 3, contribution: -0.05}]}
};
const engine = reply => ({chat: {completions: {create: async () => reply()}}, interrupted: 0, interruptGenerate() { this.interrupted++; }});

test('Facts contain only findings already shown, and the prompt carries no page content', () => {
  const facts = buildFacts(view);
  assert.deepEqual(facts.hostnames.sort(), ['collector.example', 'login-bank.example']);
  assert.equal(facts.model.percent, 87);
  assert.deepEqual(facts.model.raised, ['Password forms submitting to another hostname', 'Length of the address']);
  const prompt = buildPrompt(facts);
  assert.equal(prompt.length, 2);
  assert.match(prompt[1].content, /Rule findings:/);
  assert.match(prompt[1].content, /Context \(not a risk by itself\)/);
});

test('Template explanation is deterministic and ends with the recommended action', () => {
  const text = templateExplanation(buildFacts(view));
  assert.equal(text, templateExplanation(buildFacts(view)));
  assert.match(text, /^This page shows strong warning signs/);
  assert.ok(text.endsWith(view.action));
  const low = templateExplanation(buildFacts({...view, category: 'low', explanation: [], model: null, action: 'No concern.'}));
  assert.match(low, /does not prove it is safe/);
});

test('Ungrounded or contradictory model output is rejected', () => {
  const facts = buildFacts(view);
  assert.equal(validateExplanation('This page sends your password to collector.example, a different site. Do not sign in here.', facts), null);
  assert.equal(validateExplanation('This looks like a fake paypal.com page. Do not sign in.', facts), 'ungrounded_hostname');
  assert.equal(validateExplanation('Visit https://help.test for more information about this.', facts), 'contains_url');
  assert.equal(validateExplanation('The page is safe to use and nothing is wrong at all.', facts), 'contradicts_verdict');
  assert.equal(validateExplanation('ok', facts), 'too_short');
  assert.equal(validateExplanation('x'.repeat(700), facts), 'too_long');
});

test('LLM answer is used when valid; timeouts, errors and bad output fall back to the template', async () => {
  const facts = buildFacts(view);
  const good = await explain(facts, engine(() => ({choices: [{message: {content: ' The form sends your password to collector.example, not this site. Do not enter credentials here. '}}]})));
  assert.equal(good.source, 'llm'); assert.ok(!good.text.startsWith(' '));
  const slow = engine(() => new Promise(resolve => setTimeout(() => resolve({choices: [{message: {content: 'late answer that is long enough'}}]}), 200)));
  const timedOut = await explain(facts, slow, {timeoutMs: 20});
  assert.equal(timedOut.source, 'template'); assert.equal(timedOut.reason, 'timeout'); assert.equal(slow.interrupted, 1);
  const broken = await explain(facts, engine(() => { throw new Error('gpu lost'); }));
  assert.deepEqual([broken.source, broken.reason], ['template', 'llm_error']);
  const bad = await explain(facts, engine(() => ({choices: [{message: {content: 'Go to evil.com right now to verify.'}}]})));
  assert.deepEqual([bad.source, bad.reason], ['template', 'ungrounded_hostname']);
  const none = await explain(facts, null);
  assert.deepEqual([none.source, none.reason], ['template', 'llm_unavailable']);
  assert.equal(none.text, templateExplanation(facts));
});
