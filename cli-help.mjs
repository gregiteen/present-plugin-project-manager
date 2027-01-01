// Structured CLI help and subcommand reference for present-plugin-project-manager.

export const COMMAND_ALIASES = Object.freeze({
  show: 'context',
  'compact-log': 'compact',
  health: 'doctor',
  cto: 'cto-status',
});

const SUBCOMMAND_HELP = Object.freeze({
  'home-summary': 'Usage: present project-manager home-summary --json',
  'home-chat': 'Usage: present project-manager home-chat --repo-name NAME [--project-name NAME] --json',
  context: [
    'Usage: present project-manager context [--task <ID|text>] [--repo <name>|--checkout <path>] [--project <name>] [--max-chars <N>] [--json]',
    'Alias: show',
    '',
    'Delivers a token-lean (~600-1,500 tok) 5-document cross-slice for one task instead of reading full 100k+ token files.',
    'Auto-detects the current repository from CWD and defaults --task to the first unblocked ready task.',
    '',
    'Examples:',
    '  present project-manager context',
    '  present project-manager context --task PM-OPS-01 --json',
    '  present project-manager show --repo present --task PR-LAUNCH-01',
  ].join('\n'),

  ready: [
    'Usage: present project-manager ready [--parallel] [--all] [--repo <name>|--checkout <path>] [--project <name>] [--json]',
    '',
    'Dependency-aware task queue. Parses inline (after: ID | paths: globs | verify: test) tags,',
    'skips blocked tasks and peer exclusive-guard claims, and optionally groups disjoint-path tasks into concurrent lanes.',
    '',
    'Examples:',
    '  present project-manager ready',
    '  present project-manager ready --parallel',
    '  present project-manager ready --all --json',
  ].join('\n'),

  summary: [
    'Usage: present project-manager summary [--repo <name>|--checkout <path>] [--project <name>] [--fresh] [--json]',
    '',
    'One-screen project brief: state, progress, document digests, byte/token budget status, and first ready task.',
    'Auto-detects the current repository when run inside a registered checkout.',
    '',
    'Examples:',
    '  present project-manager summary',
    '  present project-manager summary --repo present-plugin-project-manager --json',
  ].join('\n'),

  doc: [
    'Usage:',
    '  present project-manager doc --kind <KIND> --sections [--json]',
    '  present project-manager doc --kind <KIND> --section "<heading>" --read [--json]',
    '  present project-manager doc --kind <KIND> --section "<heading>" --body "<markdown>" [--json]',
    '',
    'KIND: AUDIT | PRD | ARCHITECTURE | DEVELOPMENT_PLAN (or DEV-PLAN) | PROJECT_TRACKER (or TRACKER).',
    'Reads or CAS-updates canonical living documents via SSSS VFS. Displaced section text archives automatically to history/<KIND>.md.',
    'Enforces fail-closed byte budgets (tracker <=32 KB, specs <=24 KB) and rejects dated diary headings on living specs.',
    '',
    'Examples:',
    '  present project-manager doc --kind PRD --sections',
    '  present project-manager doc --kind PRD --section "3.2 Auth" --read',
    '  present project-manager doc --kind DEVELOPMENT_PLAN --section "Phase 2" --body "- **2.1 FEAT-01:** ..."',
  ].join('\n'),

  log: [
    'Usage: present project-manager log --action "<change>" [--outcome "<result>"] [--verification "<evidence>"] [--tick "<ID1,ID2>"] [--run-verify|--skip-verify] [--no-compact] [--json]',
    '',
    'Writes full execution receipts directly to history/PROJECT_TRACKER.md via SSSS VFS CAS, keeps a concise 5-entry live ## Action Log,',
    'runs bound `verify:` tests when --run-verify is set, and immediately archives newly completed tasks into ## Archived (see history/).',
    '',
    'Examples:',
    '  present project-manager log --action "Implemented task-graph.mjs" --verification "18/18 unit tests pass" --tick PM-OPS-01',
    '  present project-manager log --action "Verified ops CLI" --tick PM-OPS-06 --run-verify',
  ].join('\n'),

  compact: [
    'Usage: present project-manager compact [--apply] [--all-kinds] [--clean-diary] [--keep <N>] [--kind <KIND>] [--section "<heading>"] [--all] [--repo <name>] [--project <name>] [--json]',
    'Alias: compact-log',
    '',
    'Keeps the 5 live documents lean within token budgets (tracker <=32 KB, others <=24 KB) by moving completed sections, finished tasks in',
    'mixed sections, dated diary prose, and older Action Log entries (beyond --keep, default 5) into <project>/history/<KIND>.md via CAS.',
    '',
    'Examples:',
    '  present project-manager compact --all-kinds --apply',
    '  present project-manager compact --all-kinds --clean-diary --apply',
    '  present project-manager compact --kind AUDIT --section "1. Baseline" --apply',
  ].join('\n'),

  history: [
    'Usage: present project-manager history [--kind <KIND>] [--task <ID>] [--search "<text>"] [--limit <N>] [--repo <name>|--here] [--json]',
    '',
    'Reads structured SHA-256 execution receipts and archived specification/tracker blocks from <project>/history/<KIND>.md.',
  ].join('\n'),

  rename: [
    'Usage: present project-manager rename --to <NEW_PREFIX> [--title "<Human Title>"] [--project <OLD_PREFIX>] [--repo <name>|--here] [--json]',
    '',
    'Atomically migrates an active 5-document suite directory, filenames, H1 titles, Project Prefix callouts, intra-suite links, and history/.',
  ].join('\n'),

  doctor: [
    'Usage: present project-manager doctor [--all] [--fix] [--repo <name>|--checkout <path>] [--project <name>] [--json]',
    'Alias: health',
    '',
    'Audits project suites for over-budget docs, duplicate section headings, tasks placed after ## Action Log, stray log bullets,',
    'dependency cycles, unknown `after:` task IDs, missing completed `verify:` files, and missing Deploy declarations.',
    'Pass --fix to automatically repair structural and budget issues via non-destructive CAS compaction.',
    '',
    'Examples:',
    '  present project-manager doctor',
    '  present project-manager doctor --fix',
    '  present project-manager doctor --all --json',
  ].join('\n'),

  'init-vault': [
    'Usage: present project-manager init-vault [--project <PREFIX>] [--deploy none|required] [--repo <name>|--here] [--json]',
    '',
    'Creates a canonical 5-document Project Manager suite inside the repository brain vault (<brainDir>/project-docs/in-progress/<PREFIX>/)',
    'so public OSS repositories use full Project Manager workflows without committing internal docs/projects/ to public GitHub.',
  ].join('\n'),

  status: [
    'Usage: present project-manager status [--compact] [--here|--repo <name>|--checkout <path>] [--project <name>] [--no-telemetry] [--include-archive] [--json]',
    '',
    'Inspects project progress, verification gaps, budgets, presence, and runs across registered repositories.',
    'Prefer `--here` inside a checkout or `--compact --json` across the portfolio (~95% fewer tokens than full telemetry JSON).',
    '',
    'Examples:',
    '  present project-manager status --here',
    '  present project-manager status --compact --json',
    '  present project-manager status --repo present --json',
  ].join('\n'),

  plan: [
    'Usage: present project-manager plan [--compact] [--here|--repo <name>|--checkout <path>] [--project <name>] [--json]',
    '',
    'Previews eligible ready projects, unblocked next tasks, and blockers without starting execution.',
  ].join('\n'),

  verify: [
    'Usage: present project-manager verify [--repo <name>] [--project <name>] --node <mesh-node> [--release-receipt <cq-id>] [--json]',
    '',
    'Runs focused Code Quality gates on the sanctioned Mesh node, or verifies a recorded committed Cloudroom receipt.',
  ].join('\n'),

  session: [
    'Usage:',
    '  present project-manager session touch [--objective "<goal>"] [--task <ID>] [--scope "<globs>"] [--json]',
    '  present project-manager session register --harness <name> [--objective "<goal>"] [--scope "<globs>"] [--json]',
    '  present project-manager session heartbeat --id <sessionId> [--objective "<goal>"] [--status active|idle|blocked]',
    '  present project-manager session list [--here|--repo <name>] [--all] [--json]',
    '  present project-manager session summary --id <sessionId> [--json]',
    '  present project-manager session excerpt --id <sessionId> (--source <file>|--text "<text>") [--json]',
    '  present project-manager session end --id <sessionId> [--keep-claims] [--json]',
  ].join('\n'),

  claim: [
    'Usage:',
    '  present project-manager claim create --paths "<globs>" [--mode advisory|exclusive-guard] [--objective "<goal>"] [--session <id>] [--json]',
    '  present project-manager claim check --paths "<globs>" [--branch <name>] [--json]',
    '  present project-manager claim list [--here|--repo <name>] [--all] [--json]',
    '  present project-manager claim renew --id <claimId> [--ttl <seconds>] [--json]',
    '  present project-manager claim release --id <claimId> [--json]',
  ].join('\n'),

  msg: [
    'Usage:',
    '  present project-manager msg send (--to-repo <repo>|--to-session <id>|--to-operator|--to-job <jobId>) --type <TYPE> --subject "<subj>" --body "<body>" [--escalate] [--json]',
    '  present project-manager msg steer --id <jobId> --mode reply|goal|interrupt --text "<guidance>" [--json]',
    '  present project-manager msg list [--here|--repo <name>] [--unread|--unresolved] [--json]',
    '  present project-manager msg read --id <msgId> [--json]',
    '  present project-manager msg ack --id <msgId> [--note "<text>"] [--json]',
    '  present project-manager msg resolve --id <msgId> [--note "<text>"] [--json]',
  ].join('\n'),

  board: [
    'Usage: present project-manager board [--here|--repo <name>|--checkout <path>] [--json]',
    '',
    'Repository Activity Board snapshot: live/stale sessions, claims, active collisions, unresolved inbox, dependencies, and recent activity.',
  ].join('\n'),

  recommendations: [
    'Usage: present project-manager recommendations [--limit <N>] [--ignore-boundaries] [--here|--repo <name>] [--json]',
    '',
    'Present-first, HoldCo revenue-weighted, and Present Calendar boundary-aware next steps plus runs awaiting human guidance.',
  ].join('\n'),

  execute: [
    'Usage: present project-manager execute (--id <recId> | --repo <name> --project <name> --objective "<planned task>") [--task <ID>] [--priority <level>] [--max-tokens <N>] [--json]',
    '',
    'Mints a single-use handoff ticket, queues and dispatches (when Metaharness is enabled) under Project Manager Automated CTO supervision.',
  ].join('\n'),

  runs: [
    'Usage: present project-manager runs [list|supervise|needs-human|update|intake-system|notify-terminal] [--id <runId>] [--job <jobId>] [--producer <name>] [--status <state>] [--note "<text>"] [--here|--repo <name>] [--json]',
    '',
    'Inspects, supervises, intakes system jobs, and delivers exact-once JOB_* completion notifications for Project Manager runs (`pm-runs`).',
  ].join('\n'),

  run: [
    'Usage: present project-manager run --execute [--repo <name>] [--project <name>] [--objective "<goal>"] [--max-tokens <N>] [--wait] [--once|--background] [--retry-blocked] [--json]',
    '',
    'Submits one bounded single-repository orchestration brief when Metaharness is enabled, or reconciles tracked receipts.',
  ].join('\n'),

  'cto-status': [
    'Usage: present project-manager cto-status [--here|--repo <name>] [--local] [--json]',
    'Alias: cto',
    '',
    'O(1) ~200-token Automated CTO readback for Executive Assistants: active/stalled/human-needed runs, calendar boundary state, top recommendation, and repo closure health.',
  ].join('\n'),

  hygiene: [
    'Usage: present project-manager hygiene [--here|--repo <name>|--all] [--apply] [--commit-pins] [--local] [--json]',
    '',
    'Audits and safely cleans orphaned scratch worktrees, ancestor-merged `meta-harness/*` branches, and propagation-only dependency pin diffs while respecting live peer claims.',
  ].join('\n'),

  learnings: [
    'Usage: present project-manager learnings [status|ingest|recommend] [--here|--repo <name>] [--task "<text>"] [--local] [--json]',
    '',
    'Closed-loop Metaharness analytics feedback into Project Manager (`pm-cto-learnings`): empirical task durations, p90 token budgets, preferred routes, and dead-context findings.',
  ].join('\n'),
});

