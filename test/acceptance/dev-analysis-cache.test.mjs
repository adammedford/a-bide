import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import path from 'node:path';
import { readFile, rename, rm, stat, utimes, symlink } from 'node:fs/promises';
import { analyzeDevProject, createDevProjectCache, transformDevSource } from '../../dist/dev-transform.js';
import { resolveDevOptions } from '../../dist/dev-options.js';
import { createDevAnalysisClient } from '../../dist/dev-analysis-client.js';
import { createDevInputTracker } from '../../dist/dev-project-cache.js';
import { fixture, put } from '../helpers/dev-fixture.mjs';
import { analyzeAndTransform } from '../helpers/dev-fresh-analysis.mjs';
const names=a=>a.targets.map(t=>`${t.locator.module}#${t.locator.namePath.join('.')}`);
test('authored module admission rechecks edits and does not admit nonexistent generated modules',async t=>{
  const root=await fixture(t,{'src/a.js':'export function a(){console.log("excluded");}'});
  const cache=createDevProjectCache(root,resolveDevOptions());
  assert.equal(cache.hasAuthoredTargets(path.join(root,'src/a.js'),'node'),false);
  assert.equal(cache.hasAuthoredTargets(path.join(root,'src/generated.js'),'node'),false);
  await put(root,'src/a.js','export function a(n){return n+1;}');
  assert.equal(cache.hasAuthoredTargets(path.join(root,'src/a.js'),'node'),true);
  await put(root,'src/a.js','export function a(){console.log("excluded");}');
  assert.equal(cache.hasAuthoredTargets(path.join(root,'src/a.js'),'node'),false);
});
test('shared plans stay immutable and match fresh transforms, overlays and realm/options changes',async t=>{
  const root=await fixture(t,{'src/a.js':'export function a(n) { return n + Math.random(); }'}),options=resolveDevOptions(),cache=createDevProjectCache(root,options);
  const first=cache.analyze('node');assert.equal(cache.analyze('node'),first);assert.ok(Object.isFrozen(first.targets));assert.throws(()=>first.targets.push({}));assert.notEqual(cache.analyze('browser'),first);
  const input={root,id:path.join(root,'src/a.js'),code:await readFile(path.join(root,'src/a.js'),'utf8'),environment:'node',generation:'1',options};
  assert.deepEqual(cache.transform(input),transformDevSource(input));
  const overlay={...input,code:'// offsets change\n'+input.code};assert.deepEqual(cache.transform(overlay),transformDevSource(overlay));assert.equal(cache.analyze('node'),first);
  const disabled={...input,options:resolveDevOptions({effects:{randomness:false}})};assert.deepEqual(cache.transform(disabled),transformDevSource(disabled));assert.equal(cache.transform(disabled).targets.length,0);
  cache.invalidate();assert.notEqual(cache.analyze('node'),first);
});
test('helper edits with restored mtime, additions, removals and missing probes invalidate cached qualification',async t=>{
  const root=await fixture(t,{'src/main.js':"import {helper} from './helper.js'; export function main(n){return helper(n);}"}),options=resolveDevOptions(),cache=createDevProjectCache(root,options);
  const check=()=>{const value=cache.analyze('node');assert.deepEqual(value,analyzeDevProject(root,options,'node'));return value;};
  assert.ok(!names(check()).includes('src/main.js#main'));
  await put(root,'src/helper.js','export function helper(n){return n+1;}');assert.ok(names(check()).includes('src/main.js#main'));
  const before=await stat(path.join(root,'src/helper.js'));await put(root,'src/helper.js','export function helper(n){console.log(n);return n;}');await utimes(path.join(root,'src/helper.js'),before.atime,before.mtime);assert.ok(!names(check()).includes('src/main.js#main'));
  await rename(path.join(root,'src/helper.js'),path.join(root,'src/renamed.js'));assert.ok(!names(check()).includes('src/main.js#main'));assert.ok(check().diagnostics.some(d=>d.causes?.length));
  await rm(path.join(root,'src/renamed.js'));check();
});
test('package exports, dependency contents, aliases and configuration are fingerprinted again',async t=>{
  const root=await fixture(t,{'src/a.js':"import {h} from 'tiny'; export function a(n){return h(n);}",'node_modules/tiny/package.json':'{"type":"module","exports":"./safe.js"}','node_modules/tiny/safe.js':'export function h(n){return n+1;}','node_modules/tiny/unsafe.js':'export function h(n){console.log(n);return n;}'}),options=resolveDevOptions(),cache=createDevProjectCache(root,options);
  const first=cache.analyze('node');assert.ok(names(first).includes('src/a.js#a'));
  await put(root,'node_modules/tiny/package.json','{"type":"module","exports":"./unsafe.js"}');const unsafe=cache.analyze('node');assert.ok(!names(unsafe).includes('src/a.js#a'));assert.deepEqual(unsafe,analyzeDevProject(root,options,'node'));
  await put(root,'node_modules/tiny/unsafe.js','export function h(n){return n+2;}');assert.ok(names(cache.analyze('node')).includes('src/a.js#a'));
  options.resolveAliases=[{find:'tiny',replacement:path.join(root,'missing.js')}];assert.ok(!names(cache.analyze('node')).includes('src/a.js#a'));
  await put(root,'missing.js','export function h(n){return n+3;}');assert.ok(names(cache.analyze('node')).includes('src/a.js#a'));
  const previous=cache.analyze('node');await put(root,'replaylock.config.mjs','export default {capture:{mode:"annotated"}};');assert.notEqual(cache.analyze('node'),previous);
});


