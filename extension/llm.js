// Popup side of the optional explanation model. Loaded only in condition E, only when WebGPU
// exists. Downloading the weights (about 0.7–0.9 GB, once) needs an explicit click; afterwards
// the cached model is used automatically.
const MODELS = {f16: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', f32: 'Llama-3.2-1B-Instruct-q4f32_1-MLC'};
let webllm = null, enginePromise = null, modelId = null;

export async function llmSupport() {
  if (!navigator.gpu) return {supported: false, reason: 'no_webgpu'};
  let adapter = null;
  try { adapter = await navigator.gpu.requestAdapter(); } catch { /* treated as unsupported */ }
  if (!adapter) return {supported: false, reason: 'no_gpu_adapter'};
  modelId = adapter.features.has('shader-f16') ? MODELS.f16 : MODELS.f32;
  webllm ??= await import('./vendor/web-llm/index.js');
  const cached = await webllm.hasModelInCache(modelId).catch(() => false);
  return {supported: true, cached, modelId, vramMB: webllm.prebuiltAppConfig.model_list.find(m => m.model_id === modelId)?.vram_required_MB};
}

export function getEngine(onProgress = () => {}) {
  if (!webllm || !modelId) return Promise.reject(new Error('llmSupport() must succeed first'));
  enginePromise ??= webllm.CreateExtensionServiceWorkerMLCEngine(modelId, {initProgressCallback: onProgress})
    .catch(error => { enginePromise = null; throw error; });
  return enginePromise;
}
