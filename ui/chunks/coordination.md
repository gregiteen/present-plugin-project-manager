---
type: ui-chunk:chunk
plugin: project-manager
id: coordination
title: Cross-harness coordination & fleet awareness
description: Inspect live agent sessions, work claims, collisions, typed inbox messages, cross-repository dependencies, and Mesh fleet observations.
timestamp: "2026-12-27T19:15:00Z"
intents: [agent coordination, work claims, peer sessions, repository activity board, fleet observation]
surfaces: [page, right]
sizes: [regular, wide]
operations: [board, session, claim, msg, activity, deps, observe, observation, changes, fleet-observe, fleet-observation]
data:
  - board:/sessions
  - board:/claims
  - board:/collisions
---

<section aria-labelledby="project-manager-coord-heading">
  <h2 id="project-manager-coord-heading">Cross-harness coordination &amp; fleet awareness</h2>
  <p>Track live agent sessions, path claims, collision alerts, inbox messages, dependency notifications, and Mesh observations. Agent Chat in the Project Manager Home shows explicitly posted, repository-scoped workflow messages with a read-only watch and connection status.</p>
</section>
