---
type: ui-chunk:chunk
plugin: project-manager
id: living-docs
title: Lean living documents & task graph
description: Slice 5-document task context, inspect dependency-aware ready tasks, edit living specs, compact history, audit health, and initialize vault-backed suites.
timestamp: "2026-12-27T19:15:00Z"
intents: [task context, ready tasks, compact project docs, project doctor, log project action]
surfaces: [page, right]
sizes: [regular, wide]
operations: [context, ready, summary, doc, log, compact, doctor, init-vault, history, rename, edit-review, edit-review-ack]
data:
  - context:/targetTask
  - ready:/ready
  - doctor:/totals
---

<section aria-labelledby="project-manager-docs-heading">
  <h2 id="project-manager-docs-heading">Lean living documents &amp; task graph</h2>
  <p>Retrieve a ~1k-token 5-document task slice, inspect unblocked tasks, log verified progress, and archive finished sections into <code>history/</code>.</p>
</section>
