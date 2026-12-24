// node --test tools/   — проверки решений гейта (tools/lib/agent-gate.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadArticles } from './lib/articles.mjs';
import { parsePolicy, preCheck, postCheck, writableTopics, firstPublished, publishedLastWeek } from './lib/agent-gate.mjs';

const real = loadArticles();
const policy = parsePolicy(fs.readFileSync(new URL('../content/policy.yaml', import.meta.url), 'utf8'));
const NOW = new Date('2026-11-26T12:00:00Z');
const clone = (x) => structuredClone(x);
const okReport = { title: 't', needs_human: false, injection_suspected: false };
const run = (over) => postCheck({ task: 'updater', policy, baseArticles: real, newArticles: real, changedFiles: ['content/articles/ai-seo.json'],
  validatorOk: true, report: okReport, now: NOW, ...over });
const article = (slug, date) => ({ ...clone(real.find((a) => a.slug === 'what-is-affiliate')), slug, updated_at: date, update_log: [{ date, public: { ja: '初版を公開', en: 'First published' } }] });
// Weekly-cap tests need a baseline with a KNOWN number of articles published in the 7 days before NOW — the real
// corpus keeps growing (every merge adds another dated article) and would otherwise silently eat into the cap.
// Real articles published well before that window make a safe, stable base for those specific assertions.
// `firstPublished` comes from the library (the earliest update_log row), so the baseline also survives
// update_log rows that end up in the wrong order.
const stable = real.filter((a) => firstPublished(a) < '2026-11-20');

test('policy.yaml is parsed', () => {
  assert.equal(policy.publish_mode, 'auto');
  assert.equal(policy.paused, false);
  assert.equal(policy.max_new_articles_per_week, 6);
  assert.equal(policy.max_changed_articles_per_run, 10);
  assert.equal(policy.topic_discovery, /topic_discovery:[^\n]*\n\s+enabled:\s*true/.test(fs.readFileSync(new URL('../content/policy.yaml', import.meta.url), 'utf8')));
  assert.equal(parsePolicy('topic_discovery:   # c\n  enabled: true\n').topic_discovery, true);
  assert.equal(parsePolicy('topic_discovery:\n  enabled: false  # off\n').topic_discovery, false);
  assert.equal(parsePolicy('garbage').paused, true, 'unreadable policy means paused');
});

test('firstPublished is the earliest update_log date, whatever the order in the file', () => {
  assert.equal(firstPublished(article('a', '2026-11-09')), '2026-11-09');
  // 2026-12-05: the updater prepended its entry, which made five 11-09 articles look "new" and blocked the writer.
  const prepended = {
    ...article('old', '2026-11-09'),
    update_log: [
      { date: '2026-12-05', public: { ja: '出典リンクを追加', en: 'Added source links' } },
      { date: '2026-11-09', public: { ja: '初版を公開', en: 'First published' } },
    ],
  };
  assert.equal(firstPublished(prepended), '2026-11-09');
  assert.equal(publishedLastWeek([prepended], new Date('2026-12-07T12:00:00Z')).length, 0, 'an old article stays old');
});

test('pre-check: pause and weekly limit', () => {
  assert.equal(preCheck({ task: 'updater', policy, articles: real, now: NOW }).run, true);
  assert.equal(preCheck({ task: 'writer', policy: { ...policy, paused: true }, articles: real, now: NOW }).run, false);
  // At the cap the writer stops; the number comes from policy.yaml, not from this test.
  const atCap = [...stable, ...Array.from({ length: policy.max_new_articles_per_week }, (_, i) => article(`n${i}`, '2026-11-25'))];
  assert.equal(preCheck({ task: 'writer', policy, articles: atCap, now: NOW }).run, false);
  assert.equal(preCheck({ task: 'updater', policy, articles: atCap, now: NOW }).run, true, 'limit is for the writer only');
});

