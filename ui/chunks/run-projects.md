---
type: ui-chunk:chunk
plugin: project-manager
id: run-projects
title: Supervise and execute project runs
description: Queue, supervise, verify, and reconcile Project Manager runs and orchestrated jobs.
timestamp: "2026-12-27T19:15:00Z"
intents: [run project work, supervise project runs, execute recommendations, stop coordinating projects]
surfaces: [page]
sizes: [wide]
operations: [run, runs, execute, verify, reconcile, stop]
---

<section aria-labelledby="project-manager-run-heading">
  <h2 id="project-manager-run-heading">Supervise and execute project runs</h2>
  <p>Queue a planned task or recommendation under Project Manager run supervision, or run Code Quality verification gates.</p>
  <pre><code>total-recall project-manager execute --id &lt;recId&gt;
total-recall project-manager runs supervise --json</code></pre>
</section>