test('authored transformation keeps admission and overlays in the same fresh realm snapshot', async t => {
  const root=await fixture(t,{'src/a.js':'export function a(n){return n+Math.random();}'}), options=resolveDevOptions(), cache=createDevProjectCache(root,options);
  const input={root,id:path.join(root,'src/a.js'),code:'export function a(n){return n+Math.random();}',environment:'browser',generation:'1',options};
  assert.deepEqual(cache.transformAuthored(input),transformDevSource(input));
  const overlay={...input,code:'// shifted source\n'+input.code};
  assert.deepEqual(cache.transformAuthored(overlay),transformDevSource(overlay));
  await put(root,'src/a.js','export function a(n){console.log(n);return n;}');
  assert.equal(cache.transformAuthored(input),null,'an earlier safe overlay must not bypass current authored exclusion');
  assert.equal(cache.transformAuthored({...input,id:path.join(root,'missing.js')}),null);
});


test('selected callers retain transitive dependency effects and reference-scoped module initialization checks', async t => {
  const root=await fixture(t,{
    'src/main.js':"import {helper} from 'tiny'; export function main(n){return helper(n);}",
    'node_modules/tiny/package.json':'{"type":"module","exports":"./index.js"}',
    'node_modules/tiny/index.js':'export function helper(n){return second(n);} function second(n){console.log(n);return n;} export function dormant(){return Date.now();}',
  }), options=resolveDevOptions(), cache=createDevProjectCache(root,options);
  for(const realm of ['node','browser']) {
    const unsafe=cache.analyze(realm);
    assert.ok(!names(unsafe).includes('src/main.js#main'));
    assert.ok(unsafe.diagnostics.some(d=>d.code==='LOGGING'));
  }
  await put(root,'node_modules/tiny/index.js','export function helper(n){return second(n);} function second(n){return n+1;} export function dormant(){return Date.now();}');
  for(const realm of ['node','browser']) assert.ok(names(cache.analyze(realm)).includes('src/main.js#main'));
  // An initializer that the called helper never reads cannot affect it.
  await put(root,'node_modules/tiny/index.js','const initial=Date.now(); export function helper(n){return n+1;}');
  for(const realm of ['node','browser']) assert.ok(names(cache.analyze(realm)).includes('src/main.js#main'));
  for(const dependency of ['const initial=Date.now(); export function helper(n){return n+initial;}','console.log("init"); export function helper(n){return n+1;}']) {
    await put(root,'node_modules/tiny/index.js',dependency);
    for(const realm of ['node','browser']) {
      const unsafe=cache.analyze(realm);
      assert.ok(!names(unsafe).includes('src/main.js#main'),dependency);
      assert.ok(unsafe.diagnostics.some(d=>d.code==='EFFECTFUL_INITIALIZATION'));
      assert.deepEqual(unsafe,analyzeDevProject(root,options,realm));
    }
  }
});


