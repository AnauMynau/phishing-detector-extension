/* Local test tooling only; the extension has no npm runtime dependencies. */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

function loadPlaywright() {
  const modulePath = path.join(__dirname, '..', 'node_modules', 'playwright');
  try {
    return {playwright: require(modulePath), playwrightPackage: require(path.join(modulePath, 'package.json'))};
  } catch (error) {
    throw new Error('Local Playwright is unavailable. Run npm.cmd ci (Windows) or npm ci from the project folder.', {cause: error});
  }
}
const isFile = file => {
  try { return fs.statSync(file).isFile(); } catch { return false; }
};
function resolveBrowser(chromium) {
  if (process.env.BROWSER_EXECUTABLE) {
    const file = path.resolve(process.env.BROWSER_EXECUTABLE);
    if (!isFile(file)) throw new Error('BROWSER_EXECUTABLE does not point to a browser file: ' + file);
    return file;
  }
  const candidates = [];
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    for (const base of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      candidates.push(path.join(base, 'Google Chrome.app/Contents/MacOS/Google Chrome'),
        path.join(base, 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
        path.join(base, 'Chromium.app/Contents/MacOS/Chromium'));
    }
  }
  const names = process.platform === 'win32' ? ['chrome.exe', 'msedge.exe', 'chromium.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of names) candidates.push(path.join(dir.replace(/^"|"$/g, ''), name));
  }
  if (chromium) candidates.push(chromium.executablePath());
  const found = candidates.find(isFile);
  if (!found) throw new Error('No Chromium browser found. Install Chrome or set BROWSER_EXECUTABLE to an existing browser executable. Optional fallback: npx playwright install chromium.');
  return found;
}
async function createProfile() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'hybrid-edge-ai-'));
}
async function removeProfile(profile) {
  const absolute = path.resolve(profile);
  const normalise = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (normalise(path.dirname(absolute)) !== normalise(path.resolve(os.tmpdir())) ||
      !path.basename(absolute).startsWith('hybrid-edge-ai-')) {
    throw new Error('Refusing to remove a profile outside the dedicated temporary directory.');
  }
  await fsp.rm(absolute, {recursive: true, force: true, maxRetries: 8, retryDelay: 250});
}
module.exports = {loadPlaywright, resolveBrowser, createProfile, removeProfile};