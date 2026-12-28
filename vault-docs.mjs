import fs from 'node:fs';
import path from 'node:path';
import { FileSystemVfs } from '@gregiteen/ssss-cli/vfs';

const DOC_KINDS = ['AUDIT', 'PRD', 'ARCHITECTURE', 'DEVELOPMENT_PLAN', 'PROJECT_TRACKER'];

export function normalizeProjectPrefix(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned || !/^[A-Z][A-Z0-9_]{1,63}$/.test(cleaned)) {
    throw new Error(`Invalid project prefix ${JSON.stringify(raw)}; supply an alphanumeric name (e.g. --project CORE_ENGINE).`);
  }
  return cleaned;
}

/**
 * Initializes a canonical 5-document Project Manager suite inside a repository's
 * registered Present brain vault (`<brainDir>/project-docs/in-progress/<PROJECT>/`),
 * enabling public repositories to use the full Project Manager workflow without
 * committing internal project plans to public Git (`REQ-V4-01`).
 */
export async function initVaultProject({
  brainDir,
  repoName,
  projectName = null,
  existingProjects = [],
  deployDecision = 'none',
  now = new Date().toISOString(),
} = {}) {
  if (typeof brainDir !== 'string' || !path.isAbsolute(brainDir) || !fs.existsSync(brainDir)) {
    throw new Error('init-vault requires a registered repository with an existing project brain directory.');
  }
  const active = (existingProjects || []).filter(p => p.lane !== 'completed' && p.status !== 'archived');
  if (active.length > 0) {
    throw new Error(
      `Repository ${repoName} already has active project suite(s) (${active.map(p => `${p.name} [${p.source || 'git'}]`).join(', ')}); maintain one canonical active suite per repository.`,
    );
  }

  const prefix = normalizeProjectPrefix(projectName || repoName);
  const vfs = new FileSystemVfs(fs.realpathSync(brainDir), { createRoot: false });
  const relDir = `project-docs/in-progress/${prefix}`;
  const head = title => `# ${prefix} — ${title}\n\n> **Project Prefix**: \`${prefix}\`\n> **Owner Repository**: \`${repoName}\`\n> **Storage**: Vault-backed (\`project-docs/\`)\n> **Deploy**: ${deployDecision}\n\n`;

  const bodies = {
    AUDIT: `${head('Audit')}> **Audit Status**: In progress\n\n## 1. Baseline Scope\nVault-backed Project Manager suite for \`${repoName}\` (keeps internal plans out of public Git history).\n`,
    PRD: `${head('Product Requirements Document (PRD)')}## 1. Goals & Scope\nDefine product requirements and acceptance criteria for \`${repoName}\`.\n`,
    ARCHITECTURE: `${head('Architecture')}## 1. System Boundaries\nDocument module contracts, SSSS state boundaries, and integration dependencies for \`${repoName}\`.\n`,
    DEVELOPMENT_PLAN: `${head('Development Plan')}## Phase 1 — Audit & Implementation\n- **1.1 \`${prefix}-01\`:** Complete baseline source and requirements audit.\n- **1.2 \`${prefix}-02\`:** Implement and verify scoped deliverables.\n`,
    PROJECT_TRACKER: `${head('Project Tracker')}## Phase 1 — Audit & Implementation\n- [ ] **${prefix}-01:** Complete baseline source and requirements audit\n- [ ] **${prefix}-02:** Implement scoped deliverables\n\n## Verification\n- [ ] **${prefix}-VERIFY-01:** Pass configured Code Quality gates\n\n## Action Log\n- ${now} — Project Manager: Initialized vault-backed five-document suite in project-docs/in-progress/${prefix} (Audit pending)\n`,
  };

  const files = {};
  for (const kind of DOC_KINDS) {
    const relPath = `${relDir}/${prefix}_${kind}.md`;
    await vfs.writeAtomic(relPath, bodies[kind], { ifAbsent: true });
    files[kind] = path.join(vfs.root, ...relPath.split('/'));
  }

  return {
    ok: true,
    repo: repoName,
    project: prefix,
    source: 'vault',
    storageRoot: vfs.root,
    folder: path.join(vfs.root, 'project-docs', 'in-progress', prefix),
    files,
  };
}
