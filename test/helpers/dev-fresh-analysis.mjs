// Prints what a new process computes for a project: its analysis, and the
// transform of each module that has targets. Nothing can be reused from an
// earlier build, so this is the reference for a process that does reuse facts.
// A second argument names another build's `dist`, to compare two versions.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** One realm's analysis and transforms from a project cache, as plain data. */
export function analyzeAndTransform(cache, { root, options, environment }) {
  const analysis = cache.analyze(environment);
  const modules = [...new Set(analysis.targets.map(target => target.locator.module))];
  const transforms = modules.map(module => {
    const id = path.join(root, module);
    return cache.transformAuthored({ root, id, code: readFileSync(id, 'utf8'), environment, generation: '0000000001', options });
  });
  return JSON.stringify({ analysis, transforms });
}

if (process.argv[1] === import.meta.filename) {
  const { root, options, environment, dist } = JSON.parse(process.argv[2]);
  const { createDevProjectCache } = await import(pathToFileURL(path.join(dist, 'dev-transform.js')).href);
  process.stdout.write(analyzeAndTransform(createDevProjectCache(root, options), { root, options, environment }));
}
