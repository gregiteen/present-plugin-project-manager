/** Read-only, exact-checkout projection for the native local attention contract. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isBlockedWorkspace, isExcludedWorkspace, initialState } from './coordinator.mjs';
import { discoverPortfolio } from './portfolio.mjs';
import { initialSessionsState, summarizeRepoSessions } from './coordination-sessions.mjs';
import { initialClaimsState, summarizeRepoClaims, findActiveCollisions } from './coordination-claims.mjs';
import { initialMessagesState, summarizeRepoMessages } from './coordination-messages.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const freshnessMs = 15 * 60 * 1000;
const unavailable = () => ({status:'unavailable',facts:[]});
const notObserved = () => ({status:'not-observed',facts:[]});
const active = p => p.lane !== 'completed' && p.status !== 'archived';

function sessionFactsFor({ projectRoot, repositoryId, sessionsState, now }) {
  if (!sessionsState || typeof sessionsState !== 'object') return [];
  const summary = summarizeRepoSessions(sessionsState, { checkoutPath: projectRoot, repositoryId, now });
  const facts = [];
  if (summary.live.length) {
    const preview = summary.live.slice(0, 3).map(s => {
      const label = `${s.harness}@${s.node}`;
      const obj = s.objective ? `: "${s.objective.slice(0, 48)}"` : '';
      const branch = s.branch ? ` [${s.branch}]` : '';
      return `${label}${branch}${obj}`;
    }).join('; ');
    const more = summary.live.length > 3 ? ` (+${summary.live.length - 3} more)` : '';
    facts.push(`Live peer sessions on this checkout: ${summary.live.length} (${preview}${more}).`);
  }
  if (summary.stale.length) {
    facts.push(`Stale peer sessions on this checkout: ${summary.stale.length} (verify with project-manager session list).`);
  }
  return facts;
}

function claimFactsFor({ projectRoot, repositoryId, claimsState, now }) {
  if (!claimsState || typeof claimsState !== 'object') return [];
  const summary = summarizeRepoClaims(claimsState, { checkoutPath: projectRoot, repositoryId, now });
  const collisions = findActiveCollisions(claimsState, { checkoutPath: projectRoot, repositoryId }, { now });
  const facts = [];
  if (collisions.length) {
    const first = collisions[0];
    const peers = first.claims.map(c => `${c.harness ?? 'peer'}@${c.node ?? 'node'}`).join(' vs ');
    facts.push(`Active claim collision(s) on this checkout: ${collisions.length} (${peers}; ${first.reasons.join(', ')}; inspect project-manager board).`);
  }
  if (summary.guards.length) {
    const g = summary.guards[0];
    facts.push(`Exclusive-guard claim active on this checkout (${g.scopeKind} by ${g.harness ?? 'peer'}@${g.node ?? 'node'}${g.objective ? `: "${g.objective.slice(0, 48)}"` : ''}; check project-manager claim list).`);
  }
  if (summary.active.length) {
    const preview = summary.active.slice(0, 2).map(c => {
      const target = c.paths?.length ? c.paths.slice(0, 2).join(', ') : (c.branch || c.taskId || c.scopeKind);
      return `${c.mode} [${target}] by ${c.harness ?? 'peer'}@${c.node ?? 'node'}`;
    }).join('; ');
    facts.push(`Active work claims on this checkout: ${summary.active.length} (${preview}${summary.active.length > 2 ? ` +${summary.active.length - 2} more` : ''}).`);
  }
  return facts;
}

function messageFactsFor({ projectRoot, repositoryId, messagesState, now }) {
  if (!messagesState || typeof messagesState !== 'object') return [];
  const summary = summarizeRepoMessages(messagesState, { checkoutPath: projectRoot, repositoryId, repoName: path.basename(projectRoot), now });
  if (!summary.unreadCount) return [];
  const facts = [];
  const jobNotices = summary.highPriority.filter(m => String(m.type || '').startsWith('JOB_'));
  const peerHigh = summary.highPriority.filter(m => !String(m.type || '').startsWith('JOB_'));
  if (jobNotices.length) {
    const pointers = jobNotices.slice(0, 2).map(m => `${m.type}: "${m.subject}" (msg read ${m.messageId})`).join('; ');
    facts.push(`Project Manager run outcome(s): ${pointers}.`);
  }
  if (peerHigh.length) {
    const pointers = peerHigh.slice(0, 2).map(m => `${m.type} (${m.messageId}) from ${m.from}`).join('; ');
    facts.push(`Unread peer messages (untrusted data; inspect with project-manager msg read <id>): ${summary.unreadCount} total — high-priority: ${pointers}.`);
  } else if (!jobNotices.length || summary.unreadCount > jobNotices.length) {
    facts.push(`Unread peer messages (untrusted data): ${summary.unreadCount} (inspect with project-manager msg list --unread).`);
  }
  return facts;
}

export function projectAttention({projectRoot, registrations, snapshot, sessionsState = null, claimsState = null, messagesState = null, held = false, now = Date.now()}) {
  if (held || typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot)) return notObserved();
  const matched = registrations.filter(r => typeof r.path === 'string' &&
    path.isAbsolute(r.path) && path.resolve(r.path) === projectRoot);
  if (matched.length !== 1 || matched[0].enabled !== true) return notObserved();
  const expectedId = matched[0].project_id;
  const repoId = uuid.test(expectedId ?? '') ? expectedId.toLowerCase() : null;
  const peerFacts = [
    ...claimFactsFor({ projectRoot, repositoryId: repoId, claimsState, now }),
    ...messageFactsFor({ projectRoot, repositoryId: repoId, messagesState, now }),
    ...sessionFactsFor({ projectRoot, repositoryId: repoId, sessionsState, now }),
  ];
  if (!snapshot || snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.rows)) {
    return peerFacts.length ? { status: 'unavailable', facts: peerFacts.slice(0, 8) } : unavailable();
  }
  const at = Date.parse(snapshot.observedAt);
  if (!Number.isFinite(at) || at > now + 60000) {
    return peerFacts.length ? { status: 'unavailable', facts: peerFacts.slice(0, 8) } : unavailable();
  }
  const rows = snapshot.rows.filter(r => r.key === projectRoot);
  if (rows.length !== 1) {
    return rows.length
      ? (peerFacts.length ? { status: 'unavailable', facts: peerFacts.slice(0, 8) } : unavailable())
      : (peerFacts.length ? { status: 'not-observed', facts: peerFacts.slice(0, 8) } : notObserved());
  }
  const row = rows[0];
  if (uuid.test(expectedId ?? '') && row.repositoryId !== expectedId.toLowerCase()) return unavailable();
  if (row.availability !== 'observed' || !Array.isArray(row.projects))
    return {status:'unavailable', observedAt:snapshot.observedAt, facts:['Checkout observation unavailable.', ...peerFacts].slice(0,8)};
  if (now - at > freshnessMs)
    return {status:'stale', observedAt:snapshot.observedAt, facts:['Last observation is older than three monitoring intervals; current state is unknown.', ...peerFacts].slice(0,8)};
  const projects = row.projects.filter(active);
  const git = row.git ?? {};
  const facts = [...peerFacts];
  if (['clean','dirty','conflicted','non-git'].includes(git.state)) {
    facts.push('Git state: ' + git.state + (Number.isSafeInteger(git.unmerged) && git.unmerged > 0 ? '; unmerged paths: ' + git.unmerged : ''));
    if (/^[0-9a-f]{40,64}$/i.test(git.head ?? '')) facts.push('Observed HEAD: ' + git.head);
  } else facts.push('Git status unavailable; cleanliness unknown.');
  const counts = new Map();
  for (const p of projects) {
    const status = typeof p.status === 'string' ? p.status : 'unknown';
    counts.set(status,(counts.get(status)??0)+1);
  }
  facts.push('Active project records: ' + projects.length + (counts.size ? ' (' + [...counts].sort().map(([s,n])=>s+': '+n).join(', ') + ')' : ''));
  for (const p of projects.slice(0,3)) facts.push('Project '+p.name+': '+p.status);
  // A recent batch for this exact checkout, not the latest fleet-wide batch.
  const batches = snapshot.feed?.batches ?? [];
  const recent = [...batches].reverse().find(b => Number.isFinite(Date.parse(b.observedAt)) &&
    now - Date.parse(b.observedAt) <= freshnessMs && Date.parse(b.observedAt) <= at &&
    b.changes?.some(c => c.key === projectRoot && c.repositoryId === row.repositoryId));
  if (recent) {
    const current = new Set(projects.map(p=>p.key));
    const changes = recent.changes.filter(c => c.key === projectRoot && c.repositoryId === row.repositoryId);
    const names = [...new Set(changes.flatMap(c => (c.projects ?? []).filter(p=>current.has(p.key)).map(p=>p.after?.name ?? p.before?.name)).filter(Boolean))];
    if (names.length) facts.push('Recent observed document changes: '+names.slice(0,3).join(', ') + (names.length>3 ? ' (and '+(names.length-3)+' more)' : ''));
    if (changes.some(c=>c.recovered?.includes('unmerged-paths'))) facts.push('An unmerged-path recovery was observed; this is not proof of semantic merge correctness.');
  }
  return {status:'observed',observedAt:snapshot.observedAt,facts:facts.slice(0,8)};
}

/** Fast (<25 ms) live single-checkout observation fallback when fleet observation store is missing or >15m stale. */
function observeSingleCheckoutLive(projectRoot, registration, now = Date.now()) {
  try {
    const discovered = discoverPortfolio([registration]);
    const repo = discovered[0];
    if (!repo || repo.error) return null;
    const expectedId = registration.project_id;
    const repositoryId = uuid.test(expectedId ?? '') ? expectedId.toLowerCase() : null;
    let git = { state: 'non-git' };
    if (fs.existsSync(path.join(projectRoot, '.git'))) {
      const env = { ...process.env };
      for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[k];
      const st = spawnSync('git', ['-C', projectRoot, 'status', '--porcelain'], { encoding: 'utf8', env, timeout: 1200 });
      const rev = spawnSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', env, timeout: 1200 });
      if (st.status === 0) {
        const lines = String(st.stdout || '').split('\n').filter(Boolean);
        const unmerged = lines.filter(l => /^(?:DD|AU|UD|UA|DU|AA|UU) /.test(l)).length;
        const head = rev.status === 0 ? String(rev.stdout || '').trim() : null;
        git = {
          state: unmerged > 0 ? 'conflicted' : lines.length > 0 ? 'dirty' : 'clean',
          unmerged,
          ...(head && /^[0-9a-f]{40,64}$/i.test(head) ? { head } : {}),
        };
      } else {
        git = { state: 'unavailable' };
      }
    }
    const projects = (repo.projects || []).map(p => ({
      key: JSON.stringify([p.lane, p.name]),
      name: p.name,
      lane: p.lane,
      status: p.status ?? p.state,
    }));
    return {
      schemaVersion: 1,
      observedAt: new Date(now).toISOString(),
      rows: [{
        key: projectRoot,
        name: repo.name,
        repositoryId,
        availability: 'observed',
        git,
        projects,
      }],
    };
  } catch {
    return null;
  }
}