test('clean updater change merges', () => {
  const next = clone(real);
  next[0].sections[0].b.push({ p: ['追加', 'Added'] });
  assert.equal(run({ newArticles: next }).decision, 'merge');
});

test('no changes → empty', () => {
  assert.equal(run({ changedFiles: ['agent-out/report.json'] }).decision, 'empty');
});

test('forbidden files, validator errors and deleted articles are rejected', () => {
  assert.equal(run({ changedFiles: ['content/articles/ai-seo.json', '.github/workflows/deploy.yml'] }).decision, 'reject');
  assert.equal(run({ validatorOk: false }).decision, 'reject');
  assert.equal(run({ newArticles: real.slice(1) }).decision, 'reject');
  const renamed = clone(real); renamed[0].slug = 'renamed';
  assert.equal(run({ newArticles: renamed }).decision, 'reject');
});

test('a scheduled article (publish_at in the future) does not count toward the weekly cap', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const scheduled = { ...article('scheduled', '2026-12-10'), publish_at: '2026-12-10' };
  const liveOne = article('live', '2026-12-08');
  assert.deepEqual(publishedLastWeek([scheduled, liveOne], now).map((a) => a.slug), ['live']);
  assert.deepEqual(publishedLastWeek([scheduled], now), [], 'not published yet → not counted');
  assert.deepEqual(publishedLastWeek([scheduled], new Date('2026-12-10T12:00:00Z')).map((a) => a.slug), ['scheduled'], 'counts once its day arrives');
});

test('a catch-up run must use the requested publication date', () => {
  const a = article('catch-up', '2026-12-05'); // article() puts its date in update_log[0]
  const input = { task: 'writer', baseArticles: stable, newArticles: [...stable, a] };
  assert.equal(run({ ...input, publishDate: '2026-12-05' }).decision, 'merge');
  const wrong = run({ ...input, publishDate: '2026-12-06' });
  assert.equal(wrong.decision, 'hold');
  assert.match(wrong.reasons.join(' '), /2026-12-05.*2026-12-06/);
  // without a requested date nothing is enforced (normal daily run)
  assert.equal(run(input).decision, 'merge');
});

test('writer: one new article per run, weekly cap holds', () => {
  const one = [...stable, article('new-one', '2026-11-26')];
  assert.equal(run({ task: 'writer', baseArticles: stable, newArticles: one }).decision, 'merge');
  const two = [...one, article('new-two', '2026-11-26')];
  assert.equal(run({ task: 'writer', baseArticles: stable, newArticles: two }).decision, 'reject');
  const base = [...stable, article('a', '2026-11-23'), article('b', '2026-11-24')];
  assert.equal(run({ task: 'writer', baseArticles: base, newArticles: [...base, article('c', '2026-11-26')] }).decision, 'merge');

  // The cap is inclusive; only exceeding it holds. `cap` comes from policy.yaml.
  const cap = policy.max_new_articles_per_week;
  const recent = (n) => Array.from({ length: n }, (_, i) => article(`r${i}`, '2026-11-24'));
  const atCap = [...stable, ...recent(cap - 1)];
  assert.equal(run({ task: 'writer', baseArticles: atCap, newArticles: [...atCap, article('at-cap', '2026-11-26')] }).decision, 'merge');
  const overCap = [...stable, ...recent(cap)];
  assert.equal(run({ task: 'writer', baseArticles: overCap, newArticles: [...overCap, article('over-cap', '2026-11-26')] }).decision, 'hold');
});

test('writer run that added no article is rejected, not merged', () => {
  // 2026-12-14: the writer marked the topic published and added facts, but the article never reached
  // the articles (it wrote a python script it could not run). The gate merged it as if it were fine.
  const r = run({ task: 'writer', baseArticles: stable, newArticles: stable, changedFiles: ['content/facts.yaml', 'content/queue.json'] });
  assert.equal(r.decision, 'reject');
  assert.match(r.reasons.join(' '), /не создал новую статью/);
  // a writer run that adds an article and touches queue/facts is still fine
  const good = run({ task: 'writer', baseArticles: stable, newArticles: [...stable, article('ok-one', '2026-11-26')], changedFiles: ['content/articles/ai-seo.json', 'content/facts.yaml', 'content/queue.json'] });
  assert.equal(good.decision, 'merge');
});

