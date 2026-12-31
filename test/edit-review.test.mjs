import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {reviewEdit,acknowledgeEditReview,checkEditReview} from '../edit-review.mjs';
const uuid='11111111-1111-4111-8111-111111111111';
function fixture(t) {
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pm-review-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'ignore'});
 git('init','-b','work'); git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','initial');
 const folder=path.join(root,'docs/projects/in-progress/TEST');
 fs.mkdirSync(folder,{recursive:true});
 for(const kind of ['AUDIT','PRD','ARCHITECTURE','DEVELOPMENT_PLAN'])fs.writeFileSync(path.join(folder,kind+'.md'),'Fixture');
 const tracker=path.join(folder,'PROJECT_TRACKER.md');
 fs.writeFileSync(tracker,'## Tasks\n- [ ] TEST-01: change (paths: src/a.mjs,src/b.mjs)\n- [ ] TEST-02: wait (after: TEST-01)\n');
 const now=Date.now(), date=ms=>new Date(ms).toISOString();
 const session={sessionId:'s',repositoryId:uuid,checkoutPath:root,worktreePath:root,branch:'work',projectName:'TEST',trackerTaskId:'TEST-01',declaredScope:['src/a.mjs','src/b.mjs'],status:'active',lastActivityAt:date(now),ttlSeconds:3600};
 const claim={claimId:'c',sessionId:'s',repositoryId:uuid,checkoutPath:root,worktreePath:root,branch:'work',taskId:'TEST-01',scopeKind:'paths',mode:'exclusive-guard',paths:['src/a.mjs','src/b.mjs'],expiresAt:date(now+3600000)};
 const records=new Map();
 const dep={now,registrations:[{path:root,project_id:uuid,enabled:true}],portfolio:{},sessions:{sessions:{s:session}},claims:{claims:{c:claim}},receiptStore:key=>({read:f=>records.get(JSON.stringify(key))??f,write:v=>records.set(JSON.stringify(key),v)})};
 const input={checkoutPath:root,sessionId:'s',claimId:'c',taskId:'TEST-01',paths:['src/a.mjs']};
 return {root,tracker,dep,input,session,claim,git};
}
test('review alone not authorization; exact acknowledgement and subset only',async t=>{
 const {input,dep}=fixture(t);
 const r=await reviewEdit(input,dep);
 assert.equal(r.summary.open,2);
 assert.equal((await checkEditReview(input,dep)).allowed,false);
 await assert.rejects(acknowledgeEditReview({...input,digest:'wrong'},dep),/digest/);
 await acknowledgeEditReview({...input,digest:r.digest},dep);
 assert.equal((await checkEditReview(input,dep)).allowed,true);
 assert.equal((await checkEditReview({...input,paths:['src/b.mjs']},dep)).allowed,false);
 assert.equal((await checkEditReview({...input,sessionId:'foreign'},dep)).allowed,false);
});
for(const [name,change] of [
 ['stale tracker',f=>fs.appendFileSync(f.tracker,'\nnew notes\n')],
 ['changed HEAD',f=>f.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','new')],
 ['expired receipt',f=>f.dep.now+=600001],
 ['expired claim',f=>f.claim.expiresAt=new Date(f.dep.now-1).toISOString()],
 ['foreign claim',f=>f.dep.claims.claims.other={...f.claim,claimId:'other',sessionId:'foreign'}],
 ['disabled registration',f=>f.dep.registrations[0].enabled=false],
 ['changed session project',f=>f.session.projectName='OTHER'],
 ['duplicate registration',f=>f.dep.registrations.push({...f.dep.registrations[0]})],
 ['held workspace',f=>f.dep.portfolio.blockedWorkspaces=[path.basename(f.root).toLowerCase()]],
])test(name+' denies previously acknowledged write',async t=>{
 const f=fixture(t); const r=await reviewEdit(f.input,f.dep);
 await acknowledgeEditReview({...f.input,digest:r.digest},f.dep);
 change(f);assert.equal((await checkEditReview(f.input,f.dep)).allowed,false);
});
test('deny unregistered checkout, path traversal, symlink, completed and blocked task',async t=>{
 const f=fixture(t);
 await assert.rejects(reviewEdit({...f.input,paths:['../escape']},f.dep),/inside checkout/);
 fs.mkdirSync(path.join(f.root,'src'));fs.symlinkSync('/tmp',path.join(f.root,'src/a.mjs'));
 await assert.rejects(reviewEdit(f.input,f.dep),/Symlink/);
 fs.unlinkSync(path.join(f.root,'src/a.mjs'));
 fs.writeFileSync(f.tracker,'- [x] TEST-01: done\n');
 await assert.rejects(reviewEdit(f.input,f.dep),/open ready/);
 fs.writeFileSync(f.tracker,'- [ ] TEST-01: wait (after: UNKNOWN-01)\n');
 await assert.rejects(reviewEdit(f.input,f.dep),/open ready/);
 f.dep.registrations=[];await assert.rejects(reviewEdit(f.input,f.dep),/canonical registration/);
});
