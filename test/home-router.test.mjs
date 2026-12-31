import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createPmHomeRouter,canReadPmHome,parsePmHomeBody} from '../home-router.mjs';
const auth={type:'dashboard_session',profile_principal:'local:dashboard',scopes:['*']};
const req={cookies:{session:'fixture'},headers:{origin:'https://fixture.invalid'},protocol:'https',get:()=> 'fixture.invalid',is:()=>true,body:{},query:{}};
test('PM fixed local owner guard rejects open-local, nonowner, mesh, bearer and foreign origin',()=>{
 assert.equal(canReadPmHome(auth,req),true);
 for(const x of [{...auth,local:true},{...auth,method:'mesh'},{...auth,profile_principal:'other'},{...auth,scopes:[]},null])assert.equal(canReadPmHome(x,req),false);
 for(const x of [{...req,cookies:{}},{...req,headers:{...req.headers,authorization:'Bearer fake'}},{...req,headers:{origin:'https://wrong.invalid'}},{...req,headers:{...req.headers,'sec-fetch-site':'cross-site'}}])assert.equal(canReadPmHome(auth,x),false);
 assert.deepEqual(parsePmHomeBody(req,false),{chat:false});
 assert.deepEqual(parsePmHomeBody({...req,body:{repoName:'alpha',projectName:'P1'}},true),{chat:true,repoName:'alpha',projectName:'P1'});
 for(const body of [{scope:'peer'},{node:'peer'},{workspace:'private'},{profile:'other'},{repoName:'/private/path'},{repoName:'alpha',projectName:'../x'},{repoName:'alpha',action:'wake'}]){assert.throws(()=>parsePmHomeBody({...req,body},true));assert.throws(()=>parsePmHomeBody({...req,body},false));}
});
test('Actual Auth signed owner session mounts PM typed read routes, denies all foreign/forged/selector attempts',{skip:!process.env.PRESENT_PM_AUTH_HOST||!process.env.PRESENT_PM_CORE_ROOT},async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'pm-home-http-')),authRoot=process.env.PRESENT_PM_AUTH_HOST,coreRoot=process.env.PRESENT_PM_CORE_ROOT;
 const require=createRequire(path.join(coreRoot,'package.json')),express=require('express'),cookieParser=require('cookie-parser');
 const brainDir=path.join(root,'auth'),env={TR_SECRETS_PASSWORD:randomBytes(32).toString('hex'),TR_SECRETS_NO_KEYCHAIN:'1',TR_ENV_FILE:path.join(brainDir,'nonexistent')};
 const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);let server;
 try{
  await fs.mkdir(brainDir,{mode:0o700});
  const load=n=>import(pathToFileURL(path.join(authRoot,'src',n+'.mjs')).href);
  const {createSessionCredentials}=await load('session-credentials'),{createServerAuth}=await load('server-auth');
  await createSessionCredentials({brainDir}).setDashboardPassword(randomBytes(24).toString('hex'));
  const native=createServerAuth({brainDir,authBrainDir:brainDir,nodeEnv:'test',watchdog:{isIpBlocked:()=>false,recordAuthFailure(){}},findValidKeyByToken:()=>null,keyHasAnyScope:()=>false,recordKeyUsage:()=>false,logger:{error(){},warn(){},info(){}}});
  const owner=native.signSessionToken({user:'admin',auth_type:'gateway'},{ttlSeconds:300}),other=native.signSessionToken({user:'other@example.invalid',auth_type:'google_oauth2',google_sub:'other-fixture'},{ttlSeconds:300});
  let reads=0,fail=false;
  const app=express().use(express.json()).use(cookieParser()).use(createPmHomeRouter({Router:express.Router,requireAuth:native.requireAuth,readHome:async input=>{reads++;if(fail)throw Error('private failure');return {ok:true,schemaVersion:1,source:'selected-host',...(input.chat?{scope:{repoName:input.repoName,projectName:input.projectName??''},messages:[],sessions:[]}:{repositories:[]})};}}));
  server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
  const origin='http://127.0.0.1:'+server.address().port;
  const post=(route,token,body={},headers={},query='')=>fetch(origin+'/api/project-manager/'+route+query,{method:'POST',headers:{'content-type':'application/json',origin,...(token?{cookie:'session='+token}:{}),...headers},body:JSON.stringify(body)});
  for(const route of ['home-summary','home-chat']){
    const body=route==='home-chat'?{repoName:'alpha'}:{};
    assert.equal((await post(route,null,body)).status,401);assert.equal((await post(route,'forged',body)).status,401);assert.equal((await post(route,other,body)).status,403);
    assert.equal((await post(route,owner,body,{origin:'https://foreign.invalid'})).status,403);
    assert.equal((await post(route,owner,body,{'sec-fetch-site':'cross-site'})).status,403);
    assert.equal((await post(route,owner,{...body,node:'peer'})).status,400);
    assert.equal((await post(route,owner,{...body,profile:'other'})).status,400);
    assert.equal((await post(route,owner,body,{},'?workspace=other')).status,400);
  }
  assert.equal(reads,0);
  const sum=await post('home-summary',owner);assert.equal(sum.status,200);assert.match(sum.headers.get('cache-control'),/private.*no-store/);assert.equal((await sum.json()).source,'selected-host');
  const chat=await post('home-chat',owner,{repoName:'alpha',projectName:'P1'});assert.equal(chat.status,200);assert.deepEqual((await chat.json()).scope,{repoName:'alpha',projectName:'P1'});
  assert.equal(reads,2);assert.equal((await post('home-chat',owner,{repoName:'/private/path'})).status,400);
  fail=true;const bad=await post('home-chat',owner,{repoName:'alpha'});assert.equal(bad.status,503);assert.deepEqual(await bad.json(),{ok:false,code:'project-scope-unavailable'});
 }finally{if(server)await new Promise(r=>server.close(r));for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;await fs.rm(root,{recursive:true,force:true});}
});
