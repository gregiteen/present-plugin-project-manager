import fs from 'node:fs';
import path from 'node:path';
import { FileSystemVfs } from '@gregiteen/ssss-cli/vfs';
import { appendHistory } from './tracker-mutation.mjs';
import { normalizeProjectPrefix } from './vault-docs.mjs';

const DOC_KINDS = ['AUDIT', 'PRD', 'ARCHITECTURE', 'DEVELOPMENT_PLAN', 'PROJECT_TRACKER'];
const ALLOWED_SUITE_DIR_RE = /^(?:docs\/projects|project-docs)\/in-progress\/[^/]+$/;

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rewriteSuiteContent(content, { oldPrefix, newPrefix, displayTitle, kind }) {
  let next = String(content ?? '');
  const lines = next.split('\n');

  // Rewrite top H1 heading while preserving document suffix (e.g. "— Audit" or "— Current work").
  const h1Index = lines.findIndex(line => /^#\s+.+$/.test(line));
  if (h1Index >= 0) {
    const h1Match = lines[h1Index].match(/^#\s+(.+?)(?:\s+([—–-])\s+(.+))?$/);
    if (h1Match) {
      const sep = h1Match[2] || '—';
      const suffix = h1Match[3] ? h1Match[3].trim() : kind;
      lines[h1Index] = `# ${displayTitle} ${sep} ${suffix}`;
    }
  }
  next = lines.join('\n');

  // Rewrite Project Prefix metadata callout lines.
  const prefixLineRe = new RegExp(
    `^([ \\t]*(?:>[ \\t]*)?\\*\\*Project Prefix\\*\\*[ \\t]*:[ \\t]*)\`?${escapeRegExp(oldPrefix)}\`?`,
    'gim',
  );
  next = next.replace(prefixLineRe, `$1\`${newPrefix}\``);

  // Rewrite intra-suite document filename references across all canonical suffixes.
  const suffixPairs = [
    ['AUDIT', 'AUDIT'],
    ['PRD', 'PRD'],
    ['ARCHITECTURE', 'ARCHITECTURE'],
    ['DEVELOPMENT_PLAN', 'DEVELOPMENT_PLAN'],
    ['DEV_PLAN', 'DEVELOPMENT_PLAN'],
    ['PROJECT_TRACKER', 'PROJECT_TRACKER'],
    ['TRACKER', 'PROJECT_TRACKER'],
  ];
  for (const [oldSuffix, canonicalSuffix] of suffixPairs) {
    const fileRe = new RegExp(`\\b${escapeRegExp(oldPrefix)}_${oldSuffix}\\.md\\b`, 'gi');
    next = next.replace(fileRe, `${newPrefix}_${canonicalSuffix}.md`);
  }

  return next;
}

function copyDirectoryRecursive(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Atomically migrates an active 5-document suite to a new canonical prefix and title
 * via SSSS VFS writes, preserving history/, evidence/, and auxiliary files while
 * moving any root `before-*.md` backup snapshots into `history/legacy/`.
 */
export async function renameProjectSuite({
  repoRoot,
  storageRoot = null,
  project,
  toPrefix,
  title = null,
  relocateLegacyBackups = true,
  now = new Date().toISOString(),
} = {}) {
  if (!project?.folder || project.lane !== 'in-progress') {
    throw new Error('Suite rename requires an active in-progress project suite.');
  }
  const oldPrefix = String(project.name || '').trim();
  const newPrefix = normalizeProjectPrefix(toPrefix);
  if (newPrefix === oldPrefix.toUpperCase()) {
    throw new Error(`Project suite is already named ${newPrefix}.`);
  }

  const effectiveRoot = fs.realpathSync(storageRoot || project.storageRoot || repoRoot);
  const oldFolder = fs.realpathSync(project.folder);
  const vfs = new FileSystemVfs(effectiveRoot, { createRoot: false });
  const oldFolderRel = path.relative(vfs.root, oldFolder).split(path.sep).join('/');
  if (!ALLOWED_SUITE_DIR_RE.test(oldFolderRel)) {
    throw new Error(`Suite folder ${oldFolderRel} is outside canonical in-progress project storage.`);
  }

  const parentRel = path.posix.dirname(oldFolderRel);
  const newFolderRel = `${parentRel}/${newPrefix}`;
  const newFolder = path.join(vfs.root, ...newFolderRel.split('/'));
  if (fs.existsSync(newFolder)) {
    throw new Error(`Target project folder already exists: ${newFolder}`);
  }

  const displayTitle = String(title || '').trim() || newPrefix;
  const oldSuiteFiles = new Set();
  const newFiles = {};

  for (const kind of DOC_KINDS) {
    const oldFile = project.suite?.[kind];
    if (!oldFile || !fs.existsSync(oldFile)) {
      throw new Error(`Cannot rename ${oldPrefix}: missing canonical ${kind} document.`);
    }
    const resolvedOldFile = fs.realpathSync(oldFile);
    oldSuiteFiles.add(resolvedOldFile);
    const oldRel = path.relative(vfs.root, resolvedOldFile).split(path.sep).join('/');
    const current = await vfs.read(oldRel);
    if (!current) throw new Error(`Document disappeared during rename: ${oldRel}`);
    const transformed = rewriteSuiteContent(current.bytes.toString('utf8'), {
      oldPrefix,
      newPrefix,
      displayTitle,
      kind,
    });
    const newRel = `${newFolderRel}/${newPrefix}_${kind}.md`;
    await vfs.writeAtomic(newRel, transformed, { ifAbsent: true });
    newFiles[kind] = path.join(vfs.root, ...newRel.split('/'));
  }

  const relocatedBackups = [];
  for (const entry of fs.readdirSync(oldFolder, { withFileTypes: true })) {
    const srcPath = path.join(oldFolder, entry.name);
    if (entry.isFile() && oldSuiteFiles.has(fs.realpathSync(srcPath))) {
      continue;
    }
    if (entry.isDirectory()) {
      const destDir = path.join(newFolder, entry.name);
      copyDirectoryRecursive(srcPath, destDir);
      if (entry.name === 'history') {
        for (const kind of DOC_KINDS) {
          const histRel = `${newFolderRel}/history/${kind}.md`;
          const histCur = await vfs.read(histRel);
          if (!histCur) continue;
          const updatedHist = histCur.bytes
            .toString('utf8')
            .replace(new RegExp(`^#\\s+${escapeRegExp(oldPrefix)}\\s+—\\s+${kind}\\s+history`, 'im'), `# ${newPrefix} — ${kind} history`);
          if (updatedHist !== histCur.bytes.toString('utf8')) {
            await vfs.writeAtomic(histRel, updatedHist, { version: histCur.version });
          }
        }
      }
      continue;
    }
    if (entry.isFile()) {
      if (relocateLegacyBackups && /^before-\d{6,8}-.+\.md$/i.test(entry.name)) {
        const legacyRel = `${newFolderRel}/history/legacy/${entry.name}`;
        const raw = fs.readFileSync(srcPath);
        await vfs.writeAtomic(legacyRel, raw, { ifAbsent: true });
        relocatedBackups.push(legacyRel);
      } else {
        const auxRel = `${newFolderRel}/${entry.name}`;
        const raw = fs.readFileSync(srcPath);
        await vfs.writeAtomic(auxRel, raw, { ifAbsent: true });
      }
    }
  }

  await appendHistory(
    effectiveRoot,
    newFolder,
    'PROJECT_TRACKER',
    [{
      sha: `rename-${oldPrefix.toLowerCase()}-${newPrefix.toLowerCase()}`.slice(0, 32),
      title: `Suite renamed: ${oldPrefix} → ${newPrefix}`,
      text: `<!-- pm:block sha=rename-${oldPrefix.toLowerCase()}-${newPrefix.toLowerCase()} archived=${now} -->\n### Suite renamed: ${oldPrefix} → ${newPrefix}\n\nMigrated canonical 5-document suite from \`${oldPrefix}\` to \`${newPrefix}\` (\`${displayTitle}\`) at ${now}.${relocatedBackups.length ? ` Relocated ${relocatedBackups.length} legacy backup snapshot(s) to history/legacy/.` : ''}`,
    }],
  );

  fs.rmSync(oldFolder, { recursive: true, force: true });

  return {
    ok: true,
    oldProject: oldPrefix,
    project: newPrefix,
    title: displayTitle,
    oldFolder,
    folder: newFolder,
    files: newFiles,
    relocatedBackups,
  };
}
