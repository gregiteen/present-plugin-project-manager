import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { summarizeRepoSessions } from './coordination-sessions.mjs';
import { summarizeRepoClaims } from './coordination-claims.mjs';

export const PIN_ONLY_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package-lock.json',
]);

const PIN_DIFF_SAFE_RE = /^(?:diff --git|index |--- |\+\+\+ |@@ |[ +-]\s*"?(?:total-recall-brain|@gregiteen\/present|present-cli|@gregiteen\/ssss-cli|version|minimumReleaseAgeExclude|lockfileVersion|packages|dependencies|devDependencies|importers|specifier|resolved|integrity)\b|[ +-]\s*-\s*['"]?total-recall-brain@|[ +-]\s*[{}[\],]|$)/;

export function defaultGitExec(cwd, args, { timeout = 8000 } = {}) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[k];
  return execFileSync('total-recall', ['git', '-C', cwd, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
  }).trimEnd();
}

export function classifyDirtyLines(porcelainText = '') {
  const lines = String(porcelainText || '').split(/\r?\n/).filter(Boolean);
  if (!lines.length) {
    return { clean: true, dirtyCount: 0, files: [], pinOnlyCandidates: false };
  }
  const files = lines.map(line => {
    const raw = line.slice(3).trim().replace(/^"|"$/g, '');
    const arrow = raw.indexOf(' -> ');
    return arrow >= 0 ? raw.slice(arrow + 4) : raw;
  });
  const allPinFiles = lines.every((line, idx) => {
    const status = line.slice(0, 2);
    if (status.includes('?') || status.includes('U') || status.includes('D') || status.includes('A')) return false;
    return PIN_ONLY_FILES.has(files[idx]);
  });
  return {
    clean: false,
    dirtyCount: lines.length,
    files,
    pinOnlyCandidates: allPinFiles,
  };
}