test('cached dependency edits match retained pre-optimization analysis, transforms and maps', async t => {
  const baseline=JSON.parse(await readFile(new URL('../fixtures/responsiveness/project-baseline.json',import.meta.url),'utf8'));
  const root=await fixture(t,baseline.files),options=resolveDevOptions(),cache=createDevProjectCache(root,options);
  const normalize=value=>JSON.parse(JSON.stringify(value,(_key,item)=>typeof item==='string'?item.split(root).join('$root').split(root.split(path.sep).join('/')).join('$root'):item));
  for(const stage of baseline.stages) {
    await put(root,'node_modules/tiny/index.js',stage.dependency);
    for(const environment of ['node','browser']) {
      const input={root,id:path.join(root,'src/main.js'),code:baseline.files['src/main.js'],environment,generation:'1',options};
      assert.deepEqual(normalize(cache.analyze(environment)),stage.realms[environment].analysis);
      assert.deepEqual(normalize(cache.transform(input)),stage.realms[environment].transform);
      assert.deepEqual(normalize(cache.transform({...input,code:'// shifted\n'+input.code})),stage.realms[environment].overlay);
    }
  }
});


test('missing probe validation detects additions, directory replacement and dangling link targets without watchers', async t => {
  const root=await fixture(t,{'src/keep.js':'export const value=1;'});
  const probe=path.join(root,'src/missing.js'),tracker=createDevInputTracker();
  assert.equal(tracker.isFile(probe),false);
  assert.equal(tracker.isCurrent(),true);
  const before=await stat(path.dirname(probe));
  await put(root,'src/missing.js','export const value=2;');
  await utimes(path.dirname(probe),before.atime,before.mtime);
  assert.equal(tracker.isCurrent(),false,'restored parent mtime must not hide a new file');
  const replaced=createDevInputTracker();replaced.isFile(path.join(root,'src/another.js'));
  await rename(path.join(root,'src'),path.join(root,'old'));
  await put(root,'src/another.js','export const value=1;');
  assert.equal(replaced.isCurrent(),false,'replacement directories invalidate missing probes');
  const nested=createDevInputTracker();nested.isFile(path.join(root,'absent/deep/file.js'));
  await put(root,'absent/deep/file.js','export const value=3;');
  assert.equal(nested.isCurrent(),false,'missing parents retain direct validation');
  if(process.platform==='win32')return;
  const target=path.join(root,'elsewhere/target.js');
  await put(root,'elsewhere/keep.js','');
  await symlink(target,path.join(root,'src/link.js'));
  const dangling=createDevInputTracker();assert.equal(dangling.isFile(path.join(root,'src/link.js')),false);
  await put(root,'elsewhere/target.js','export const value=4;');
  assert.equal(dangling.isCurrent(),false,'a target can appear without changing the link directory');
});


test('realm workers preserve fresh analysis, source maps, configuration and shutdown', async t => {
  const root=await fixture(t,{'src/a.js':'export function a(n){return n+Math.random();}'}),options=resolveDevOptions();
  const client=createDevAnalysisClient(root,options);
  t.after(()=>client.close());
  const realms=['node','browser'];
  const analyses=await Promise.all(realms.map(realm=>client.analyze(realm)));
  for(const [index,environment] of realms.entries()) {
    assert.deepEqual(analyses[index],analyzeDevProject(root,options,environment));
    const input={root,id:path.join(root,'src/a.js'),code:await readFile(path.join(root,'src/a.js'),'utf8'),environment,generation:'1',options};
    assert.deepEqual(await client.transformAuthored(input),structuredClone(transformDevSource(input)));
  }
  await put(root,'src/a.js','export function a(n){console.log(n);return n;}');
  assert.equal((await client.analyze('node')).targets.length,0,'freshness must not rely on a watcher message');
  await put(root,'src/a.js','export function a(n){return n+Math.random();}');
  client.configure(resolveDevOptions({effects:{randomness:false}}));
  for(const result of await Promise.all(realms.map(realm=>client.analyze(realm))))assert.equal(result.targets.length,0);
  client.configure(options);
  for(const result of await Promise.all(realms.map(realm=>client.analyze(realm))))assert.equal(result.targets.length,1);
  const pending=client.analyze('node');
  const settled=Promise.allSettled([pending]);
  await client.close();
  await settled;
  await assert.rejects(client.analyze('node'),/session is closed/);
});