test('updater and editor may not create articles', () => {
  assert.equal(run({ newArticles: [...real, article('x', '2026-11-26')] }).decision, 'reject');
  assert.equal(run({ task: 'editor', slug: 'ai-seo', newArticles: [...real, article('x', '2026-11-26')] }).decision, 'reject');
});

test('editor touching other articles holds', () => {
  const next = clone(real);
  const i = next.findIndex((a) => a.slug === 'ai-seo');
  next[i].eyebrow = ['新', 'New'];
  assert.equal(run({ task: 'editor', slug: 'ai-seo', newArticles: next }).decision, 'merge');
  next[0].eyebrow = ['新', 'New'];
  assert.equal(run({ task: 'editor', slug: 'ai-seo', newArticles: next }).decision, 'hold');
});

test('date freshening without an update_log line holds', () => {
  const next = clone(real);
  next[0].updated_at = '2026-11-26';
  assert.equal(run({ newArticles: next }).decision, 'hold');
  next[0].update_log.push({ date: '2026-11-26', public: { ja: '数字を更新', en: 'Figures updated' } });
  assert.equal(run({ newArticles: next }).decision, 'merge');
});

test('too many changed articles holds', () => {
  const next = clone(real).map((a) => ({ ...a, read_minutes: a.read_minutes + 1 }));
  assert.equal(run({ policy: { ...policy, max_changed_articles_per_run: 3 }, newArticles: next }).decision, 'hold');
});

test('report flags, missing report and review mode hold', () => {
  const next = clone(real); next[0].read_minutes += 1;
  assert.equal(run({ newArticles: next, report: null }).decision, 'hold');
  assert.equal(run({ newArticles: next, report: { ...okReport, needs_human: true, needs_human_reason: 'x' } }).decision, 'hold');
  assert.equal(run({ newArticles: next, report: { ...okReport, injection_suspected: true } }).decision, 'hold');
  assert.equal(run({ newArticles: next, policy: { ...policy, publish_mode: 'review' } }).decision, 'hold');
});

test('a Travelpayouts claim the fact-check flags holds; a clean one does not (tools/check-travelpayouts.mjs)', () => {
  const next = clone(real); next[0].read_minutes += 1;
  const flagged = { items: 1, findings: [{ slug: 'tp-new', evidence: 'Travelpayoutsは無料ブログでも使えます', reason: 'not among the approved facts' }] };
  assert.equal(run({ newArticles: next, tpCheck: flagged }).decision, 'hold');
  assert.equal(run({ newArticles: next, tpCheck: { items: 1, findings: [] } }).decision, 'merge');
  assert.equal(run({ newArticles: next, tpCheck: null }).decision, 'merge', 'no check run yet is not itself a hold reason');
});

test('a figure that does not match its source holds', () => {
  const next = clone(real); next[0].read_minutes += 1;
  const bad = { statements: 1, results: [{ status: 'mismatch', figure: '1,663,710', article_value: 1663710, source_value: 1663474, source_says: '166万3474人' }] };
  assert.equal(run({ newArticles: next, numberCheck: bad }).decision, 'hold');
  const falseAlarm = { statements: 1, results: [{ status: 'mismatch', figure: '3,912,500', article_value: 3912500, source_value: 3912500 }] };
  assert.equal(run({ newArticles: next, numberCheck: falseAlarm }).decision, 'merge');
});

