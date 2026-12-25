// Evaluates an exported scikit-learn Random Forest. No network, no DOM access.
export function predict(model, x) {
  if (x.length !== 21) throw new TypeError('expected 21 features');
  let sum = 0;
  for (const t of model.trees) {
    let n = 0;
    while (t.l[n] !== -1) n = x[t.f[n]] <= t.t[n] ? t.l[n] : t.r[n];
    sum += t.p[n];
  }
  return sum / model.trees.length;
}

// Path contributions: each split's change in node probability is credited to its feature.
// They sum to predict(model, x) minus the mean root probability. These are not SHAP values.
export function contributions(model, x) {
  const out = new Array(x.length).fill(0);
  for (const t of model.trees) {
    let n = 0;
    while (t.l[n] !== -1) {
      const next = x[t.f[n]] <= t.t[n] ? t.l[n] : t.r[n];
      out[t.f[n]] += (t.p[next] - t.p[n]) / model.trees.length;
      n = next;
    }
  }
  return out;
}
