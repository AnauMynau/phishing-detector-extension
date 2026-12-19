import {readdir, readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join, relative, extname} from 'node:path';
const root = fileURLToPath(new URL('.', import.meta.url));
const files = [];
const includedRoots = ['extension', 'fixtures', 'demo', 'scripts', '.vscode/tasks.json',
  '.gitignore', '.npmrc', '.nvmrc', 'README.md', 'package.json', 'package-lock.json',
  'run-tests.mjs', 'serve-demo.mjs', 'run-browser-verification.cjs',
  'run-extension-smoke.cjs', 'run-popup-verification.cjs', 'run-coverage-verification.cjs',
  'start-interactive.cjs', 'build-manifest.mjs',
  'ml/README.md', 'ml/.gitignore', 'ml/feature-schema.json', 'ml/prepare_dataset.py',
  'ml/test-features.mjs', 'ml/test_prepare_dataset.py', 'ml/train_rf.py', 'ml/report_table.py', 'ml/requirements.txt',
  'ml/test-rf-parity.mjs', 'ml/test-hybrid.mjs', 'ml/test-explain.mjs', 'ml/crawler'];
const sourceExtensions = new Set(['.js', '.cjs', '.mjs', '.json', '.html', '.css', '.md', '.py', '.txt']);
async function add(file) {
  const body = await readFile(file);
  files.push({path: relative(root, file).replaceAll('\\', '/'), bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex')});
}
async function visit(directory) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (entry.name.startsWith('.') || ['node_modules', 'evidence', 'tmp', 'temp'].includes(entry.name) ||
        /^(credentials|secrets)/i.test(entry.name) || /\.local\./i.test(entry.name)) continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) await visit(file);
    else if (entry.isFile() && sourceExtensions.has(extname(file))) await add(file);
  }
}
for (const name of includedRoots) {
  if (['extension', 'fixtures', 'demo', 'scripts', 'ml/crawler'].includes(name)) await visit(join(root, name));
  else await add(join(root, name));
}
files.sort((a,b) => a.path.localeCompare(b.path));
const sourceId = createHash('sha256').update(files.map(x => x.path + '\t' + x.sha256 + '\n').join('')).digest('hex');
const manifest = {schemaVersion: 1, artifact: 'Explainable phishing prototype 0.3.0: Random Forest, path contributions and on-device LLM explanations',
  identityKind: 'local SHA-256 source inventory, not a Git commit', sourceId, includedRoots,
  excluded: ['evidence/**', 'artifact-manifest.json', 'node_modules/**', '.git/**', 'ml/data/**', 'ml/models/**', 'browser profiles, secrets and temporary files'], files};
await writeFile(new URL('./artifact-manifest.json', import.meta.url), JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({sourceId, files: files.length},null,2));
