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
