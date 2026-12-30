---
type: ui-chunk:chunk
plugin: project-manager
id: compute
title: Load-aware AIMD compute admission
description: Inspect active job, gate, test, and build compute slots, host CPU and memory headroom, and AIMD admission capacity in Project Manager Home.
timestamp: "2026-12-30T00:36:00Z"
intents: [compute slots, compute admission, host load headroom, gate concurrency, release compute slot]
surfaces: [page, right]
sizes: [regular, wide]
operations: [compute]
data:
  - compute:/node
  - compute:/nodeActiveCount
  - compute:/effectiveLimit
  - compute:/pressure
  - compute:/telemetry/loadPerCore
  - compute:/telemetry/memFreePct
---

<section aria-labelledby="project-manager-compute-heading">
  <h2 id="project-manager-compute-heading">Load-aware AIMD compute admission</h2>
  <p>Monitor active job, gate, test, and build compute slots and host CPU and memory headroom inside Project Manager Home.</p>
</section>
