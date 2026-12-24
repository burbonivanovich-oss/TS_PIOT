import {test} from 'node:test';import assert from 'node:assert/strict';
import {registerCpaVisibility, CPA_VISIBLE_DWELL_MS} from '../../src/utils/cpa-visibility.mjs';

function harness({offer='kontur-ofd'}={}) {
  const state={callback:null,observed:[],unobserved:[],sent:[],listeners:{},clock:0,timers:new Map(),nextId:1};
  const article={dataset:{commercialContentId:'a'.repeat(64)}};
  const anchor={dataset:{cpaId:offer,cpaPlacement:'inline'},closest:()=>article};
  const doc={visibilityState:'visible',querySelectorAll:()=>[anchor],addEventListener:(name,fn)=>state.listeners[name]=fn};
  class Observer{constructor(cb){state.callback=cb;}observe(a){state.observed.push(a)}unobserve(a){state.unobserved.push(a)}}
  const setTimer=(fn,ms)=>{const id=state.nextId++;state.timers.set(id,{fn,at:state.clock+ms});return id;};
  const clearTimer=id=>{state.timers.delete(id);};
  const registered=registerCpaVisibility({document:doc,send:(event,params)=>state.sent.push({event,params}),Observer,setTimer,clearTimer});
  const advance=ms=>{state.clock+=ms;for(const [id,timer] of [...state.timers]) if(timer.at<=state.clock){state.timers.delete(id);timer.fn();}};
  const fire=(ratio,visible=true)=>{if(!visible) doc.visibilityState='hidden';state.callback([{target:anchor,isIntersecting:true,intersectionRatio:ratio}]);};
  return {state,anchor,doc,advance,fire,registered};
}

test('CTA signal requires one continuous second at half visibility',()=>{
  const h=harness();
  assert.equal(h.registered,true);
  h.fire(.5);
  assert.deepEqual([...h.state.timers.values()].map(t=>t.at),[CPA_VISIBLE_DWELL_MS]);
  h.advance(999);assert.equal(h.state.sent.length,0);
  h.advance(1);assert.equal(h.state.sent.length,1);
  assert.equal(h.state.sent[0].event,'cpa-visible');
  assert.equal(h.state.sent[0].params.placement,'inline');
  assert.equal(h.state.sent[0].params.schemaVersion,2);
  assert.equal(h.state.timers.size,0);
});

test('below half area or a hidden tab never starts the timer',()=>{
  const h=harness();
  h.fire(.49);h.advance(2000);assert.equal(h.state.sent.length,0);
  h.fire(.6);h.doc.visibilityState='hidden';h.fire(.6);h.advance(5000);
  assert.equal(h.state.sent.length,0);
});

test('leaving the view resets the dwell and the timer starts from zero on return',()=>{
  const h=harness();
  h.fire(.5);h.advance(500);h.fire(.2);h.advance(1000);assert.equal(h.state.sent.length,0);
  h.fire(.5);h.advance(999);assert.equal(h.state.sent.length,0);
  h.advance(1);assert.equal(h.state.sent.length,1);
});

test('a background tab resets accumulated visibility before the signal',()=>{
  const h=harness();
  h.fire(.5);h.advance(600);
  h.doc.visibilityState='hidden';h.state.listeners.visibilitychange();
  h.doc.visibilityState='visible';h.state.listeners.visibilitychange();
  h.fire(.5);h.advance(999);assert.equal(h.state.sent.length,0);
  h.advance(1);assert.equal(h.state.sent.length,1);
});

test('repeat scrolling after the signal does not duplicate it',()=>{
  const h=harness();
  h.fire(.5);h.advance(1000);assert.equal(h.state.sent.length,1);
  h.fire(1);h.advance(1000);assert.equal(h.state.sent.length,1);
});

test('visibility uses the same sanitized v2 context',()=>{
  const h=harness();
  h.anchor.dataset.cpaPlacement='decision';
  h.anchor.dataset.cpaVariant='task-router';
  h.anchor.dataset.cpaIntent='replace-kkt';
  h.fire(.5);h.advance(1000);
  assert.deepEqual(h.state.sent[0].params,{offer:'kontur-ofd',contentId:'a'.repeat(64),
    placement:'decision',variant:'task-router',intent:'replace-kkt',schemaVersion:2});
});

test('unknown offers and missing observer do not turn page views into impressions',()=>{
  const h=harness({offer:'private@example.org'});
  h.fire(.5);h.advance(1000);assert.equal(h.state.sent.length,0);
  assert.equal(registerCpaVisibility({document:{},send:()=>{throw Error('unexpected')},Observer:null}),false);
  assert.equal(registerCpaVisibility({document:h.doc,send:()=>{},Observer:class{}}),false);
});
