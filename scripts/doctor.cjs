const {spawnSync} = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const {loadPlaywright, resolveBrowser} = require('./browser-runtime.cjs');
const root = path.resolve(__dirname, '..');
function version(command, args) {
  const result = spawnSync(command, args, {encoding: 'utf8', windowsHide: true, timeout: 10000});
  return result.status === 0 ? (result.stdout || result.stderr).trim() : 'not available';
}
console.log('Project: ' + root);
console.log('Node: ' + process.version + ' (' + process.execPath + ')');
if (Number(process.versions.node.split('.')[0]) < 20) process.exitCode = 1;
const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
console.log('npm: ' + version(process.execPath, [npmCli, '--version']));
console.log('Python (not required at stage 1): ' + version('python', ['--version']));
console.log('Git: ' + version('git', ['--version']));
console.log('Git root: ' + version('git', ['-C', root, 'rev-parse', '--show-toplevel']));
if (!fs.existsSync(path.join(root, '.git'))) console.log('NOTICE: this folder has no own .git; Git may be finding a parent repository.');
try {
  const {playwright, playwrightPackage} = loadPlaywright();
  console.log('Playwright: ' + playwrightPackage.version);
  console.log('Browser: ' + resolveBrowser(playwright.chromium));
  console.log('Ready. Run npm.cmd test, npm.cmd run test:browser, npm.cmd run test:extension.');
} catch (error) {
  console.error(error.message);
  console.log('The demo and npm.cmd test still need only Node.js.');
  process.exitCode = 1;
}