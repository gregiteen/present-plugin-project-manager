import os from 'node:os';
import path from 'node:path';
import { hostCore } from './host.mjs';
import { detectHarnessName, touchSession } from './coordination-sessions.mjs';

/**
 * Lightweight, idempotent cross-harness presence hook (`runtime.modules['presence-hook']`).
 * Keeps `attention-provider.mjs` strictly read-only while letting CLI mutations and
 * external harness hooks refresh live session presence automatically.
 */
export async function touchPresence({
  projectRoot,
  repoName = null,
  repositoryId = null,
  branch = null,
  projectName = null,
  taskId = null,
  objective = null,
  scope = undefined,
  harness = null,
  node = null,
  env = process.env,
} = {}) {
  if (!projectRoot || !path.isAbsolute(projectRoot)) return { ok: false, skipped: true };
  try {
    const [{ globalBrainDirFor }, { PluginStateStore }] = await Promise.all([
      hostCore('brain-registry'),
      hostCore('plugin-state-store'),
    ]);
    const sessionsStore = new PluginStateStore(
      path.join(globalBrainDirFor(), 'config', 'project-manager', 'coordination-sessions'),
      'project-manager',
    );
    return touchSession(sessionsStore, {
      harness: harness || detectHarnessName(env),
      node: node || os.hostname(),
      checkoutPath: projectRoot,
      repositoryId,
      repoName: repoName || path.basename(projectRoot),
      branch,
      projectName,
      trackerTaskId: taskId,
      objective,
      declaredScope: scope,
      envSessionKey: env.TR_SESSION_ID || env.AGY_SESSION_ID || env.CODEX_THREAD_ID || env.CLAUDE_SESSION_ID || env.TERM_SESSION_ID || '',
    });
  } catch {
    return { ok: false, skipped: true };
  }
}
