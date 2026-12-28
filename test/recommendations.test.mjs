import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecommendations, analyzeCalendarWindow } from '../recommendations.mjs';

test('analyzeCalendarWindow detects Jobs vs Home calendar conflicts and computes open window', () => {
  const now = Date.parse('2026-12-26T16:00:00.000Z');
  const events = [
    { source: 'jobs-calendar', title: 'Direct Sales Follow-up', startMs: Date.parse('2026-12-26T17:00:00.000Z'), endMs: Date.parse('2026-12-26T18:00:00.000Z'), start: '2026-12-26T17:00:00.000Z', end: '2026-12-26T18:00:00.000Z' },
    { source: 'home-calendar', title: 'Family Dinner', startMs: Date.parse('2026-12-26T17:30:00.000Z'), endMs: Date.parse('2026-12-26T18:30:00.000Z'), start: '2026-12-26T17:30:00.000Z', end: '2026-12-26T18:30:00.000Z' },
  ];
  const windowInfo = analyzeCalendarWindow(events, { now });
  assert.deepEqual(windowInfo.sources, ['jobs-calendar', 'home-calendar']);
  assert.equal(windowInfo.openWindowMinutes, 60);
  assert.equal(windowInfo.conflicts.length, 1);
  assert.equal(windowInfo.conflicts[0].jobsEvent, 'Direct Sales Follow-up');
  assert.equal(windowInfo.conflicts[0].homeEvent, 'Family Dinner');
});

test('buildRecommendations ranks Present-first, excludes code reviews/status dumps, and surfaces awaiting-human runs first', () => {
  const portfolio = {
    repositories: [
      {
        name: 'portfolio-site',
        path: '/repos/portfolio-site',
        projects: [{
          name: 'JSN',
          lane: 'in-progress',
          state: 'ready',
          issue: null,
          tasks: { percent: 50, pending: 4, next: '**JSN-01:** Add lead reply webhook' },
        }],
      },
      {
        name: 'total-recall',
        path: '/repos/total-recall',
        projects: [{
          name: 'PRESENT_LAUNCH',
          lane: 'in-progress',
          state: 'ready',
          issue: null,
          tasks: { percent: 80, pending: 2, next: '**PL-01:** Deploy Present Core launch build' },
        }],
      },
      {
        name: 'tr-plugin-vibebrain-remote',
        path: '/repos/tr-plugin-vibebrain-remote',
        projects: [{
          name: 'PRESENT_HOME',
          lane: 'in-progress',
          state: 'ready',
          issue: null,
          tasks: { percent: 75, pending: 3, next: '**PH-CTRL-01:** Ship empty-default Present Home control panel' },
        }],
      },
      {
        name: 'ssss',
        path: '/repos/ssss',
        projects: [{
          name: 'SSSS_CORE',
          lane: 'in-progress',
          state: 'ready',
          issue: null,
          tasks: { percent: 90, pending: 1, next: 'Perform human review and status update for PR #12' },
        }],
      },
    ],
  };

  const out = buildRecommendations(portfolio, {
    now: Date.parse('2026-12-26T16:00:00.000Z'),
    injectedEvents: [
      { source: 'jobs-calendar', title: 'Client Call', start: '2026-12-26T17:00:00.000Z', end: '2026-12-26T17:30:00.000Z' },
    ],
    awaitingHumanRuns: [
      { runId: 'pmr-1234', repo: 'total-recall', project: 'PRESENT_LAUNCH', objective: 'Approve DNS cutover', humanReason: 'Requires domain confirmation' },
    ],
  });

  assert.equal(out.ok, true);
  assert.equal(out.recommendations[0].kind, 'human-intervention');
  assert.equal(out.recommendations[1].repo, 'total-recall');
  assert.equal(out.recommendations[2].repo, 'tr-plugin-vibebrain-remote');
  assert.equal(out.recommendations.some(r => r.repo === 'ssss'), false, 'code/human review noise must be excluded');
});