export function isPinOnlyPackageJsonDiff(diffText = '') {
  const changedLines = String(diffText || '')
    .split(/\r?\n/)
    .filter(l => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---'));
  if (!changedLines.length) return true;
  return changedLines.every(line =>
    /"(?:total-recall-brain|@gregiteen\/present|present-cli|@gregiteen\/ssss-cli)"\s*:\s*"/.test(line)
  );
}

export function inspectRepoHygiene(repo, {
  repositoryId = null,
  sessionsState = null,
  claimsState = null,
  gitFn = defaultGitExec,
  now = Date.now(),
} = {}) {
  const repoPath = typeof repo === 'string' ? repo : repo?.path;
  const repoName = typeof repo === 'string' ? path.basename(repo) : (repo?.name || path.basename(repoPath || ''));
  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) {
    return { repo: repoName, path: repoPath, isGit: false, kind: 'non-git' };
  }

  const livePeers = sessionsState
    ? summarizeRepoSessions(sessionsState, { checkoutPath: repoPath, repositoryId, now }).live
    : [];
  const activeClaims = claimsState
    ? summarizeRepoClaims(claimsState, { checkoutPath: repoPath, repositoryId, now }).active
    : [];
  const protectedByLivePeer = livePeers.length > 0 || activeClaims.length > 0;

  let porcelain = '';
  try {
    porcelain = gitFn(repoPath, ['status', '--porcelain']);
  } catch (error) {
    return { repo: repoName, path: repoPath, isGit: true, kind: 'error', error: error.message };
  }

  const dirtyInfo = classifyDirtyLines(porcelain);
  let pinOnlyDirty = false;
  if (!dirtyInfo.clean && dirtyInfo.pinOnlyCandidates) {
    try {
      if (dirtyInfo.files.includes('package.json')) {
        const pkgDiff = gitFn(repoPath, ['diff', '--', 'package.json']);
        pinOnlyDirty = isPinOnlyPackageJsonDiff(pkgDiff);
      } else {
        pinOnlyDirty = PIN_DIFF_SAFE_RE.test(dirtyInfo.files[0] || '');
      }
    } catch {
      pinOnlyDirty = false;
    }
  }

  let unpushedCount = 0;
  try {
    const ahead = gitFn(repoPath, ['rev-list', '--count', '@{u}..HEAD']).trim();
    unpushedCount = Number.parseInt(ahead, 10) || 0;
  } catch {
    unpushedCount = 0;
  }

  const mergedRouteBranches = [];
  const unmergedRouteBranches = [];
  let currentBranch = null;
  const worktreeBranches = new Set();
  const orphanScratchWorktrees = [];

  try {
    currentBranch = gitFn(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    const wtRaw = gitFn(repoPath, ['worktree', 'list', '--porcelain']);
    for (const block of wtRaw.split(/\n\n+/)) {
      const lines = block.split(/\r?\n/).filter(Boolean);
      const wtPath = lines.find(l => l.startsWith('worktree '))?.slice('worktree '.length).trim();
      const wtBranch = lines.find(l => l.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length).trim();
      const isDetached = lines.includes('detached');
      const isPrunable = lines.some(l => l.startsWith('prunable '));
      if (wtBranch) worktreeBranches.add(wtBranch);
      if (wtPath && path.resolve(wtPath) !== path.resolve(repoPath)) {
        const base = path.basename(wtPath);
        if (isPrunable || (isDetached && /^meta-harness-/i.test(base) && !fs.existsSync(wtPath))) {
          orphanScratchWorktrees.push(wtPath);
        }
      }
    }

    const branchesRaw = gitFn(repoPath, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/meta-harness']);
    const mhBranches = branchesRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const br of mhBranches) {
      if (br === currentBranch || worktreeBranches.has(br)) continue;
      let isMerged = false;
      try {
        gitFn(repoPath, ['merge-base', '--is-ancestor', br, 'HEAD']);
        isMerged = true;
      } catch {
        isMerged = false;
      }
      if (isMerged) mergedRouteBranches.push(br);
      else unmergedRouteBranches.push(br);
    }
  } catch { /* branch / worktree inspection optional */ }

  const kind = dirtyInfo.clean
    ? 'clean'
    : pinOnlyDirty
      ? 'pin-only-dirty'
      : 'feature-dirty';

  return {
    repo: repoName,
    path: repoPath,
    isGit: true,
    kind,
    clean: dirtyInfo.clean,
    pinOnlyDirty,
    effectivelyCleanForClosure: dirtyInfo.clean || pinOnlyDirty,
    dirtyCount: dirtyInfo.dirtyCount,
    dirtyFiles: dirtyInfo.files,
    unpushedCount,
    protectedByLivePeer,
    livePeerCount: livePeers.length,
    activeClaimCount: activeClaims.length,
    mergedRouteBranches,
    unmergedRouteBranches,
    orphanScratchWorktrees,
  };
}
export function reconcileFleetHygiene(repositories = [], {
  identify = id => id,
  sessionsState = null,
  claimsState = null,
  apply = false,
  commitPins = false,
  gitFn = defaultGitExec,
  now = Date.now(),
} = {}) {
  const results = [];
  const totals = {
    scanned: 0,
    clean: 0,
    pinOnlyDirty: 0,
    featureDirty: 0,
    protectedByPeer: 0,
    mergedBranchesFound: 0,
    mergedBranchesDeleted: 0,
    worktreesPruned: 0,
    pinsCommitted: 0,
  };

  for (const repo of repositories) {
    if (!repo?.path) continue;
    let repositoryId = null;
    try {
      const [idPart] = JSON.parse(identify(JSON.stringify([repo.path, ''])));
      if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(idPart)) {
        repositoryId = idPart.toLowerCase();
      }
    } catch { /* fallback null */ }

    const info = inspectRepoHygiene(repo, { repositoryId, sessionsState, claimsState, gitFn, now });
    if (!info.isGit || info.kind === 'error') continue;
    totals.scanned += 1;
    if (info.kind === 'clean') totals.clean += 1;
    else if (info.kind === 'pin-only-dirty') totals.pinOnlyDirty += 1;
    else if (info.kind === 'feature-dirty') totals.featureDirty += 1;
    if (info.protectedByLivePeer) totals.protectedByPeer += 1;
    totals.mergedBranchesFound += info.mergedRouteBranches.length;

    const actions = [];
    if (apply && !info.protectedByLivePeer) {
      if (info.orphanScratchWorktrees.length > 0) {
        try {
          gitFn(repo.path, ['worktree', 'prune']);
          totals.worktreesPruned += info.orphanScratchWorktrees.length;
          actions.push(`pruned ${info.orphanScratchWorktrees.length} orphan worktree(s)`);
        } catch { /* best effort */ }
      }
      for (const br of info.mergedRouteBranches) {
        try {
          gitFn(repo.path, ['branch', '-d', br]);
          totals.mergedBranchesDeleted += 1;
          actions.push(`deleted merged branch ${br}`);
        } catch { /* preserve if git refuses -d */ }
      }
      if (commitPins && info.pinOnlyDirty && info.dirtyFiles.length > 0) {
        try {
          gitFn(repo.path, ['add', '--', ...info.dirtyFiles]);
          gitFn(repo.path, ['commit', '-m', 'chore(deps): align Present pin metadata']);
          totals.pinsCommitted += 1;
          actions.push('committed pin-only dependency alignment');
        } catch { /* preserve tree if commit hook declines */ }
      }
    }

    results.push({ ...info, actions });
  }

  return {
    ok: true,
    applied: Boolean(apply),
    checkedAt: new Date(typeof now === 'number' ? now : Date.parse(now)).toISOString(),
    totals,
    repositories: results,
  };
}
