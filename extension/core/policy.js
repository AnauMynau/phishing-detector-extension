import {extractFeatures} from './features.js';
import {contributions, predict} from './infer.js';

const RANK = {low: 0, indeterminate: 1, caution: 2, high: 3};
export const rank = category => RANK[category];
const CAUTION_ACTION = 'Verify the destination through a known official address before entering credentials.';
const NO_MODEL_TEXT = 'No reputation database or ML model is used.';

// ADR-03: the model may raise low or insufficient coverage to caution. It never lowers a
// category, never produces high, and never changes rule evidence or coverage.
export function combine(ruleResult, ml) {
  if (ruleResult.category === 'unavailable') return ruleResult;
  if (!ml) return {...ruleResult, mlStatus: 'unavailable'};
  const limitations = ruleResult.limitations.replace(NO_MODEL_TEXT,
    'No reputation database is used. The model result is an estimate, not proof.');
  const result = {...ruleResult, limitations, mlStatus: ml.placeholder ? 'placeholder' : 'used'};
  if (ml.probability < ml.threshold) return result;
  result.evidence = [...ruleResult.evidence, ...ml.items];
  if (RANK[ruleResult.category] < RANK.caution) {
    Object.assign(result, {category: 'caution', label: 'Caution', action: CAUTION_ACTION});
  }
  return result;
}

// Top three features that pushed the score up. Full wording and glossary: BL-17.
export function explainModel(featureNames, values, scores) {
  return scores.map((score, i) => ({score, i})).filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 3)
    .map(({i}, n) => ({
      id: `model-${n + 1}`, featureId: featureNames[i], observationId: 'page', severity: 'caution',
      statement: `The model score was raised by: ${featureNames[i].replaceAll('_', ' ')} = ${values[i]}.`,
      caveat: 'A statistical signal from the model. It does not prove that the page is harmful.'
    }));
}

export function applyModel(snapshot, ruleResult, model) {
  if (ruleResult.category === 'unavailable' || !model) return combine(ruleResult, null);
  try {
    const {featureNames, values} = extractFeatures(snapshot);
    return combine(ruleResult, {
      probability: predict(model, values), threshold: model.threshold, placeholder: model.placeholder === true,
      items: explainModel(featureNames, values, contributions(model, values))
    });
  } catch {
    return combine(ruleResult, null);
  }
}