test('excluded topics found by the meaning check hold', () => {
  const next = clone(real); next[0].read_minutes += 1;
  const found = { items: 2, findings: [{ slug: 'x', topic: 'law_ads', evidence: 'PR表示が義務', reason: 'labelling duty' }] };
  assert.equal(run({ newArticles: next, topicCheck: found }).decision, 'hold');
  assert.equal(run({ newArticles: next, topicCheck: { items: 2, findings: [] } }).decision, 'merge');
});

test('agent scratch files are ignored, modified tracked code still rejects', () => {
  const next = clone(real); next[0].read_minutes += 1;
  const r = run({ newArticles: next, changedFiles: ['content/articles/ai-seo.json', 'fix-quotes.py'], untrackedFiles: ['fix-quotes.py'] });
  assert.equal(r.decision, 'merge');
  assert.match(r.reasons.join(' '), /fix-quotes\.py/);
  assert.equal(run({ newArticles: next, changedFiles: ['content/articles/ai-seo.json', 'tools/validate.mjs'] }).decision, 'reject');
});

test('a new article without sources holds', () => {
  const a = article('no-src', '2026-11-26'); a.sources = [];
  assert.equal(run({ task: 'writer', newArticles: [...real, a] }).decision, 'hold');
});

test('writableTopics: ready/approved always; proposed/idea only when strong and auto_approve is on', () => {
  const min = policy.topic_min_score;
  const q = [
    { keyword: 'r', status: 'ready' },
    { keyword: 'a', status: 'approved' },
    { keyword: 'p', status: 'proposed', score: min },
    { keyword: 'i', status: 'idea', score: min + 1 },
    { keyword: 'p2', status: 'proposed', score: min - 1 },
    { keyword: 'nos', status: 'proposed' },
    { keyword: 'h', status: 'held', score: 10 },
    { keyword: 'pub', status: 'published', score: 10 },
  ];
  assert.deepEqual(writableTopics(q, policy).map((x) => x.keyword), ['r', 'a', 'p', 'i']);
  assert.deepEqual(writableTopics(q, { ...policy, topic_auto_approve: false }).map((x) => x.keyword), ['r', 'a'], 'auto_approve off → human approval required');
  assert.deepEqual(writableTopics(q, { ...policy, topic_discovery: false }).map((x) => x.keyword), ['r', 'a'], 'discovery off → no auto-approval');
});

test('writer is skipped (no model run) unless the queue has a writable topic', () => {
  const strong = (keyword, status) => ({ keyword, status, score: policy.topic_min_score });
  const weak = [{ keyword: 'a', status: 'proposed' }, { keyword: 'b', status: 'idea' }];
  assert.equal(preCheck({ task: 'writer', policy, articles: stable, queue: weak, now: NOW }).run, false, 'no score → not auto-approved');
  assert.equal(preCheck({ task: 'writer', policy, articles: stable, queue: [...weak, { keyword: 'c', status: 'ready' }], now: NOW }).run, true, 'ready is always writable');
  assert.equal(preCheck({ task: 'writer', policy, articles: stable, queue: [strong('d', 'proposed')], now: NOW }).run, true, 'a strong proposal needs no human');
  assert.equal(preCheck({ task: 'writer', policy, articles: stable, queue: [{ keyword: 'e', status: 'proposed', score: policy.topic_min_score - 1 }], now: NOW }).run, false, 'below min_score is not writable');
  assert.equal(preCheck({ task: 'updater', policy, articles: stable, queue: weak, now: NOW }).run, true, 'the topic gate is for the writer only');
});

test('slug "en" is reserved', () => {
  assert.equal(run({ task: 'writer', newArticles: [...real, article('en', '2026-11-26')] }).decision, 'reject');
});