test('authored initialization exclusion stays current across source and dependency edits', async t => {
  const unsafe='console.log("created"); export function a(n){return n+1;}';
  const safe="import {helper} from 'tiny'; export function a(n){return helper(n);}";
  const root=await fixture(t,{'src/a.js':unsafe,'node_modules/tiny/package.json':'{"type":"module","exports":"./index.js"}','node_modules/tiny/index.js':'console.log("init");export function helper(n){return n+1;}'});
  const options=resolveDevOptions(),cache=createDevProjectCache(root,options);
  for(const environment of ['node','browser']) {
    cache.analyze(environment);
    const input={root,id:path.join(root,'src/a.js'),code:safe,environment,generation:'1',options};
    assert.equal(cache.transformAuthored(input),null,'a safe overlay cannot override authored initialization');
  }
  await put(root,'src/a.js',safe);
  for(const environment of ['node','browser'])assert.equal(cache.transformAuthored({root,id:path.join(root,'src/a.js'),code:safe,environment,generation:'2',options}),null);
  await put(root,'node_modules/tiny/index.js','export function helper(n){return n+1;}');
  for(const environment of ['node','browser']) {
    const input={root,id:path.join(root,'src/a.js'),code:safe,environment,generation:'3',options};
    assert.deepEqual(cache.transformAuthored(input),transformDevSource(input),'dependency exclusions cannot become permanent negative decisions');
  }
  const changed=resolveDevOptions({capture:{exclude:['src/**']}});
  assert.equal(cache.transformAuthored({root,id:path.join(root,'src/a.js'),code:safe,environment:'node',generation:'4',options:changed}),null);
});


test('analysis workers can start from a module-eval host', async t => {
  const root=await fixture(t,{'src/a.js':'export function a(n){return n+1;}'});
  const script=`import {createDevAnalysisClient} from ${JSON.stringify(new URL('../../dist/dev-analysis-client.js',import.meta.url).href)};
    import {resolveDevOptions} from ${JSON.stringify(new URL('../../dist/dev-options.js',import.meta.url).href)};
    const client=createDevAnalysisClient(${JSON.stringify(root)},resolveDevOptions());
    try { if((await client.analyze('node')).targets.length!==1)throw Error('missing target'); }
    finally { await client.close(); }`;
  for(const flags of [['--input-type=module'],['--input-type','module']]) {
    execFileSync(process.execPath,[...flags,'--eval',script],{timeout:15000,stdio:'pipe'});
  }
});

test('a queued worker reply cannot release the host during termination', async t => {
  const root = await fixture(t, {'src/a.js':'export function a(n){return n+1;}'});
  const clientUrl = new URL('../../dist/dev-analysis-client.js', import.meta.url).href;
  const optionsUrl = new URL('../../dist/dev-options.js', import.meta.url).href;
  const script = `import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {createDevAnalysisClient} from ${JSON.stringify(clientUrl)};
import {resolveDevOptions} from ${JSON.stringify(optionsUrl)};
const originalOn = Worker.prototype.on, originalTerminate = Worker.prototype.terminate, originalUnref = Worker.prototype.unref;
let hold = false, deliver, arrived, terminating = false, releasedDuringClose = 0;
Worker.prototype.on = function(event, listener) {
  return originalOn.call(this, event, event === 'message' ? message => {
    if (hold) { deliver = () => listener(message); arrived(); }
    else listener(message);
  } : listener);
};
Worker.prototype.terminate = function() {
  const completion = originalTerminate.call(this);
  // Deliver a real analysis reply queued just before termination began.
  if (deliver) { const queued = deliver; deliver = undefined; queued(); }
  return completion;
};
Worker.prototype.unref = function() {
  if (terminating && this.threadId !== -1) releasedDuringClose++;
  return originalUnref.call(this);
};
const client = createDevAnalysisClient(${JSON.stringify(root)}, resolveDevOptions());
await Promise.all(['node','browser'].map(realm => client.analyze(realm)));
hold = true;
const queued = new Promise(resolve => { arrived = resolve; });
const pending = client.analyze('node');
await queued;
terminating = true;
const closing = client.close();
assert.equal(releasedDuringClose, 0, 'queued replies must retain termination handles');
await closing;
await pending;
process.stdout.write('all workers closed');`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '--eval', script], {timeout:15000, encoding:'utf8', stdio:'pipe'}), 'all workers closed');
});

