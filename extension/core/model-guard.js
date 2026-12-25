import {FEATURE_SCHEMA_VERSION} from './features.js';

export async function modelHash(model) {
  const bytes = new TextEncoder().encode(JSON.stringify(model));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const packaged = () => Promise.all([import('./model.js'), import('./model-hash.js')])
  .then(([model, hash]) => ({model: model.default, sha256: hash.MODEL_SHA256}));

// Returns a verified model or null; never throws, so the scan can continue with rules only.
export async function loadModel(source = packaged) {
  try {
    const {model, sha256} = await source();
    if (model.schemaVersion !== FEATURE_SCHEMA_VERSION) return null;
    if (!Array.isArray(model.trees) || !model.trees.length) return null;
    if (!(model.threshold > 0 && model.threshold <= 1)) return null;
    return await modelHash(model) === sha256 ? model : null;
  } catch {
    return null;
  }
}
