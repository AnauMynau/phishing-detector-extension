// Random Forest inference for models exported by ml/train_rf.py.
// Attributions are Saabas path contributions averaged over trees (prediction = bias + sum of
// contributions). They are NOT SHAP values. The order of floating-point operations mirrors
// predict_with_contributions() in train_rf.py so the parity test can require |Δ| ≤ 1e-6.
import {FEATURE_NAMES, FEATURE_SCHEMA_VERSION} from './features.js';

export const MODEL_KIND = 'random_forest_phishing_classifier';

export function loadModel(json) {
  const fail = message => { throw new TypeError(`Invalid RF model: ${message}`); };
  if (!json || json.kind !== MODEL_KIND || json.format !== 1) fail('unexpected kind or format');
  if (json.featureSchemaVersion !== FEATURE_SCHEMA_VERSION) fail(`feature schema ${json.featureSchemaVersion} does not match ${FEATURE_SCHEMA_VERSION}`);
  if (!Array.isArray(json.featureNames) || json.featureNames.join() !== FEATURE_NAMES.join()) fail('feature order mismatch');
  if (!(typeof json.threshold === 'number' && json.threshold >= 0 && json.threshold <= 1)) fail('threshold');
  if (!Array.isArray(json.trees) || !json.trees.length) fail('no trees');
  const width = FEATURE_NAMES.length;
  const trees = json.trees.map((tree, t) => {
    const size = tree.value?.length;
    for (const key of ['feature', 'threshold', 'left', 'right', 'value']) {
      if (!Array.isArray(tree[key]) || tree[key].length !== size) fail(`tree ${t} ${key}`);
    }
    for (let i = 0; i < size; i++) {
      const leaf = tree.left[i] === -1;
      if (leaf !== (tree.right[i] === -1)) fail(`tree ${t} node ${i} children`);
      if (!leaf && !(Number.isInteger(tree.feature[i]) && tree.feature[i] >= 0 && tree.feature[i] < width)) fail(`tree ${t} node ${i} feature`);
      // Children always follow their parent in scikit-learn's depth-first layout: no cycles.
      if (!leaf && !(tree.left[i] > i && tree.left[i] < size && tree.right[i] > i && tree.right[i] < size)) fail(`tree ${t} node ${i} order`);
      if (!(tree.value[i] >= 0 && tree.value[i] <= 1)) fail(`tree ${t} node ${i} value`);
    }
    return {feature: Int32Array.from(tree.feature), threshold: Float64Array.from(tree.threshold),
      left: Int32Array.from(tree.left), right: Int32Array.from(tree.right), value: Float64Array.from(tree.value)};
  });
  return Object.freeze({threshold: json.threshold, trees, featureNames: [...FEATURE_NAMES], trainedAt: json.trainedAt || null});
}

export function predict(model, values) {
  if (!Array.isArray(values) || values.length !== model.featureNames.length || !values.every(Number.isFinite)) {
    throw new TypeError('RF input must be the full numeric feature vector.');
  }
  let total = 0, bias = 0;
  const sums = new Array(values.length).fill(0);
  for (const tree of model.trees) {
    let node = 0;
    bias += tree.value[0];
    while (tree.left[node] !== -1) {
      const feature = tree.feature[node];
      const child = values[feature] <= tree.threshold[node] ? tree.left[node] : tree.right[node];
      sums[feature] += tree.value[child] - tree.value[node];
      node = child;
    }
    total += tree.value[node];
  }
  const n = model.trees.length;
  const probability = total / n;
  return {
    probability, bias: bias / n, phishing: probability >= model.threshold, threshold: model.threshold,
    contributions: sums.map((sum, index) => ({feature: model.featureNames[index], value: values[index], contribution: sum / n}))
  };
}

// The largest contributions in either direction, for display. Zero contributions are dropped.
export function topContributions(prediction, count = 5) {
  return prediction.contributions.filter(item => item.contribution !== 0)
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, count);
}
