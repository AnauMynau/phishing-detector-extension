// Combines the explainable rules with the Random Forest. The rules remain the evidence of
// record; the model adds a calibrated-by-threshold verdict and Saabas path contributions
// (not SHAP values). Both research conditions receive the same category and action;
// only condition E displays reasons, the rule trace and contributions.
import {extractFeatures} from './features.js';
import {predict, topContributions} from './rf.js';

export const RULES = Object.freeze([
  {id: 'A3-R01', severity: 'high', title: 'Password form submits over unencrypted HTTP'},
  {id: 'A3-R02', severity: 'caution', title: 'Password form submits to a different hostname'},
  {id: 'A3-R03', severity: 'caution', title: 'Visible link text shows a different hostname than its destination'},
  {id: 'A3-R04', severity: 'high', title: 'Password field on an HTTP page'},
  {id: 'A3-O01', severity: 'context', title: 'Password form or field is hidden'}
]);

const RANK = {low: 0, indeterminate: 1, caution: 2, high: 3};
const LABEL = {high: 'High risk indicators', caution: 'Caution', low: 'Low observed risk', indeterminate: 'Insufficient coverage'};
const ACTION = {
  high: 'Do not enter credentials here; open the service through a known official address.',
  caution: 'Verify the destination through a known official address before entering credentials.',
  indeterminate: 'Treat this as an incomplete scan and verify the page independently.',
  low: 'No implemented rule or the model found a concern in the inspected snapshot. This is not a safety guarantee.'
};
const RULES_ONLY_LOW = 'No implemented rule found a concern in the inspected snapshot. This is not a safety guarantee.';
export const HYBRID_LIMITATIONS = 'This snapshot checks declared URLs and selected DOM metadata in the page and accessible same-origin HTTP(S) frames. It cannot prove intent or observe JavaScript-intercepted submissions, shadow roots, future changes or unscanned frames. The on-device Random Forest estimates risk from numeric page and address features; it can be wrong, and its feature contributions describe the model, not proof about the site. No reputation database is used.';

export function ruleTrace(evidence) {
  return RULES.map(rule => {
    const hits = evidence.filter(item => item.ruleId === rule.id);
    return {ruleId: rule.id, title: rule.title, severity: rule.severity, fired: hits.length > 0,
      observations: hits.map(item => item.observationId), evidenceIds: hits.map(item => item.id)};
  });
}

export function combine(ruleResult, snapshot, model, {contributionCount = 5} = {}) {
  if (ruleResult.category === 'unavailable') return {...ruleResult, trace: [], model: {status: 'not_run'}};
  const trace = ruleTrace(ruleResult.evidence);
  let modelPart = {status: 'not_installed'};
  if (model) {
    try {
      const features = extractFeatures(snapshot);
      const prediction = predict(model, features.values);
      modelPart = {status: 'ok', probability: prediction.probability, threshold: prediction.threshold,
        phishing: prediction.phishing, bias: prediction.bias, top: topContributions(prediction, contributionCount)};
    } catch {
      modelPart = {status: 'error'};
    }
  }
  if (modelPart.status !== 'ok') {
    return {...ruleResult, trace, model: modelPart,
      action: ruleResult.category === 'low' ? RULES_ONLY_LOW : ruleResult.action};
  }
  // The model can raise the category to high; it never lowers a rule finding or hides partial coverage.
  const modelCategory = modelPart.phishing ? 'high' : 'low';
  const category = RANK[modelCategory] > RANK[ruleResult.category] ? modelCategory : ruleResult.category;
  return {...ruleResult, category, label: LABEL[category], action: ACTION[category],
    limitations: HYBRID_LIMITATIONS, trace, model: modelPart,
    decidedBy: category === ruleResult.category ? (modelCategory === category && category === 'high' ? 'rules_and_model' : 'rules') : 'model'};
}

export function presentHybrid(result, condition = 'E') {
  if (!['E', 'L'].includes(condition)) throw new Error('Display condition must be E or L.');
  const explain = condition === 'E';
  return {condition, category: result.category, label: result.label, coverage: result.coverage,
    action: result.action, limitations: result.limitations,
    explanation: explain ? result.evidence : [],
    trace: explain ? result.trace || [] : [],
    model: explain ? result.model : {status: result.model?.status === 'ok' ? 'hidden' : result.model?.status}};
}
