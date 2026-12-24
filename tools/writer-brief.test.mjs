// node --test tools/writer-brief.test.mjs — задание автору и квота (tools/lib/writer-brief.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parsePolicy, preCheck, postCheck } from './lib/agent-gate.mjs';
import { rescueTasks, WINDOW } from './lib/agent-plan.mjs';
import { helpCenterApiUrl } from './lib/verify-numbers.mjs';
import { buildMessages } from './lib/check-travelpayouts.mjs';
import { weeklyMin, mondayOf, jstToday, quotaState, pickBrief, quotaStarved, affiliateShortage, finalizeQueue, checkBrief, renderBrief } from './lib/writer-brief.mjs';

const policy = parsePolicy(fs.readFileSync(new URL('../content/policy.yaml', import.meta.url), 'utf8'));
const TA = 'travel_affiliate', TG = 'travel_general';
const topic = (keyword, kind, score = 8, over = {}) => ({ keyword, kind, score, status: 'proposed', topic: keyword, ...over });
const published = (slug, kind) => ({ keyword: `kw-${slug}`, kind, status: 'published', published_slug: slug });
const article = (slug, date, over = {}) => ({ slug, keyword: `kw-${slug}`, updated_at: date, update_log: [{ date }], ...over });
const MON = '2027-01-11', FRI = '2027-01-15';

test('policy: steps, mode and stock are parsed; no block means no quota', () => {
  assert.deepEqual(policy.affiliate_quota, { mode: 'hard', stock: 4, steps: [{ from: '2026-12-28', min: 2 }, { from: '2027-02-01', min: 1 }] });
  assert.equal(weeklyMin(parsePolicy('paused: false\n'), MON), 0);
  assert.equal(policy.discover_backlog_cap, 7, 'neighbouring settings still parse');
});

test('weekly minimum switches at the boundaries', () => {
  for (const [date, min] of [['2026-12-23', 0], ['2026-12-27', 0], ['2026-12-28', 2], ['2027-01-31', 2], ['2027-02-01', 1], ['2027-06-10', 1]]) {
    assert.equal(weeklyMin(policy, date), min, date);
  }
  assert.equal(mondayOf('2027-01-03'), '2026-12-28', 'a week may span the new year');
  assert.equal(jstToday(new Date('2027-01-31T16:00:00Z')), '2027-02-01', 'JST, not UTC');
});

test('only travel_affiliate articles that went live this week count', () => {
  const queue = [published('a', TA), published('b', TG), published('old', TA), published('sched', TA), published('next', TA), { keyword: 'untagged', status: 'published', published_slug: 'u' }];
  const articles = [article('a', '2027-01-12'), article('b', '2027-01-12'), article('old', '2027-01-08'), article('u', '2027-01-12'),
    article('sched', '2027-01-08', { publish_at: '2027-01-13' }), article('next', '2027-01-15', { publish_at: '2027-01-18' })];
  const q = quotaState({ policy, articles, queue, date: '2027-01-14' });
  assert.deepEqual(q.done, ['a', 'sched']);
  assert.equal(q.remaining, 0);
  assert.equal(quotaState({ policy, articles, queue, date: '2027-01-18' }).remaining, 1, 'a scheduled article counts in the week it goes live');
});

test('brief: affiliate topics first while the quota is open, best score otherwise', () => {
  const queue = [topic('general', TG, 10), topic('aff-low', TA, 7), topic('aff-high', TA, 9), topic('(next)', TA, 10)];
  const open = pickBrief({ policy, queue, articles: [], date: MON });
  assert.deepEqual([open.primary.keyword, open.reserve.keyword], ['aff-high', 'aff-low']);
  const done = { queue: [...queue, published('x', TA), published('y', TA)], articles: [article('x', MON), article('y', MON)] };
  assert.equal(pickBrief({ policy, ...done, date: MON }).primary.keyword, 'general');
  assert.equal(pickBrief({ policy, queue, articles: [], date: '2026-12-23' }).primary.keyword, 'general', 'before the start date there is no quota');
  const human = [...queue, topic('human', TG, undefined, { status: 'ready' })];
  assert.equal(pickBrief({ policy, queue: human, articles: [], date: '2026-12-23' }).primary.keyword, 'human', 'approved by a person beats the score');
});

test('brief: skips topics that already have an article; empty and single-topic queues', () => {
  const queue = [topic('kw-a', TA, 9), topic('b', TA, 7)];
  const brief = pickBrief({ policy, queue, articles: [article('a', '2026-11-01')], date: MON });
  assert.equal(brief.primary.keyword, 'b');
  assert.equal(brief.reserve, null);
  assert.doesNotMatch(renderBrief(brief), /Запасная/);
  assert.equal(renderBrief(pickBrief({ policy, queue: [], articles: [], date: MON })), '');
});

test('the prompt carries exactly one topic and one reserve', () => {
  const queue = [topic('first', TA, 9, { reader: 'R1', outcome: 'O1' }), topic('second', TA, 8), topic('third', TG, 7)];
  const text = renderBrief(pickBrief({ policy, queue, articles: [], date: MON }));
  assert.match(text, /first/); assert.match(text, /R1/); assert.match(text, /O1/); assert.match(text, /second/);
  assert.doesNotMatch(text, /third/);
});