test('discover: pre-check gated by topic_discovery flag and backlog cap', () => {
  const cap = policy.discover_backlog_cap;
  const on = { ...policy, topic_discovery: true };
  const off = { ...policy, topic_discovery: false };
  assert.equal(preCheck({ task: 'discover', policy: off, articles: stable, queue: [], now: NOW }).run, false);
  assert.equal(preCheck({ task: 'discover', policy: on, articles: stable, queue: [], now: NOW }).run, true);
  const below = Array.from({ length: cap - 1 }, (_, i) => ({ keyword: `k${i}`, status: 'proposed', score: 8 }));
  assert.equal(preCheck({ task: 'discover', policy: on, articles: stable, queue: below, now: NOW }).run, true, 'still under the cap');
  assert.equal(preCheck({ task: 'discover', policy: on, articles: stable, queue: [...below, { keyword: 'extra', status: 'idea', score: 8 }], now: NOW }).run, false, 'backlog cap counts ideas too');
  const placeholder = { keyword: '(next)', status: 'idea' };
  assert.equal(preCheck({ task: 'discover', policy: on, articles: stable, queue: [...below, placeholder], now: NOW }).run, true, 'the (next) placeholder does not take a backlog slot');
  const used = [{ keyword: 'x', status: 'published' }, { keyword: 'y', status: 'held' }];
  assert.equal(preCheck({ task: 'discover', policy: on, articles: stable, queue: [...below, ...used], now: NOW }).run, true, 'published/held do not count toward the cap');
});

test('discover: may only touch content/queue.json, and overlap findings hold', () => {
  const queueOnly = run({ task: 'discover', changedFiles: ['content/queue.json'] });
  assert.equal(queueOnly.decision, 'merge');
  const touchedArticles = run({ task: 'discover', changedFiles: ['content/queue.json', 'content/articles/ai-seo.json'] });
  assert.equal(touchedArticles.decision, 'reject');
  const overlapFree = run({ task: 'discover', changedFiles: ['content/queue.json'], overlapCheck: { items: 1, findings: [] } });
  assert.equal(overlapFree.decision, 'merge');
  const overlapFound = run({ task: 'discover', changedFiles: ['content/queue.json'],
    overlapCheck: { items: 1, findings: [{ keyword: 'x', existing_slug: 'travel-blog-affiliate', reason: 'same intent as an existing article' }] } });
  assert.equal(overlapFound.decision, 'hold');
});

test('new text quoting commission rates holds; rates already published do not', () => {
  const rates = { p: ['Agodaの報酬率は90%です。', 'The Agoda commission rate is 90%.'] };
  const withRates = [{ ...clone(real[0]), sections: [...real[0].sections, { h: ['a', 'a'], b: [rates] }] }, ...real.slice(1)];
  const res = run({ newArticles: withRates });
  assert.equal(res.decision, 'hold');
  assert.match(res.reasons.join(), /ставки комиссий/);
  const touched = clone(withRates);
  touched[0].sections[0].b.push({ p: ['追記。', 'Added.'] });
  assert.equal(run({ baseArticles: withRates, newArticles: touched }).decision, 'merge');
});

test('a changed list of blocked topics holds', () => {
  assert.equal(run({ blockedTopics: { before: ['税'], after: ['税'] } }).decision, 'merge');
  const res = run({ blockedTopics: { before: ['税'], after: ['祱'] } });
  assert.equal(res.decision, 'hold');
  assert.match(res.reasons.join(), /blocked_topics/);
});


test('article files: a new untracked article is allowed, anything else in the folder is rejected', () => {
  const next = [...real, article('ok-one', '2026-11-26')];
  const files = (f) => run({ task: 'writer', baseArticles: real, newArticles: next, changedFiles: [f], untrackedFiles: [f] });
  assert.doesNotMatch(files('content/articles/ok-one.json').reasons.join(' '), /запрещённый|временные/);
  for (const f of ['content/articles/draft.txt', 'content/articles/tmp/x.json']) {
    assert.equal(files(f).decision, 'reject');
    assert.match(files(f).reasons.join(' '), /запрещённый файл/);
  }
  assert.equal(run({ task: 'discover', changedFiles: ['content/articles/ai-seo.json'] }).decision, 'reject');
});
