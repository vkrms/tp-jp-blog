// node --test tools/*.test.mjs — план запусков агентов (tools/lib/agent-plan.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { jstInfo, dayPlan, tasksFor, planDays, rescueTasks, TASKS, DAILY_TASKS, WORKDAY_ONLY, WINDOW } from './lib/agent-plan.mjs';

/** Date for a given JST date + hour (:30 so the hour is unambiguous). */
const jst = (date, hour) => new Date(`${date}T${String(hour).padStart(2, '0')}:30:00+09:00`);
/** All JST dates from `start` for `n` days. */
const dates = (start, n) => Array.from({ length: n }, (_, i) => {
  const at = new Date(new Date(`${start}T12:00:00+09:00`).getTime() + i * 86400_000);
  return at.toISOString().slice(0, 10);
});

test('JST date, ISO week and hour', () => {
  // 2026-11-26 00:30 UTC = 2026-11-26 09:30 JST, Thursday, ISO week 48
  assert.deepEqual(jstInfo(new Date('2026-11-26T00:30:00Z')), { date: '2026-11-26', isoYear: 2026, isoWeek: 48, isoDay: 4, hour: 9 });
  // Sunday 2026-11-29 16:00 UTC is already Monday 2026-11-30 in Japan (week 49)
  assert.deepEqual(jstInfo(new Date('2026-11-29T16:00:00Z')), { date: '2026-11-30', isoYear: 2026, isoWeek: 49, isoDay: 1, hour: 1 });
  // ISO year boundary: 2027-01-01 (Fri) belongs to 2026-W53
  assert.equal(jstInfo(new Date('2027-01-01T03:00:00Z')).isoWeek, 53);
});

test('every daily task gets a slot on workdays; the writer is workday-only', () => {
  for (const date of dates('2027-01-01', 365)) {
    for (const hour of [0, 9, 13, 21]) {
      const now = jst(date, hour);
      const { isoDay } = jstInfo(now);
      const plan = dayPlan(now);
      const expected = isoDay <= 5 ? DAILY_TASKS : DAILY_TASKS.filter((t) => !WORKDAY_ONLY.includes(t));
      assert.deepEqual(plan.map((s) => s.task), expected, `${date} (isoDay ${isoDay}): unexpected task set`);
      for (const s of plan) assert.ok(s.hour >= WINDOW.from && s.hour <= WINDOW.to, `${date}: ${s.task} hour ${s.hour} outside ${WINDOW.from}-${WINDOW.to}`);
      assert.equal(new Set(plan.map((s) => s.hour)).size, plan.length, `${date}: two tasks share an hour`);
    }
  }
});

test('the writer runs on workdays only: five slots per week, none on weekends', () => {
  for (const date of dates('2027-01-01', 365)) {
    const now = jst(date, 12);
    const { isoDay } = jstInfo(now);
    const hasWriter = dayPlan(now).some((s) => s.task === 'writer');
    assert.equal(hasWriter, isoDay <= 5, `${date} (isoDay ${isoDay}): writer slot should exist only Mon–Fri`);
  }
  // a full Monday–Sunday week has exactly five writer slots (2026-12-07 is a Monday)
  const week = dates('2026-12-07', 7);
  assert.equal(jstInfo(jst(week[0], 12)).isoDay, 1);
  assert.equal(week.filter((d) => dayPlan(jst(d, 12)).some((s) => s.task === 'writer')).length, 5);
});

test('the plan is per day, not per week: writer hours vary day to day', () => {
  const hours = new Set(dates('2027-01-01', 60)
    .filter((d) => jstInfo(jst(d, 12)).isoDay <= 5) // слот writer'а есть только в рабочие дни
    .map((d) => dayPlan(jst(d, 12)).find((s) => s.task === 'writer').hour));
  assert.ok(hours.size >= 5, `writer used only ${hours.size} distinct hours in 60 days: ${[...hours]}`);
});

test('discover runs every day too — the queue refills without a human', () => {
  for (const date of dates('2027-01-01', 60)) {
    assert.ok(dayPlan(jst(date, 12)).some((s) => s.task === 'discover'), `${date}: no discover slot`);
  }
});

test('deterministic per date and salt; a different salt reshuffles', () => {
  const day = jst('2027-03-10', 12);
  assert.deepEqual(dayPlan(day), dayPlan(day));
  const differs = dates('2027-01-01', 30).some((d) => JSON.stringify(dayPlan(jst(d, 12))) !== JSON.stringify(dayPlan(jst(d, 12), 'other')));
  assert.ok(differs, 'a different salt reshuffles the plan');
});

test('tasksFor returns only the tasks whose hour is now — including weekends', () => {
  // Anchor from the CLI preview: 2026-12-02 is writer 13:00, updater 10:00.
  assert.deepEqual(tasksFor(jst('2026-12-02', 10)), ['updater']);
  assert.deepEqual(tasksFor(jst('2026-12-02', 13)), ['writer']);
  assert.deepEqual(tasksFor(jst('2026-12-02', 12)), []);
  // Saturday 2026-12-05: no writer (workdays only), but updater and discover still run.
  assert.deepEqual(dayPlan(jst('2026-12-05', 12)).map((s) => s.task), ['updater', 'discover']);
});

test('a known day (regression anchor): 2026-12-08 is writer 16:00, updater 17:00, discover 12:00', () => {
  assert.deepEqual(dayPlan(jst('2026-12-08', 12)), [
    { task: 'writer', hour: 16 },
    { task: 'updater', hour: 17 },
    { task: 'discover', hour: 12 },
  ]);
});

test('empty queue: discover stands in for the writer', () => {
  const ctx = { writable: 0, discoveryEnabled: true };
  // the writer's own hour → discover replaces it (the writer would skip itself at pre-check anyway)
  assert.deepEqual(rescueTasks(['writer'], { ...ctx, hour: 13 }), ['discover']);
  // first hour of the window → discover runs even with nothing else due, so a topic can exist by the writer's slot
  assert.deepEqual(rescueTasks([], { ...ctx, hour: WINDOW.from }), ['discover']);
  // a middle hour with no writer slot → nothing extra
  assert.deepEqual(rescueTasks([], { ...ctx, hour: 12 }), []);
  assert.deepEqual(rescueTasks(['updater'], { ...ctx, hour: 12 }), ['updater']);
  // never duplicates the regular discover slot
  assert.deepEqual(rescueTasks(['discover'], { ...ctx, hour: WINDOW.from }), ['discover']);
  // topics available → the plan is untouched
  assert.deepEqual(rescueTasks(['writer'], { writable: 3, discoveryEnabled: true, hour: 13 }), ['writer']);
  // discovery disabled → the writer is dropped (it would no-op) and nothing is added
  assert.deepEqual(rescueTasks(['writer'], { writable: 0, discoveryEnabled: false, hour: 13 }), []);
  assert.deepEqual(rescueTasks(['updater'], { writable: 0, discoveryEnabled: false, hour: 13 }), ['updater']);
});

test('planDays returns consecutive days from today, with the same plan dayPlan gives', () => {
  const now = jst('2026-12-02', 15);
  const days = planDays(14, now);
  assert.equal(days.length, 14);
  assert.equal(days[0].date, '2026-12-02');
  assert.equal(days[13].date, '2026-12-15');
  for (const d of days) assert.deepEqual(d.plan, dayPlan(jst(d.date, 12)));
  for (const task of TASKS) assert.ok(days.some((d) => d.plan.some((s) => s.task === task)), `no ${task} in 14 days`);
});
