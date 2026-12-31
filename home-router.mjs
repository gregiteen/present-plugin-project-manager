/** Fixed local/global native routes. Only an owner-signed dashboard cookie may read. */
import {isHomeName} from './home-projection.mjs';

export function canReadPmHome(auth,req) {
  if(!(auth?.type==='dashboard_session'&&auth.local!==true&&auth.method!=='mesh'&&
    auth.profile_principal==='local:dashboard'&&Array.isArray(auth.scopes)&&auth.scopes.includes('*')&&
    typeof req?.cookies?.session==='string'&&req.cookies.session.length&&
    req.headers?.['sec-fetch-site']!=='cross-site'&&!req.headers?.authorization))return false;
  try{return new URL(req.headers.origin).origin===new URL(req.protocol+'://'+req.get('host')).origin;}
  catch{return false;}
}
export function parsePmHomeBody(req,chat){
  const body=req.body;
  if(!req.is('application/json')||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(req.query||{}).length)
    throw Error('Fixed owner operation requires JSON');
  if(!chat){if(Object.keys(body).length)throw Error('Fixed local summary only');return {chat:false};}
  if(Object.keys(body).some(k=>k!=='repoName'&&k!=='projectName')||!isHomeName(body.repoName)||
     (Object.hasOwn(body,'projectName')&&!isHomeName(body.projectName)))throw Error('Choose exact registered names');
  return {chat:true,repoName:body.repoName,...(Object.hasOwn(body,'projectName')?{projectName:body.projectName}:{})};
}
export function createPmHomeRouter({Router,requireAuth,readHome}){
  if(typeof Router!=='function'||typeof requireAuth!=='function'||typeof readHome!=='function')throw Error('Native PM owner binding required');
  const router=Router();
  for(const [route,chat] of [['/api/project-manager/home-summary',false],['/api/project-manager/home-chat',true]]){
    router.post(route,(_req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('X-Content-Type-Options','nosniff');next();},requireAuth,async(req,res)=>{
      if(!canReadPmHome(req.auth,req))return res.status(403).json({ok:false,code:'owner-session-required'});
      let input;try{input=parsePmHomeBody(req,chat);}catch{return res.status(400).json({ok:false,code:'fixed-local-scope-only'});}
      try{
        const result=await readHome(input);
        if(result?.ok!==true||result.schemaVersion!==1||result.source!=='selected-host'||
           (chat&&(result.scope?.repoName!==input.repoName||(result.scope?.projectName||'')!==(input.projectName||''))))throw Error('Scope mismatch');
        return res.json(result);
      }catch{return res.status(503).json({ok:false,code:'project-scope-unavailable'});}
    });
  }
  return router;
}
