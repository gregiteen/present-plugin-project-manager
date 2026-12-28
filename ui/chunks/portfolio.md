---
type: ui-chunk:chunk
plugin: project-manager
id: portfolio
title: Project portfolio & recommendations
description: Inspect documented project status, calendar-aware recommendations, holds, exclusions, and archives across registered repositories.
timestamp: "2026-12-27T19:15:00Z"
intents: [project status, project progress, project recommendations, project blockers]
surfaces: [page]
sizes: [wide]
operations: [status, plan, recommendations, workspace-hold, workspace-exclude, archive-legacy, auto-advance]
data:
  - status:/totals
  - plan:/next
  - recommendations:/topThree
panel: portfolio
---

<section aria-label="Project portfolio">
  <p>Review project progress, token budgets, calendar-aware Present-first recommendations, and workspace holds.</p>
</section>
