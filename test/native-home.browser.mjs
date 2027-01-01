// Mounted native Home via real scoped client and manifest validator; disposable fixture data only.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {projectHomeSummary,projectHomeChat} from '../home-projection.mjs';
const hostRoot=process.env.PRESENT_HOME_TEST_ROOT;
if(!hostRoot)throw Error('Set PRESENT_HOME_TEST_ROOT to the canonical Home test checkout.');
const {validateOperation}=await import(pathToFileURL(path.join(hostRoot,'scoped-bridge.mjs')));
const {chromium}=createRequire(path.join(process.env.TR_PACKAGE_ROOT||hostRoot,'package.json'))('playwright');
const manifest=JSON.parse(await readFile(new URL('../plugin.json',import.meta.url)));
const plugin={valid:true,id:manifest.id,manifest};
for(const op of ['status','board','auto-advance','msg','execute','compact','home-summary','home-chat'])assert.throws(()=>validateOperation(plugin,op,[]));
assert.throws(()=>validateOperation(plugin,'home-summary',['/private/fixture']));
assert.throws(()=>validateOperation(plugin,'home-chat',['--checkout','/private/fixture']));
assert.throws(()=>validateOperation(plugin,'home-chat',['--repo-name','demo','--project-name','A']));
const report=projectHomeSummary({generatedAt:'2026-12-31T00:00:00Z',repositories:[{name:'demo',projects:[{name:'ALPHA',status:'ready',lane:'in-progress',tasks:{done:3,total:4}}]}]});
const chat=projectHomeChat({generatedAt:report.generatedAt,scope:{repoName:'demo',projectName:''},counts:{total:1},sessionCounts:{live:0},messages:[{messageId:'m-1',threadId:'m-1',type:'RELEASED',urgency:'normal',subject:'Fixture message',body:'Literal <img> text',projectName:'',createdAt:report.generatedAt,state:'sent',from:{actor:'agent',sessionId:'s-1',harness:'codex',node:'node-1'},to:{kind:'repo',target:'demo'}}],sessions:[]});
const scope={node:{id:'node-1',name:'Selected host',online:true,local:true},workspace:{id:'global',name:'Global'},account:'operator'};
const key=JSON.stringify(['node-1','operator','global',null]);const calls=[];
const server=createServer(async(req,res)=>{
 const p=new URL(req.url,'http://localhost').pathname;
 if(p==='/'){res.setHeader('Content-Type','text/html');return res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><tr-project-manager-home></tr-project-manager-home><script type="module">import {createScopedHost} from "/host.js";import "/owner.js";const h=createScopedHost({pluginId:"project-manager",selection:{},request:async(path,init)=>{const r=await fetch(path,{method:init.method,headers:{"Content-Type":"application/json"},body:JSON.stringify(init.body)});if(!r.ok)throw Error("Unavailable");return r.json();}});if(!h.projectManagerSummary){window.typedFixture=true;h.projectManagerSummary=()=>fetch("/api/project-manager/home-summary",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(r=>r.json());h.projectManagerChat=input=>fetch("/api/project-manager/home-chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)}).then(r=>r.json());}document.querySelector("tr-project-manager-home").host=h;window.fixtureHost=h;await h.resolve();</script>');}
 if(p==='/host.js'||p==='/owner.js'){res.setHeader('Content-Type','text/javascript');return res.end(await readFile(p==='/host.js'?path.join(hostRoot,'ui/scoped-host.js'):new URL('../ui/home.js',import.meta.url)));}
 let body='';for await(const chunk of req)body+=chunk;const x=JSON.parse(body||'{}');res.setHeader('Content-Type','application/json');
 if(p.endsWith('/scope'))return res.end(JSON.stringify({ok:true,scope,scopeKey:key}));
 if(p.endsWith('/home-summary')){calls.push('home-summary');return res.end(JSON.stringify(report));}
 if(p.endsWith('/home-chat')){calls.push('home-chat');assert.equal(x.repoName,'demo');return res.end(JSON.stringify(chat));}
 if(p.endsWith('/plugin-read')){try{validateOperation(plugin,x.operation,x.args);calls.push(x.operation);return res.end(JSON.stringify({ok:true,scope,scopeKey:key,exitCode:0,result:x.operation==='home-summary'?report:chat}));}catch{res.writeHead(403);return res.end('{}');}}
 res.writeHead(404);res.end('{}');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port);
 const owner=page.locator('tr-project-manager-home');await owner.getByText('ALPHA',{exact:true}).waitFor({timeout:5000});
 const refresh=owner.getByRole('button',{name:'Refresh',exact:true});const rect=await refresh.boundingBox();assert(rect.width>=43.9&&rect.height>=43.9,JSON.stringify(rect));
 assert.equal(await owner.getByRole('progressbar').getAttribute('aria-valuenow'),'3');
 await owner.getByRole('button',{name:'Agent Chat'}).click();await owner.getByLabel('Repository',{exact:true}).selectOption('demo');
 await owner.getByText('Literal <img> text',{exact:true}).waitFor();assert.equal(await owner.locator('img').count(),0);
 assert.equal(await owner.locator('input[type=checkbox]').count(),0);assert.equal(await owner.locator('a').count(),0);
 assert.deepEqual(calls,['home-summary','home-chat']);assert.deepEqual(errors,[]);
 console.log('Mounted owner at 390px: '+(await page.evaluate(()=>window.typedFixture)?'typed callback fixture (host callback not yet present)':'actual typed client')+', validator denies generic operations, progress, scoped retained chat, no write controls.');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
