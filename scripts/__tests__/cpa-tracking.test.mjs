import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpaClickPayload, registerCpaTracking } from '../../src/utils/cpa-tracking.mjs';
const contentId = 'a'.repeat(64);
test('article click adds only controlled context; disabled context preserves historical payload', () => {
  assert.deepEqual(cpaClickPayload({offer:'diadoc-logistika',contentId,placement:'inline',variant:'control',intent:'close-point',contextEnabled:true}),
    {event:'cpa-click',params:{offer:'diadoc-logistika',contentId,placement:'inline',variant:'control',intent:'close-point',schemaVersion:2}});
  assert.deepEqual(cpaClickPayload({offer:'diadoc-logistika',contentId,placement:'inline'}),{event:'cpa-click',params:{offer:'diadoc-logistika'}});
  assert.equal(cpaClickPayload({offer:'private@example.org',contentId,contextEnabled:true}),null);
  assert.deepEqual(cpaClickPayload({offer:'kontur-ofd',contentId:'https://site/?email=private',placement:'personal text',contextEnabled:true}).params,
    {offer:'kontur-ofd',placement:'other',schemaVersion:2});
});
test('decision passes, unknown variant and intent are dropped, schemaVersion appears only with context', () => {
  assert.deepEqual(cpaClickPayload({offer:'kontur-ofd',placement:'decision',intent:'replace-kkt',contextEnabled:true}).params,
    {offer:'kontur-ofd',placement:'decision',intent:'replace-kkt',schemaVersion:2});
  assert.deepEqual(cpaClickPayload({offer:'kontur-ofd',placement:'inline',variant:'experiment-b',intent:'buy-now',contextEnabled:true}).params,
    {offer:'kontur-ofd',placement:'inline',schemaVersion:2});
  const legacy = cpaClickPayload({offer:'kontur-ofd',variant:'control',intent:'replace-kkt'}).params;
  assert.deepEqual(legacy,{offer:'kontur-ofd'});
});
test('one delegated handler covers nested inline and footer clicks without double counting or breaking navigation', () => {
  const listeners=[],sent=[];
  const document={addEventListener:(name,handler)=>listeners.push(handler)};
  const send=(event,params)=>sent.push({event,params});
  assert.equal(registerCpaTracking({document,send,contextEnabled:true}),true);
  assert.equal(registerCpaTracking({document,send,contextEnabled:true}),false);
  const article={dataset:{commercialContentId:contentId}};
  const block={dataset:{cpaPlacement:'decision',cpaVariant:'task-router',cpaIntent:'replace-kkt'}};
  const anchor={dataset:{cpaId:'kontur-ofd'},closest:selector=>selector.startsWith('article')?article:selector.startsWith('[data-cpa-')?block:null};
  const event={target:{closest:()=>anchor}};
  listeners[0](event);
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].params,{offer:'kontur-ofd',contentId,placement:'decision',variant:'task-router',intent:'replace-kkt',schemaVersion:2});
  listeners[0](event);
  assert.equal(sent.length,1);
  listeners[0]({target:{closest:()=>anchor}});
  assert.equal(sent.length,1);
  listeners[0]({target:{closest:()=>null}});
  assert.equal(sent.length,1);
  const broken={addEventListener:(_,handler)=>listeners.push(handler)};
  registerCpaTracking({document:broken,send:()=>{throw Error('counter blocked')},contextEnabled:true});
  assert.doesNotThrow(()=>listeners[1]({target:{closest:()=>anchor}}));
});
test('the same link sends again only after the 500 ms window and never blocks the link itself', () => {
  const listeners=[],sent=[];
  registerCpaTracking({document:{addEventListener:(_,handler)=>listeners.push(handler)},send:(event,params)=>sent.push({event,params}),contextEnabled:true});
  const anchor={dataset:{cpaId:'kontur-ofd'},closest:()=>null};
  const realNow=Date.now;let clock=1_000_000;Date.now=()=>clock;
  try {
    listeners[0]({target:{closest:()=>anchor}});clock+=499;
    listeners[0]({target:{closest:()=>anchor}});assert.equal(sent.length,1);
    clock+=1;listeners[0]({target:{closest:()=>anchor}});assert.equal(sent.length,2);
  } finally {Date.now=realNow;}
  let prevented=false;
  const blocker={addEventListener:(_,handler)=>listeners.push(handler)};
  registerCpaTracking({document:blocker,send:()=>{throw Error('counter blocked')},contextEnabled:true});
  const failure={target:{closest:()=>anchor},preventDefault:()=>{prevented=true}};
  assert.doesNotThrow(()=>listeners[1](failure));
  assert.equal(prevented,false);
});

test('built content index resolves the rendered id and rejects mismatched article identity', async () => {
  const { contentIndex } = await import('../analytics/content-index.mjs');
  const { mkdtempSync,mkdirSync,writeFileSync,rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { createHash } = await import('node:crypto');
  const path = await import('node:path');
  const root=mkdtempSync(path.join(tmpdir(),'cpa-index-'));
  try {
    mkdirSync(path.join(root,'blog/article'),{recursive:true});
    const file=path.join(root,'blog/article/index.html');
    const id=createHash('sha256').update('article').digest('hex');
    writeFileSync(file,`<article data-commercial-content-id="${id}">`);
    assert.deepEqual(contentIndex(root).articles,[{contentId:id,slug:'article'}]);
    writeFileSync(file,`<article data-commercial-content-id="${'b'.repeat(64)}">`);
    assert.throws(()=>contentIndex(root),/does not match/);
  } finally {rmSync(root,{recursive:true,force:true});}
});