test('discover: a shortage of affiliate topics overrides the backlog cap', () => {
  const full = Array.from({ length: 9 }, (_, i) => topic(`g${i}`, TG));
  const short = (queue, date) => affiliateShortage({ policy, queue, articles: [], date });
  assert.equal(short(full, MON), 4);
  assert.equal(short([...full, topic('t', TA)], MON), 3);
  assert.equal(short(full, '2026-12-23'), 4, 'stock is built the week before the quota starts');
  assert.equal(short(full, '2026-12-10'), 0);
  const pre = (affiliateShortage) => preCheck({ task: 'discover', policy, articles: [], queue: full, affiliateShortage }).run;
  assert.equal(pre(0), false);
  assert.equal(pre(4), true);
});

test('plan: a starved quota adds discover in the first hour and keeps the writer', () => {
  assert.equal(quotaStarved({ policy, queue: [topic('g', TG)], articles: [], date: MON }), true);
  assert.equal(quotaStarved({ policy, queue: [topic('t', TA)], articles: [], date: MON }), false);
  const ctx = { writable: 3, discoveryEnabled: true, quotaStarved: true };
  assert.deepEqual(rescueTasks([], { ...ctx, hour: WINDOW.from }), ['discover']);
  assert.deepEqual(rescueTasks(['writer'], { ...ctx, hour: 13 }), ['writer']);
});

test('finalize: code links the article to its topic and protects kind', () => {
  const baseQueue = [topic('p', TA, 9), topic('r', TG, 8)];
  const brief = pickBrief({ policy, queue: baseQueue, articles: [], date: MON });
  const run = (newQueue, art = { slug: 's', keyword: 'reworded' }) => finalizeQueue({ brief, baseQueue, newQueue, article: art });
  assert.deepEqual(run(structuredClone(baseQueue))[0], { ...baseQueue[0], status: 'published', published_slug: 's' }, 'the writer forgot the queue');
  assert.equal(run([{ ...baseQueue[0], status: 'published' }, baseQueue[1]])[0].published_slug, 's', 'the writer forgot the slug');
  const held = run([{ ...baseQueue[0], status: 'held', reason: 'x' }, baseQueue[1]]);
  assert.equal(held[0].status, 'held');
  assert.equal(held[1].published_slug, 's', 'the reserve was used');
  assert.equal(run([baseQueue[0], { ...baseQueue[1], kind: TA, status: 'published' }])[1].kind, TG, 'the writer cannot retag');
  const untagged = [{ keyword: 'u', status: 'proposed', score: 9 }];
  assert.equal('kind' in finalizeQueue({ brief, baseQueue: untagged, newQueue: [{ ...untagged[0], kind: TA, status: 'published' }], article: { slug: 's' } })[0], false);
});

test('check: off-brief articles hold; Friday quota holds only in hard mode', () => {
  const baseQueue = [topic('g1', TG, 9), topic('g2', TG, 8), topic('g3', TG, 7)];
  const check = (keyword, date, mode, queue = baseQueue) => checkBrief({
    brief: pickBrief({ policy, queue, articles: [], date }), baseQueue: queue, mode, slug: 's',
    newQueue: queue.map((q) => (q.keyword === keyword ? { ...q, status: 'published', published_slug: 's' } : q)),
  });
  assert.equal(check('g1', MON).holds.length, 0);
  assert.equal(check('g1', MON).notes.length, 1, 'behind the quota early in the week is only a note');
  assert.equal(check('g2', MON).holds.length, 0, 'the reserve is allowed');
  assert.match(check('g3', MON).holds.join(), /не из задания/);
  assert.match(check('none', MON).holds.join(), /не связана/);
  assert.match(check('g1', FRI).holds.join(), /последний слот/);
  assert.equal(check('g1', FRI, 'soft').holds.length, 0);
  assert.equal(check('t', FRI, 'hard', [topic('t', TA)]).holds.length, 0, 'an affiliate article always passes');
  assert.equal(check('g1', '2026-12-25').holds.length, 0, 'no quota before the start date');
});

test('gate: brief findings hold, notes do not', () => {
  const base = [article('x', '2026-11-01')];
  const run = (briefCheck) => postCheck({ task: 'writer', policy, baseArticles: base, newArticles: [...base, article('s', MON, { sources: ['jao25'] })],
    changedFiles: ['content/articles/new.json'], validatorOk: true, report: {}, briefCheck, now: new Date(`${MON}T03:00:00Z`) });
  assert.equal(run({ holds: [], notes: ['n'] }).decision, 'merge');
  assert.equal(run({ holds: ['h'], notes: [] }).decision, 'hold');
});

test('Help Center links are read through the public API', () => {
  assert.equal(helpCenterApiUrl('https://support.travelpayouts.com/hc/en-us/articles/21844777943058-What-is-Travelpayouts-Drive'),
    'https://support.travelpayouts.com/api/v2/help_center/en-us/articles/21844777943058.json');
  assert.equal(helpCenterApiUrl('https://support.travelpayouts.com/hc/en-us'), null);
  assert.equal(helpCenterApiUrl('https://evil.example/hc/en-us/articles/1'), null);
  const [system] = buildMessages([], { rulesText: 'x' });
  assert.match(system.content, /Help Center/);
  assert.match(system.content, /whatever the source/);
});
