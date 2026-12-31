import test from 'node:test';import assert from 'node:assert/strict';
import { projectHomeSummary, exactHomeScope, projectHomeChat } from '../home-projection.mjs';
import fs from 'node:fs';
const repo={name:'demo',path:'/private/secret',projects:[{name:'ALPHA',status:'awaiting-deploy',lane:'in-progress',tasks:{done:3,total:4,next:'secret'},closure:{terminal:false,checks:[{id:'deploy',ok:false,detail:'secret'}]},reason:'sensitive',body:'private'}]};
test('Native PM summary returns projection only and preserves closure reason category',()=>{
  const s=projectHomeSummary({generatedAt:'2026-12-31T00:00:00Z',repositories:[repo]});
  assert.deepEqual(s.repositories[0],{name:'demo',available:true,projects:[{name:'ALPHA',status:'awaiting-deploy',lane:'in-progress',closure:['deploy'],tasks:{done:3,total:4}}]});
  assert.equal(s.counts['awaiting-deploy'],1);
  assert.doesNotMatch(JSON.stringify(s),/secret|private|sensitive/);
});
test('Invalid, duplicate, unavailable, path, or outside-workspace names rejected',()=>{
  assert.equal(exactHomeScope([repo],'demo','ALPHA','demo'),repo);
  for(const [name,project,current] of [['/private/secret',undefined],['demo','MISSING'],['demo',undefined,'other'],['DEMO',undefined],['demo','../ALPHA']])assert.throws(()=>exactHomeScope([repo],name,project,current));
  assert.throws(()=>exactHomeScope([repo,repo],'demo'));
  assert.throws(()=>exactHomeScope([{...repo,error:'private'}],'demo'));
});
test('Retained message projection strips secrets, paths, private reasoning markup; no excerpts',()=>{
  const c=projectHomeChat({generatedAt:'2026-12-31T00:00:00Z',scope:{repoName:'demo'},counts:{total:103},sessionCounts:{live:1},
    messages:Array.from({length:103},()=>({subject:'Literal <img>',body:'token=fixture-token /private/secret <think>hidden reasoning</think>',rawText:'secret transcript',to:{kind:'worktree',target:'/root/repo'},from:{actor:'test'}})),sessions:[{sessionId:'s1',objective:'not visible',rawText:'secret transcript'}]});
  assert.equal(c.messages.length,100);assert.equal(c.total,103);
  assert.equal(c.messages[0].body,'token=[REDACTED] [local path] [Private content removed]');
  assert.equal(c.messages[0].subject,'Literal <img>');
  assert.equal(c.messages[0].to.target,'[worktree]');
  assert.doesNotMatch(JSON.stringify(c),/fixture-token|hidden reasoning|secret transcript|not visible|\/root\/repo/);
});
test('Manifest explicitly opts only minimized owner reads',()=>{
  const m=JSON.parse(fs.readFileSync(new URL('../plugin.json',import.meta.url)));
  assert.deepEqual(m.native_home_reads,[]);
  assert.deepEqual(m.cli.subcommands.find(x=>x.name==='home-summary').args,[]);
  assert.ok(['home-summary','home-chat'].every(n=>{const c=m.cli.subcommands.find(x=>x.name===n);return c.effect==='read'&&c.terminal_only===true&&c.sensitive_output===true;}));
});
