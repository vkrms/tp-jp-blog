import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { newPlans, openPlans, toDrop, affiliateRule, buildMessages, parseFindings } from './lib/check-plans.mjs';
import { protectQueue } from './lib/protect-queue.mjs';
import { needsDeploy, smokeTargets } from './lib/deploy-state.mjs';
import { recentArticles, hideArticle, HIDDEN } from './lib/audit.mjs';

const base = { blocked_topics: ['税'], queue: [{ keyword: 'a', status: 'idea', kind: 'travel_general' }, { keyword: 'b', status: 'held' }] };

test('plans: only new rows are checked; excluded topics and unknown sources are dropped, doubts are not', () => {
  const next = [...base.queue, { keyword: 'c', status: 'proposed', sources_planned: ['x'] }, { keyword: 'd', status: 'idea' }, { keyword: 'e', status: 'idea' }];
  const plans = newPlans(base.queue, next);
  assert.deepEqual(plans.map((p) => p.keyword), ['c', 'd', 'e']);
  assert.deepEqual(openPlans(base.queue).map((p) => p.keyword), ['a']);
  const dropped = toDrop(plans, [{ keyword: 'd', problem: 'excluded', evidence: '報酬' }, { keyword: 'e', problem: 'sources' }], [{ id: 'y' }]);
  assert.deepEqual(dropped.map((d) => d.keyword), ['c', 'd']);
});

test('queue: agents cannot change protected fields or delete rows', () => {
  const bad = { blocked_topics: ['broken'], queue: [{ keyword: 'a', status: 'ready', kind: 'travel_affiliate' }, { keyword: 'n', status: 'ready' }] };
  const out = protectQueue(base, bad, 'discover');
  assert.deepEqual(out.blocked_topics, ['税']);
  assert.deepEqual(out.queue, [base.queue[0], { keyword: 'n', status: 'proposed' }, base.queue[1]]);
  const written = protectQueue(base, { queue: [{ keyword: 'a', status: 'published', published_slug: 's', kind: 'travel_affiliate' }, base.queue[1]] }, 'writer');
  assert.deepEqual(written.queue[0], { keyword: 'a', status: 'published', published_slug: 's', kind: 'travel_general' });
});

test('deploy is retried only when the live commit lacks the last site commit', () => {
  const ctx = { liveSha: 'l', siteSha: 's', running: false };
  assert.equal(needsDeploy({ ...ctx, includes: () => true }), false);
  assert.equal(needsDeploy({ ...ctx, includes: () => false }), true);
  assert.equal(needsDeploy({ ...ctx, includes: () => false, running: true }), false);
  const arts = [{ slug: 'old', updated_at: '2026-01-01' }, { slug: 'new', updated_at: '2026-12-01' }, { slug: 'later', updated_at: '2026-12-02', publish_at: HIDDEN }];
  assert.deepEqual(smokeTargets(arts, '2026-12-24', 'https://x'), ['https://x/sitemap.xml', 'https://x/articles/new/']);
});

test('audit: hides only the article and the links to it', () => {
  const arts = [{ slug: 'x', updated_at: '2026-12-24' }, { slug: 'y', updated_at: '2026-11-01', related: ['x', 'z'], faq: [['[これ](/articles/x/)', '[this](/articles/x/en/)']] }];
  assert.deepEqual(recentArticles(arts, '2026-12-24').map((a) => a.slug), ['x']);
  const [x, y] = hideArticle(arts, 'x');
  assert.equal(x.publish_at, HIDDEN);
  assert.deepEqual(y.related, ['z']);
  assert.deepEqual(y.faq, [['これ', 'this']]);
});

test('plans: the checker gets the affiliate definition from agents/rules.md and nothing after it', () => {
  const rule = affiliateRule(fs.readFileSync(new URL('../agents/rules.md', import.meta.url), 'utf8'));
  assert.match(rule, /анализ кликов и броней/);
  assert.doesNotMatch(rule, /## Спорное/);
  assert.ok(buildMessages({ keyword: 'k' }, { topics: ['t'] }, [], rule)[0].content.includes(rule));
  assert.throws(() => affiliateRule('# нет раздела'));
});

test('plans: only a listed forbidden item counts as excluded; doubts never drop a topic', () => {
  const found = parseFindings('{"forbidden":[{"evidence":"報酬率","code":"commission"}],"doubts":[{"problem":"unclear","reason":"r"}]}', 'a');
  assert.deepEqual(toDrop([{ keyword: 'a' }], found, []).map((d) => d.keyword), ['a']);
  assert.deepEqual(toDrop([{ keyword: 'a' }], found.slice(1), []), []);
  assert.deepEqual(parseFindings('{"forbidden":[],"doubts":[]}', 'a'), []);
  assert.throws(() => parseFindings('{"forbidden":[{"code":"product comparison"}]}', 'a'));
});
