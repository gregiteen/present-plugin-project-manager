import { redactSecrets } from './coordination-context.mjs';
import { closureLabels } from './closure.mjs';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const STATES = new Set(['ready','running','dispatching','blocked','complete','archived','lost','failed','needs-verification','planned','backlog','canceled','cancelled','in-progress','waiting','pending','needs-scope','on-hold','duplicate','invalid-folder',...Object.keys(closureLabels)]);
const num = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const state = value => STATES.has(value) ? value : 'unknown';
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

export function isHomeName(value) { return typeof value === 'string' && NAME.test(value); }
export function exactHomeScope(repositories, repoName, projectName, currentRepo) {
  if (!isHomeName(repoName) || projectName !== undefined && !isHomeName(projectName)) throw new Error('Choose a registered repository and project name.');
  if (currentRepo && repoName !== currentRepo) throw new Error('The repository is outside the current workspace.');
  const matches = repositories.filter(r => r.name === repoName);
  if (matches.length !== 1 || matches[0].error || (projectName !== undefined && (matches[0].projects ?? []).filter(p => p.name === projectName).length !== 1)) {
    throw new Error('The selected repository or project is unavailable.');
  }
  return matches[0];
}

// Never return project documents, objectives, paths, errors, Git details, job receipts or session excerpts.
export function projectHomeSummary(report) {
  const repositories = (report.repositories ?? []).filter(r => isHomeName(r.name)).map(r => ({
    name: r.name, available: !r.error,
    projects: (r.projects ?? []).filter(p => isHomeName(p.name)).map(p => ({
      name: p.name, status: state(p.status), lane: state(p.lane),
      closure: p.closure && !p.closure.terminal ? (p.closure.checks ?? []).filter(x=>!x.ok).map(x=>x.id).filter(id=>['orchestrator','gate','landing','docs','deploy'].includes(id)) : [],
      tasks: { done: num(p.tasks?.done), total: num(p.tasks?.total) },
    })),
  }));
  const counts = {};
  for (const repo of repositories) for (const p of repo.projects) counts[p.status] = (counts[p.status] ?? 0) + 1;
  return { ok: true, schemaVersion: 1, generatedAt: iso(report.generatedAt),
    source: 'selected-host', complete: repositories.length === (report.repositories ?? []).length && repositories.every(r => r.available) && repositories.reduce((n,r)=>n+r.projects.length,0) === (report.repositories ?? []).reduce((n,r)=>n+(r.projects ?? []).length,0),
    repositories, counts };
}

function cleanText(value, max = 200) {
  if (value == null) return '';
  return redactSecrets(String(value))
    .text.replace(/<(?:think|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/(?:think|analysis|reasoning)>|$)/gi, '[Private content removed]')
    .replace(/(?:\/(?:Users|home|root|tmp|private|Volumes|etc|var|mnt|opt|srv|workspace)\/[^\s"'<>]+|[A-Za-z]:\\[^\s"'<>]+)/g, '[local path]')
    .slice(0, max);
}

// Retained messages intentionally posted via the PM workflow, never session or harness transcripts.
export function projectHomeChat(snapshot) {
  const messages = (snapshot.messages ?? []).slice(0, 100).map(m => ({
    messageId: cleanText(m.messageId), threadId: cleanText(m.threadId), type: cleanText(m.type,60),
    urgency: cleanText(m.urgency,30), state: cleanText(m.state,40), subject: cleanText(m.subject,300),
    body: cleanText(m.body,3500), projectName: cleanText(m.projectName,120), createdAt: iso(m.createdAt),
    from: { actor: cleanText(m.from?.actor), sessionId: cleanText(m.from?.sessionId), harness: cleanText(m.from?.harness), node: cleanText(m.from?.node) },
    to: { kind: cleanText(m.to?.kind,40), target: m.to?.kind === 'worktree' ? '[worktree]' : cleanText(m.to?.target) },
  }));
  const sessions = (snapshot.sessions ?? []).slice(0,100).map(s => ({
    sessionId: cleanText(s.sessionId), harness: cleanText(s.harness), node: cleanText(s.node),
    freshness: cleanText(s.freshness,40),
  }));
  return { ok:true, schemaVersion:1, generatedAt:iso(snapshot.generatedAt), source:'selected-host',
    scope:{repoName:cleanText(snapshot.scope?.repoName,120),projectName:cleanText(snapshot.scope?.projectName,120)},
    messages, sessions, total:num(snapshot.counts?.total ?? snapshot.messages?.length),
    live:num(snapshot.sessionCounts?.live) };
}