const TOP_LEVEL_HELP = [
  'Usage: present project-manager <command> [options] [--json]',
  '',
  'Token-Lean Daily Workflow (auto-detects current repo inside a checkout):',
  '  context        5-doc task slice (~800 tok), dependencies, verify target & peer claims (alias: show)',
  '  ready          Dependency-aware unblocked task queue & --parallel lanes (after:, paths:, verify:)',
  '  summary        One-screen project brief with 5-doc digests, progress & token budgets',
  '  doc            List/read sections (--sections, --read) or CAS-edit a doc in place (--section, --append)',
  '  log            Append inside ## Action Log, tick tasks (--tick, --run-verify) & auto-compact >32 KB',
  '  compact        Archive finished phases & old log rows into <project>/history/<KIND>.md (--apply)',
  '  doctor         Audit suite/portfolio budgets, misplaced sections, cycles & closure gaps (--fix)',
  '  init-vault     Scaffold vault-backed 5-doc suite (<brainDir>/project-docs/) for public repos',
  '  verify         Run focused Code Quality gates on a sanctioned node or check a Cloudroom receipt',
  '',
  'Automated CTO, Portfolio & Supervision:',
  '  cto-status     Instant ~200-token CTO status readback for Executive Assistants (alias: cto)',
  '  execute        Submit & supervise a planned task or recommendation under Automated CTO ownership',
  '  runs           Supervise runs, system intake & terminal callbacks (`list|supervise|needs-human|update|intake-system|notify-terminal`)',
  '  hygiene        Sweep orphan worktrees, ancestor-merged `meta-harness/*` branches & pin diffs (`--apply`)',
  '  learnings      Ingest & query empirical Metaharness duration/token/context learnings (`status|ingest|recommend`)',
  '  recommendations Present-first, HoldCo-weighted, Present Calendar boundary-aware next steps',
  '  home-summary / home-chat  Minimized selected-host read-only native Home projections',
  '  status / plan  Portfolio status & ready plan (`--here` for current repo; `--compact --json` cuts tokens by ~95%)',
  '  auto-advance   Toggle background campaign advancement (`--repo <name> [--project <name>] --on|--off`)',
  '  observe        Capture/read local or Mesh fleet observations (`observe|observation|changes|fleet-observe|fleet-observation`)',
  '  run / stop     Submit bounded Metaharness brief (`run --execute [--wait]`), `reconcile`, `stop`, `workspace-hold`, `workspace-exclude`, `archive-legacy`',
  '',
  'Cross-Harness Coordination (works with Metaharness paused):',
  '  session        Presence registry (`touch|register|heartbeat|list|summary|excerpt|end`)',
  '  claim          Advisory & exclusive-guard path/task claims (`create|check|list|renew|release`)',
  '  msg            Typed inbox & Metaharness job steering (`send|steer|list|read|ack|resolve`)',
  '  board          Repository Activity Board (`sessions, claims, collisions, inbox, deps, activity`)',
  '  deps / activity Cross-repo dependency impact (`deps list|add|remove|notify`) & activity feed (`activity list|changes`)',
  '',
  'Run `present project-manager <command> --help` for detailed flags and examples.',
].join('\n');

export function formatHelp(subcommand = null, positionals = []) {
  const raw = subcommand === 'help' ? positionals[0] : subcommand;
  const target = raw && raw !== '--help' && raw !== 'help'
    ? (COMMAND_ALIASES[raw] ?? raw)
    : null;
  if (target && SUBCOMMAND_HELP[target]) return SUBCOMMAND_HELP[target];
  return TOP_LEVEL_HELP;
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

export function suggestCommand(input, validCommands = []) {
  const needle = String(input || '').trim().toLowerCase();
  if (!needle) return null;
  let best = null;
  let bestScore = Infinity;
  for (const cmd of [...validCommands, ...Object.keys(COMMAND_ALIASES)]) {
    if (cmd.startsWith(needle) || needle.startsWith(cmd)) return cmd;
    const d = editDistance(needle, cmd.toLowerCase());
    if (d < bestScore) {
      bestScore = d;
      best = cmd;
    }
  }
  return bestScore <= Math.max(2, Math.floor(needle.length / 2)) ? best : null;
}
