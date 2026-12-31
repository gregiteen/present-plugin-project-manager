import path from 'node:path';
import {createHash} from 'node:crypto';
import {realpathSync,lstatSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {discoverPortfolio} from './portfolio.mjs';
import {analyzeTaskGraph} from './task-graph.mjs';
import {isClaimActive,pathsOverlap} from './coordination-claims.mjs';
import {sessionFreshness} from './coordination-sessions.mjs';
import {isBlockedWorkspace,isExcludedWorkspace,initialState} from './coordinator.mjs';
import {hostCore} from './host.mjs';

const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const assert = (condition,message) => {if(!condition) throw new Error(message);};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:5000,env:Object.fromEntries(Object.entries(process.env).filter(([k])=>!['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR'].includes(k)))}).trim();
const physical=p=>typeof p==='string' && path.isAbsolute(p) && realpathSync(p);
function pathsFor(root,input) {
 const values=Array.isArray(input)?input:String(input??'').split(',');
 assert(values.length&&values.length<=64,'Review requires 1–64 explicit paths.');
 return [...new Set(values.map(raw=>{
   assert(typeof raw==='string'&&raw.length<=512&&!/[\\*?\x00-\x1f]/.test(raw),'Invalid explicit review path.');
   const p=path.isAbsolute(raw)?path.relative(root,raw):raw;
   assert(p&&p.split('/').every(x=>x&&x!=='.'&&x!=='..'&&x!=='.git'),'Path must be inside checkout.');
   let current=root;
   for(const part of p.split('/')) {
     current=path.join(current,part);
     const st=lstatSync(current,{throwIfNoEntry:false});
     assert(!st?.isSymbolicLink(),'Symlink path denied.');
     if(st) assert(!st.isDirectory()||!lstatSync(path.join(current,'.git'),{throwIfNoEntry:false}),'Nested checkout denied.');
   }
   assert(!lstatSync(current,{throwIfNoEntry:false})?.isDirectory(),'Review exact files, not directories.');
   return p;
 }))].sort();
}
const covered=(p,scopes)=>Array.isArray(scopes)&&scopes.some(s=>{
 if(typeof s!=='string'||s.split('/').some(x=>x==='..')||s.startsWith('/'))return false;
 if(!/[*?]/.test(s))return p===s||p.startsWith(s.replace(/\/$/,'')+'/');
 // One directional match: never infer coverage from overlapping parent patterns.
 const regex=s.split(/(\*\*|\*|\?)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x==='?'?'[^/]':x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('');
 return new RegExp('^'+regex+'$').test(p);
});
const empty={schemaVersion:1,sessions:{}};
const emptyClaims={schemaVersion:1,claims:{}};
export function buildEditReview(input,dep) {
 const now=dep.now??Date.now(), root=physical(input.checkoutPath);
 assert(root&&git(root,'rev-parse','--show-toplevel')===root,'Exact Git checkout required.');
 const matches=dep.registrations.filter(r=>{try{return physical(r.path)===root;}catch{return false;}});
 assert(matches.length===1&&matches[0].enabled===true&&uuid.test(matches[0].project_id),'One enabled canonical registration required.');
 const reg=matches[0], repositoryId=reg.project_id.toLowerCase();
 assert(!isBlockedWorkspace(root,dep.portfolio)&&!isExcludedWorkspace(root,dep.portfolio),'Workspace is held or excluded.');
 const [row]=discoverPortfolio([reg],{repo:root});
 const active=row?.projects.filter(p=>p.lane==='in-progress')??[];
 assert(row&&!row.error&&active.length===1&&active[0].state==='ready'&&!active[0].missing?.length,'One unblocked complete active project suite required.');
 const project=active[0], tracker=readFileSync(project.suite.PROJECT_TRACKER,'utf8');
 const sourceHead=git(root,'rev-parse','HEAD'), branch=git(root,'symbolic-ref','--short','HEAD');
 const session=dep.sessions?.sessions?.[input.sessionId], claim=dep.claims?.claims?.[input.claimId];
 const sameRepo=x=>x?.repositoryId?.toLowerCase()===repositoryId&&physical(x.checkoutPath)===root;
 assert(session&&sameRepo(session)&&session.status==='active'&&sessionFreshness(session,now)==='live'&&physical(session.worktreePath)===root&&session.projectName===project.name&&session.trackerTaskId===input.taskId&&session.branch===branch,'Live exact project/task/branch session required.');
 assert(claim&&sameRepo(claim)&&isClaimActive(claim,now)&&claim.sessionId===input.sessionId&&claim.taskId===input.taskId&&claim.branch===branch&&physical(claim.worktreePath)===root&&claim.scopeKind==='paths'&&claim.mode==='exclusive-guard','Live exact exclusive path claim required.');
 const paths=pathsFor(root,input.paths);
 assert(paths.every(p=>covered(p,claim.paths)&&covered(p,session.declaredScope)),'Requested file outside claim.');
 const foreign=Object.values(dep.claims.claims).filter(c=>isClaimActive(c,now)&&c.sessionId!==input.sessionId&&(c.repositoryId?.toLowerCase()===repositoryId||c.checkoutPath===root||c.worktreePath===root));
 assert(!foreign.some(c=>c.mode==='exclusive-guard'&&(c.scopeKind==='repo'||c.taskId===input.taskId||pathsOverlap(c.paths,paths)||(['branch','release','migration'].includes(c.scopeKind)&&(!c.branch||c.branch===branch)))),'Foreign exclusive claim overlaps.');
 const graph=analyzeTaskGraph(tracker,{activeClaims:foreign,now});
 const task=graph.openTasks.find(t=>t.id===input.taskId);
 assert(task&&task.status==='ready'&&graph.tasks.filter(t=>t.id===input.taskId).length===1,'Exact unique open ready tracker task required.');
 assert(!task.paths.length||paths.every(p=>covered(p,task.paths)),'Requested file outside tracker scope.');
 const evidence={schema:1,root,repositoryId,projectName:project.name,taskId:input.taskId,sessionId:input.sessionId,claimId:input.claimId,paths,sourceHead,branch,trackerHash:hash(tracker),taskHash:hash(task),claimHash:hash(claim),sessionScopeHash:hash([session.repositoryId,session.checkoutPath,session.branch,session.projectName,session.trackerTaskId,session.declaredScope])};
 return {evidence,digest:hash(evidence),summary:{task:task.id,open:graph.openTasks.length,ready:graph.ready.length,blocked:graph.blocked.length,queue:graph.openTasks.slice(0,5).map(t=>({id:t.id,status:t.status,text:t.text?.slice(0,160)}))},expiresAt:Math.min(now+600000,Date.parse(claim.expiresAt),Date.parse(session.lastActivityAt)+session.ttlSeconds*1000)};
}
async function dependencies() {
 const [{globalBrainDirFor,readRegisteredProjects,readBrainToggles},{PluginStateStore}]=await Promise.all([hostCore('brain-registry'),hostCore('plugin-state-store')]);
 const base=globalBrainDirFor(), toggles=readBrainToggles(base,{strict:true}), dir=path.join(base,'config','project-manager');
 const store=id=>new PluginStateStore(path.join(dir,id),'project-manager');
 return {registrations:readRegisteredProjects(base).map(r=>({...r,enabled:toggles[path.resolve(r.brainDir)]!==false})),portfolio:store('portfolio').read(initialState()),sessions:store('coordination-sessions').read(empty),claims:store('coordination-claims').read(emptyClaims),receiptStore:session=>store('edit-review-'+hash(session))};
}
export async function reviewEdit(input,dep) { return buildEditReview(input,dep??await dependencies()); }
export async function acknowledgeEditReview(input,dep) {
 dep??=await dependencies();
 const review=buildEditReview(input,dep);
 assert(input.digest===review.digest,'Review changed or wrong digest; review again.');
 const store=dep.receiptStore([review.evidence.root,input.sessionId]);
 store.read(null);
 store.write({evidence:review.evidence,digest:review.digest,expiresAt:review.expiresAt});
 return review;
}
export async function checkEditReview(input,dep) {
 try {
 dep??=await dependencies();
 const root=physical(input.checkoutPath), now=dep.now??Date.now();
 const receipt=dep.receiptStore([root,input.sessionId]).read(null);
 assert(receipt&&receipt.expiresAt>now&&receipt.evidence.sessionId===input.sessionId,'No fresh acknowledged tracker review.');
 const e=receipt.evidence;
 const review=buildEditReview({checkoutPath:root,sessionId:input.sessionId,claimId:e.claimId,taskId:e.taskId,paths:e.paths},dep);
 assert(review.digest===receipt.digest,'Stale tracker/source/claim review.');
 assert(pathsFor(root,input.paths).every(p=>e.paths.includes(p)),'Write target not reviewed.');
 return {allowed:true,digest:review.digest,taskId:e.taskId};
 } catch(error) {return {allowed:false,reason:error.message};}
}
