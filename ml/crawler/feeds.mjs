// Download public URL lists for corpus collection. Run on the researcher's machine;
// the extension itself never contacts these services.
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';

export const SOURCES = {
  openphish: {label: 'phishing', url: 'https://openphish.com/feed.txt', parse: text => lines(text)},
  phishtank: {label: 'phishing', url: 'https://data.phishtank.com/data/online-valid.csv', parse: text => phishtankCsv(text)},
  phishing_database: {label: 'phishing',
    url: 'https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-links-ACTIVE-today.txt',
    parse: text => lines(text)},
  tranco: {label: 'legitimate', url: 'https://tranco-list.eu/top-1m.csv.zip', binary: true,
    parse: buffer => trancoCsv(unzipSingle(buffer))}
};

const lines = text => text.split(/\r?\n/).map(line => line.trim()).filter(line => /^https?:\/\//i.test(line));

export function phishtankCsv(text) {
  // phish_id,url,phish_detail_url,submission_time,verified,verification_time,online,target
  const out = [];
  for (const row of text.split(/\r?\n/).slice(1)) {
    const match = row.match(/^\d+,("(?:[^"]|"")*"|[^,]*),/);
    if (!match) continue;
    const url = match[1].startsWith('"') ? match[1].slice(1, -1).replace(/""/g, '"') : match[1];
    if (/^https?:\/\//i.test(url)) out.push(url);
  }
  return out;
}

export function trancoCsv(text) {
  // rank,domain -> homepage URL. Tranco ranks registrable domains, so https:// is tried first.
  return text.split(/\r?\n/).map(row => row.split(',')[1]?.trim()).filter(Boolean)
    .filter(domain => /^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(domain)).map(domain => `https://${domain}/`);
}

export function unzipSingle(buffer) {
  // Minimal reader for a single-entry ZIP (Tranco ships exactly one CSV).
  if (buffer.readUInt32LE(0) !== 0x04034b50) throw new Error('Not a ZIP file.');
  // Sizes in the local header can be zero when a data descriptor is used; read the central directory instead.
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('ZIP central directory not found.');
  const central = buffer.readUInt32LE(end + 16);
  const method = buffer.readUInt16LE(central + 10);
  const compressedSize = buffer.readUInt32LE(central + 20);
  const localOffset = buffer.readUInt32LE(central + 42);
  const nameLength = buffer.readUInt16LE(localOffset + 26), extraLength = buffer.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLength + extraLength;
  const data = buffer.subarray(start, start + compressedSize);
  if (method === 0) return data.toString('utf8');
  if (method === 8) return inflateRawSync(data).toString('utf8');
  throw new Error(`Unsupported ZIP compression method ${method}.`);
}

export async function fetchFeeds({outDir, names = Object.keys(SOURCES), fetchImpl = fetch}) {
  await mkdir(outDir, {recursive: true});
  const stamp = new Date().toISOString().slice(0, 10);
  const results = [];
  for (const name of names) {
    const source = SOURCES[name];
    if (!source) throw new Error(`Unknown source ${name}. Known: ${Object.keys(SOURCES).join(', ')}`);
    try {
      const response = await fetchImpl(source.url, {headers: {'user-agent': 'phishing-research-corpus/1.0'}});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = source.binary ? Buffer.from(await response.arrayBuffer()) : await response.text();
      const urls = [...new Set(source.parse(body))];
      const file = join(outDir, `${name}-${stamp}.txt`);
      await writeFile(file, urls.join('\n') + '\n', 'utf8');
      results.push({name, label: source.label, count: urls.length, file, fetchedAt: new Date().toISOString()});
    } catch (error) {
      results.push({name, label: source.label, error: error.message});
    }
  }
  await writeFile(join(outDir, `feeds-${stamp}.json`), JSON.stringify(results, null, 2) + '\n', 'utf8');
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const onlyIndex = args.indexOf('--only');
  const outDir = resolve(outIndex >= 0 ? args[outIndex + 1] : 'ml/data/feeds');
  const names = onlyIndex >= 0 ? args[onlyIndex + 1].split(',') : undefined;
  const results = await fetchFeeds({outDir, names});
  for (const item of results) {
    console.log(item.error ? `  ${item.name}: FAILED (${item.error})` : `  ${item.name}: ${item.count} ${item.label} URLs -> ${item.file}`);
  }
  if (results.every(item => item.error)) process.exitCode = 1;
}