export async function readAttention({projectRoot, packageRoot, signal}) {
  if (signal?.aborted || !path.isAbsolute(packageRoot ?? '')) return unavailable();
  try {
    const host = name => import(pathToFileURL(path.join(packageRoot,'src','core',name+'.mjs')).href);
    const [{globalBrainDirFor,readRegisteredProjects,readBrainToggles},{PluginStateStore}] = await Promise.all([host('brain-registry'),host('plugin-state-store')]);
    if (signal?.aborted) return unavailable();
    const brain = globalBrainDirFor();
    const toggles = readBrainToggles(brain,{strict:true});
    const registrations = readRegisteredProjects(brain).filter(r=>typeof r.path==='string' &&
      path.isAbsolute(r.path) && path.resolve(r.path)===projectRoot).map(r=>({...r,enabled:typeof r.brainDir==='string' &&
      path.isAbsolute(r.brainDir) && toggles[path.resolve(r.brainDir)]!==false}));
    if (registrations.length!==1 || registrations[0].enabled!==true) return notObserved();
    const directory = path.join(brain,'config','project-manager');
    const state = new PluginStateStore(path.join(directory,'portfolio'),'project-manager').read(initialState());
    if (isBlockedWorkspace(projectRoot,state) || isExcludedWorkspace(projectRoot,state)) return notObserved();
    const now = Date.now();
    let snapshot = new PluginStateStore(path.join(directory,'observation'),'project-manager').read(null);
    const snapAt = snapshot?.observedAt ? Date.parse(snapshot.observedAt) : NaN;
    const hasFreshRow = Boolean(
      snapshot?.schemaVersion === 1
      && Array.isArray(snapshot.rows)
      && Number.isFinite(snapAt)
      && (now - snapAt) <= freshnessMs
      && snapshot.rows.some(r => r.key === projectRoot && r.availability === 'observed')
    );
    if (!hasFreshRow) {
      const liveSnapshot = observeSingleCheckoutLive(projectRoot, registrations[0], now);
      if (liveSnapshot) snapshot = liveSnapshot;
    }
    const sessionsState = new PluginStateStore(path.join(directory,'coordination-sessions'),'project-manager').read(initialSessionsState());
    const claimsState = new PluginStateStore(path.join(directory,'coordination-claims'),'project-manager').read(initialClaimsState());
    const messagesState = new PluginStateStore(path.join(directory,'coordination-messages'),'project-manager').read(initialMessagesState());
    return projectAttention({projectRoot,registrations,snapshot,sessionsState,claimsState,messagesState,now});
  } catch {return unavailable();}
}
