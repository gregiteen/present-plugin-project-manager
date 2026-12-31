/** Owner-only local projection reader shared by CLI and fixed native router. */
import path from 'node:path';
import {hostCore} from './host.mjs';
import {discoverPortfolio,projectIdentity} from './portfolio.mjs';
import {initialState,softwareRegistrations,portfolioReport} from './coordinator.mjs';
import {metaharnessClient} from './metaharness.mjs';
import {buildAgentChat} from './coordination-context.mjs';
import {exactHomeScope,projectHomeSummary,projectHomeChat} from './home-projection.mjs';

const [{globalBrainDirFor,readBrainToggles,readRegisteredProjects},{PluginStateStore}]=
  await Promise.all([hostCore('brain-registry'),hostCore('plugin-state-store')]);

export function readHomeProjection({repositories,state,identify,globalBrain,chat=false,repoName,projectName,currentRepo}) {
  if(!chat) return projectHomeSummary(portfolioReport(repositories,state,{identify,execution:metaharnessClient().availability()}));
  const target=exactHomeScope(repositories,repoName,projectName,currentRepo);
  const [id]=JSON.parse(identify(JSON.stringify([target.path,''])));
  const repositoryId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)?id.toLowerCase():null;
  const base=path.join(globalBrain,'config','project-manager');
  return projectHomeChat(buildAgentChat(
    new PluginStateStore(path.join(base,'coordination-messages'),'project-manager'),
    new PluginStateStore(path.join(base,'coordination-sessions'),'project-manager'),
    {repoName:target.name,checkoutPath:target.path,repositoryId,projectName},
    {sync:{mode:'local',ok:true}}));
}

// Fixed server-side global scope on this host. No caller paths, project roots,
// profile, account or node selectors. No peer sync; all stores are read only.
export function readGlobalHome({chat=false,repoName,projectName}={}) {
  const globalBrain=globalBrainDirFor();
  const toggles=readBrainToggles(globalBrain,{strict:true});
  const records=readRegisteredProjects(globalBrain).map(r=>{
    if(typeof r.brainDir!=='string'||!path.isAbsolute(r.brainDir))throw Error('Invalid registered brain');
    return {...r,enabled:toggles[path.resolve(r.brainDir)]!==false};
  });
  const state=new PluginStateStore(path.join(globalBrain,'config','project-manager','portfolio'),'project-manager').read(initialState());
  const repositories=discoverPortfolio(softwareRegistrations(records,state),{});
  return readHomeProjection({repositories,state,identify:projectIdentity(records),globalBrain,chat,repoName,projectName});
}