test('facts reused between edits never change the result of a fresh process', async t => {
  const helper="export const unit=2; export function helper(n){return n*unit;}";
  const main="import {helper} from './helper.js'; import {safe} from 'tiny'; import {lookup} from './data.js';\nexport function main(n){return helper(safe(n));}\nexport function stamped(n){const at=()=>Date.now();return n+at();}\nexport async function found(n){return await lookup(n);}";
  const root=await fixture(t,{
    'src/main.js':main,'src/helper.js':helper,'src/data.js':'export async function lookup(n){console.log(n);return n;}','src/barrel.js':"export * from './helper.js';",
    'src/uses-barrel.js':"import {helper} from './barrel.js'; const table={a:1}; export function viaBarrel(n){return helper(n)+table.a;}",
    'src/loads.js':"const started=process.env.MODE; let count=0; export function counted(n){count++;return n+count;} export function mode(){return started;}",
    'node_modules/tiny/package.json':'{"name":"tiny","version":"1.0.0","type":"module","exports":"./safe.js"}',
    'node_modules/tiny/safe.js':'export function safe(n){return n+1;}','node_modules/tiny/unsafe.js':'export function safe(n){console.log(n);return n;}',
  });
  const base=resolveDevOptions(),declared=resolveDevOptions({effects:{external:['./src/data.js#lookup']}});
  const steps=[
    ['start'],
    ['change a body',()=>put(root,'src/helper.js',helper.replace('n*unit','n*unit+1'))],
    ['make a body unsafe',()=>put(root,'src/helper.js',helper.replace('return','console.log(n);return'))],
    ['undo',()=>put(root,'src/helper.js',helper)],
    ['make a constant writable',()=>put(root,'src/helper.js',`${helper.replace('const unit','let unit')} export function set(n){unit=n;}`)],
    ['undo again',()=>put(root,'src/helper.js',helper)],
    ['add an import',()=>put(root,'src/helper.js',`import {extra} from './extra.js'; ${helper.replace('n*unit','extra(n)*unit')}`)],
    ['add the file it names',()=>put(root,'src/extra.js','export function extra(n){return n+Math.random();}')],
    ['shadow it with an effect at load',()=>put(root,'src/extra.js','console.log("load"); export function extra(n){return n;}')],
    ['delete that file',()=>rm(path.join(root,'src/extra.js'))],
    ['remove the import',()=>put(root,'src/helper.js',helper)],
    ['change a package entry',()=>put(root,'node_modules/tiny/package.json','{"name":"tiny","version":"1.0.0","type":"module","exports":"./unsafe.js"}')],
    ['edit the package source',()=>put(root,'node_modules/tiny/unsafe.js','export function safe(n){return n+2;}')],
    ['change the options',()=>{},declared],
    ['edit under those options',()=>put(root,'src/main.js',main.replace('return n+at()','return at()+n'))],
    ['restore the options',()=>{},base],
    ['restore the source',()=>put(root,'src/main.js',main)],
  ];
  const run=promisify(execFile),dist=fileURLToPath(new URL('../../dist/',import.meta.url)),fresh=fileURLToPath(new URL('../helpers/dev-fresh-analysis.mjs',import.meta.url));
  let options=base;const seen=new Map();
  for(const [name,edit,next] of steps) {
    await edit?.();options=next??options;
    // The dev server starts a new project cache for each edit; only facts about parsed files outlive it.
    const reused=['node','browser'].map(environment=>analyzeAndTransform(createDevProjectCache(root,options),{root,options,environment}));
    const reference=await Promise.all(['node','browser'].map(environment=>run(process.execPath,[fresh,JSON.stringify({root,options,environment,dist})],{maxBuffer:32*1024*1024})));
    for(const [index,environment] of ['node','browser'].entries())assert.equal(reused[index],reference[index].stdout,`${name} (${environment})`);
    seen.set(name,reused.join('\n'));
  }
  const targets=name=>names(JSON.parse(seen.get(name).split('\n')[0]).analysis);
  assert.ok(targets('start').includes('src/main.js#main'));
  for(const name of ['make a body unsafe','make a constant writable','add an import','shadow it with an effect at load','delete that file','change a package entry'])assert.ok(!targets(name).includes('src/main.js#main'),name);
  for(const name of ['change a body','undo','add the file it names','remove the import','edit the package source'])assert.ok(targets(name).includes('src/main.js#main'),name);
  assert.ok(!targets('edit the package source').includes('src/main.js#found'));assert.ok(targets('change the options').includes('src/main.js#found'),'declaring a call changes what qualifies');
  for(const result of seen.get('change the options').split('\n')) {
    const {recording,replay}=JSON.parse(result).transforms.find(item=>item.module==='src/main.js');
    assert.match(recording.code,/from '\.\/data\.js'/);assert.doesNotMatch(replay.code,/from '\.\/data\.js'/,'replay output must differ, or comparing it proves nothing');
  }
  assert.equal(seen.get('undo'),seen.get('start'));assert.equal(seen.get('undo again'),seen.get('start'));
});
