// Plain-language explanations. The LLM only rephrases structured findings that the rules and
// the model already produced; it never sees page text, the full URL or input values.
// Any failure, timeout or ungrounded output falls back to the deterministic template.
// (Approach follows LLM-generated phishing explanations such as PhishXplain; it is not new here.)
import {FEATURE_LABELS} from './render.js';

export const LLM_TIMEOUT_MS = 10000;
export const MAX_EXPLANATION_CHARS = 600;

export function buildFacts(view) {
  const host = /\b(?:[a-z0-9-]+\.)+[a-z]{2,63}\b/gi;
  const hostnames = new Set();
  for (const item of view.explanation || []) for (const match of item.statement.match(host) || []) hostnames.add(match.toLowerCase());
  return {
    category: view.category, label: view.label, action: view.action,
    partial: view.coverage?.status === 'partial',
    findings: (view.explanation || []).filter(item => item.severity !== 'context').map(item => item.statement),
    context: (view.explanation || []).filter(item => item.severity === 'context').map(item => item.statement),
    model: view.model?.status === 'ok' ? {
      percent: Math.round(view.model.probability * 100),
      raised: view.model.top.filter(item => item.contribution > 0).slice(0, 3).map(item => FEATURE_LABELS[item.feature] || item.feature),
      lowered: view.model.top.filter(item => item.contribution < 0).slice(0, 2).map(item => FEATURE_LABELS[item.feature] || item.feature)
    } : null,
    hostnames: [...hostnames]
  };
}

const lower = text => text.charAt(0).toLowerCase() + text.slice(1);
const list = items => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

export function templateExplanation(facts) {
  const parts = [];
  if (facts.category === 'high') parts.push('This page shows strong warning signs of phishing.');
  else if (facts.category === 'caution') parts.push('This page shows some warning signs that deserve a closer look.');
  else if (facts.category === 'indeterminate') parts.push('The scan could not inspect enough of this page to judge it.');
  else parts.push('The scan found no warning signs on this page, but that does not prove it is safe.');
  if (facts.findings.length) parts.push(`Most importantly, ${lower(facts.findings[0])}`);
  if (facts.model?.raised.length && facts.category !== 'low') {
    parts.push(`The on-device model rated it ${facts.model.percent}% likely to be phishing, mainly because of: ${list(facts.model.raised.map(lower))}.`);
  }
  if (facts.partial && facts.category !== 'indeterminate') parts.push('Part of the page could not be checked.');
  parts.push(facts.action);
  return parts.join(' ');
}

export function buildPrompt(facts) {
  const lines = [`Verdict: ${facts.label}`, `Recommended action: ${facts.action}`];
  if (facts.findings.length) lines.push('Rule findings:', ...facts.findings.map(f => `- ${f}`));
  if (facts.context.length) lines.push('Context (not a risk by itself):', ...facts.context.map(f => `- ${f}`));
  if (facts.model) {
    lines.push(`On-device model: ${facts.model.percent}% phishing likelihood.`);
    if (facts.model.raised.length) lines.push(`Features that raised the estimate: ${facts.model.raised.join('; ')}.`);
    if (facts.model.lowered.length) lines.push(`Features that lowered the estimate: ${facts.model.lowered.join('; ')}.`);
  }
  if (facts.partial) lines.push('Coverage: part of the page could not be inspected.');
  return [
    {role: 'system', content: 'You explain the result of a phishing check to a non-expert web user. Use ONLY the facts given. '
      + 'Write 2 or 3 short sentences, at most 60 words, plain English, no lists, no headings. '
      + 'Do not add websites, brands, numbers or facts that are not given. Never say the page is certainly safe or certainly phishing. '
      + 'End with the recommended action.'},
    {role: 'user', content: lines.join('\n')}
  ];
}

// Reject output that is empty, too long, mentions hostnames that are not in the findings,
// or contradicts the verdict. A rejected answer is replaced by the template.
export function validateExplanation(text, facts) {
  if (typeof text !== 'string') return 'not_text';
  const clean = text.trim();
  if (clean.length < 20) return 'too_short';
  if (clean.length > MAX_EXPLANATION_CHARS) return 'too_long';
  if (/https?:\/\//i.test(clean)) return 'contains_url';
  const allowed = new Set(facts.hostnames);
  for (const match of clean.match(/\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|ru|kz|co|info|xyz|app|dev|me|biz|online|site|top|uk|de|test|example)\b/gi) || []) {
    if (!allowed.has(match.toLowerCase())) return 'ungrounded_hostname';
  }
  if (facts.category === 'high' && /\b(is|looks|appears) (completely |totally )?(safe|legitimate)\b/i.test(clean)) return 'contradicts_verdict';
  if (facts.category === 'low' && /\b(is|definitely) (a )?phishing\b/i.test(clean)) return 'contradicts_verdict';
  return null;
}

export async function explain(facts, engine, {timeoutMs = LLM_TIMEOUT_MS, now = () => performance.now()} = {}) {
  const template = templateExplanation(facts);
  if (!engine) return {source: 'template', text: template, reason: 'llm_unavailable'};
  const started = now();
  let timer;
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
    const reply = await Promise.race([
      engine.chat.completions.create({messages: buildPrompt(facts), temperature: 0, max_tokens: 140}), timeout]);
    const text = reply?.choices?.[0]?.message?.content;
    const problem = validateExplanation(text, facts);
    if (problem) return {source: 'template', text: template, reason: problem, ms: Math.round(now() - started)};
    return {source: 'llm', text: text.trim(), ms: Math.round(now() - started)};
  } catch (error) {
    if (error.message === 'timeout') { try { engine.interruptGenerate?.(); } catch { /* already stopped */ } }
    return {source: 'template', text: template, reason: error.message === 'timeout' ? 'timeout' : 'llm_error', ms: Math.round(now() - started)};
  } finally {
    clearTimeout(timer);
  }
}
