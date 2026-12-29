---
type: ui-chunk:chunk
plugin: project-manager
id: run-projects
title: Supervise and execute project runs
description: Queue, supervise, verify, and reconcile Project Manager Automated CTO runs, fleet hygiene, and empirical learnings.
timestamp: "2026-12-29T07:05:00Z"
intents: [run project work, supervise project runs, execute recommendations, cto status, fleet worktree hygiene, cto learnings, stop coordinating projects]
surfaces: [page]
sizes: [wide]
operations: [run, runs, execute, cto-status, hygiene, learnings, verify, reconcile, stop]
---

<section aria-labelledby="project-manager-run-heading">
  <h2 id="project-manager-run-heading">Supervise and execute project runs</h2>
  <p>Queue a planned task or recommendation under Project Manager Automated CTO supervision, inspect O(1) CTO status, or run Code Quality verification gates.</p>
  <pre><code>present project-manager cto-status --json
present project-manager execute --id &lt;recId&gt;
present project-manager runs supervise --json</code></pre>
</section>
