// Checks that two builds of ReplayLock analyze and transform a real project
// identically through a sequence of edits. The new build keeps one process, as
// a development session does, so it reuses what it can; the old build starts a
// new process for every result. The project is edited in place and restored.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { analyzeAndTransform } from '../test/helpers/dev-fresh-analysis.mjs';

const args = process.argv.slice(2), option = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
for (const name of ['--app-root', '--old', '--new', '--output']) assert.ok(option(name), `${name} is required`);
const root = await realpath(option('--app-root')), [oldDist, newDist] = ['--old', '--new'].map(name => path.resolve(option(name)));
const { createDevProjectCache } = await import(pathToFileURL(path.join(newDist, 'dev-transform.js')).href);
const { loadDevConfiguration } = await import(pathToFileURL(path.join(newDist, 'dev-options.js')).href);
const fresh = fileURLToPath(new URL('../test/helpers/dev-fresh-analysis.mjs', import.meta.url));
const environments = ['node', 'browser'], sha256 = value => createHash('sha256').update(value).digest('hex');

const originals = new Map(), added = 'app/utils/replaylock-comparison.ts';
const text = async file => { if (!originals.has(file)) originals.set(file, await readFile(path.join(root, file), 'utf8')); return originals.get(file); };
/** Replace text in a file's original contents, so that steps do not build on each other. */
const edit = async (file, from, to) => {
  const original = await text(file);
  assert.ok(original.includes(from), `${file} no longer contains ${from}`);
  await writeFile(path.join(root, file), original.replace(from, () => to));
};
const restore = async file => writeFile(path.join(root, file), await text(file));
const page = 'app/routes/users/index.tsx', helper = 'app/utils/misc.tsx', invariant = 'node_modules/@epic-web/invariant/package.json', configuration = 'replaylock.config.mjs';
const signature = 'export function getErrorMessage(error: unknown) {';
/** A step's name, its edit, and whether that edit changes the configuration. */
const steps = [
  ['start', async () => {}],
  ['change visible text', () => edit(page, 'Epic Notes Users', 'Epic Notes Users Benchmark')],
  ['undo', () => restore(page)],
  ['change a function body', () => edit(helper, signature, `${signature}\n\tif (error === 0) return 'zero'`)],
  ['make a function unsafe', () => edit(helper, signature, `${signature}\n\tconsole.log(error)`)],
  ['add an import of a missing file', () => edit(helper, signature, `import { compared } from './replaylock-comparison.ts'\n${signature}\n\tcompared(1)`)],
  ['add that file', () => writeFile(path.join(root, added), 'export function compared(n: number) { return n + Math.random() }\n', { flag: 'wx' })],
  ['give it an effect at load', () => writeFile(path.join(root, added), 'console.log("load")\nexport function compared(n: number) { return n }\n')],
  ['delete it', () => rm(path.join(root, added))],
  ['remove the import', () => restore(helper)],
  ['change a package entry', async () => {
    const manifest = JSON.parse(await text(invariant));
    await writeFile(path.join(root, invariant), JSON.stringify({ ...manifest, exports: './missing.js' }));
  }],
  ['restore the package', () => restore(invariant)],
  ['change the configuration', async () => { await text(configuration); await writeFile(path.join(root, configuration), 'export default {effects:{external:["react-router#useNavigation"],randomness:false}};\n'); }, { reconfigures: true }],
  ['restore the configuration', () => restore(configuration), { reconfigures: true }],
];
assert.equal(await readFile(path.join(root, added)).then(() => true, () => false), false, `${added} already exists`);

const report = { schemaVersion: 1, generatedAt: new Date().toISOString(), node: process.versions.node, builds: {}, steps: [] };
for (const [name, dist] of [['old', oldDist], ['new', newDist]]) report.builds[name] = Object.fromEntries(await Promise.all(['dev-analysis.js', 'dev-transform.js', 'dev-project-cache.js'].map(async file => [file, sha256(await readFile(path.join(dist, file)))])));
let options;
try {
  for (const [name, apply, { reconfigures = false } = {}] of steps) {
    await apply();
    if (!options || reconfigures) ({ options } = await loadDevConfiguration(root));
    const reference = Promise.all(environments.map(environment => promisify(execFile)(process.execPath, [fresh, JSON.stringify({ root, options, environment, dist: oldDist })], { maxBuffer: 256 * 1024 * 1024 })));
    const reused = environments.map(environment => analyzeAndTransform(createDevProjectCache(root, options), { root, options, environment }));
    for (const [index, { stdout }] of (await reference).entries()) {
      const { analysis, transforms } = JSON.parse(reused[index]);
      report.steps.push({ name, environment: environments[index], identical: stdout === reused[index], targets: analysis.targets.length, diagnostics: analysis.diagnostics.length, transformed: transforms.filter(item => item.recording).length, replayed: transforms.filter(item => item.replay).length, bytes: Buffer.byteLength(stdout), sha256: sha256(stdout) });
      const row = report.steps.at(-1);
      console.log(`${row.identical ? 'same' : 'DIFFERENT'}  ${name} (${row.environment}): ${row.targets} targets, ${row.diagnostics} diagnostics`);
    }
  }
} finally {
  await rm(path.join(root, added), { force: true });
  for (const [file, original] of originals) await writeFile(path.join(root, file), original);
}
await writeFile(option('--output'), `${JSON.stringify(report, null, 2)}\n`);
assert.ok(report.steps.every(step => step.identical), 'the builds differ');
console.log('BUILDS MATCH');
// Vite's configuration servers keep handles open after they close.
process.exit(0);
