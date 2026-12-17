// Export only authored, passing browser fixtures. No label is inferred from detector output.
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {extractFeatures} from '../extension/core/features.js';

export async function prepareFixtureFeatures({input, output, manifestPath}) {
  if (resolve(input) === resolve(output)) throw new Error('Input and output must be different files.');
  if (resolve(manifestPath) === resolve(output)) throw new Error('Output must not overwrite the fixture manifest.');
  const report = JSON.parse(await readFile(input, 'utf8'));
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (report.kind !== 'actual_isolated_headless_browser_verification' ||
      manifest.kind !== 'authored_inert_functional_fixtures_not_a_real_phishing_dataset' ||
      !Array.isArray(report.tests) || !Array.isArray(manifest.cases) || !manifest.cases.length || !Number.isFinite(Date.parse(report.generatedAt))) {
    throw new Error('Expected the project browser report and authored-fixture manifest. Run test:browser first.');
  }
  const rows = manifest.cases.map(entry => {
    const tests = report.tests.filter(test => test.name === `DOM ${entry.id}`);
    if (tests.length !== 1 || tests[0].status !== 'PASS' || !tests[0].snapshot) {
      throw new Error(`Missing passing browser snapshot for ${entry.id}. Run test:browser first.`);
    }
    const extracted = extractFeatures(tests[0].snapshot);
    return {
      kind: 'authored_fixture_feature_smoke', sampleId: entry.id,
      featureSchemaVersion: extracted.schemaVersion, featureNames: extracted.featureNames, features: extracted.values,
      label: null, siteGroup: null,
      provenance: {type: 'authored_fixture', fixtureId: entry.id, collectedAt: report.generatedAt,
        collectorSha256: /^[a-f0-9]{64}$/.test(report.sourceSha256?.['extension/core/collector.js'] || '')
          ? report.sourceSha256['extension/core/collector.js'] : null}
    };
  });
  await mkdir(dirname(resolve(output)), {recursive: true});
  await writeFile(output, rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8');
  return rows.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const args = process.argv.slice(2);
  try {
    if (args.length && (args.length !== 4 || args[0] !== '--input' || args[2] !== '--output')) {
      throw new Error('Usage: node scripts/prepare-ml-fixtures.mjs [--input report.json --output features.jsonl]');
    }
    const count = await prepareFixtureFeatures({
      input: args[1] || resolve(root, 'evidence/browser-verification.json'),
      output: args[3] || resolve(root, 'evidence/ml-fixture-features.jsonl'),
      manifestPath: resolve(root, 'fixtures/manifest.json')
    });
    console.log(`Exported ${count} authored fixture feature rows. Labels are null. This is schema verification, not training or accuracy evaluation.`);
  } catch (error) {
    console.error(`ML preparation: ${error.message}`);
    process.exitCode = 1;
  }
}
