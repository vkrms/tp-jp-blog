// node --test tools/*.test.mjs — пересечение тем, предложенных discover, с уже опубликованными статьями
// (tools/lib/check-topic-overlap.mjs), без сети.
import test from 'node:test';
import assert from 'node:assert/strict';
import { articleContext, newProposals, queuedContext, buildMessages, parseFindings, holdReasons, pruneDuplicates } from './lib/check-topic-overlap.mjs';

const art = (slug, keyword, title, answerFirst) => ({ slug, keyword, title: [title, title + ' (en)'], answer_first: [answerFirst, answerFirst + ' (en)'] });

test('articleContext strips markdown and keeps only the JA side', () => {
  const a = art('x', 'k', 'タイトル', '**重要**な話');
  assert.deepEqual(articleContext(a), { slug: 'x', keyword: 'k', title: 'タイトル', answer_first: '重要な話' });
});

test('only queue entries with a keyword unseen in the base queue are proposals', () => {
  const base = [{ keyword: 'a', status: 'proposed' }, { keyword: 'b', status: 'held' }];
  const next = [...base, { keyword: 'c', status: 'proposed', topic: 't', angle: 'ang' }];
  assert.deepEqual(newProposals(base, next), [{ keyword: 'c', status: 'proposed', topic: 't', angle: 'ang' }]);
  assert.deepEqual(newProposals(base, base), []);
});

test('queuedContext keeps open topics except the (next) placeholder', () => {
  const q = [
    { keyword: '(next)', status: 'idea' },
    { keyword: 'a', status: 'proposed' },
    { keyword: 'b', status: 'idea' },
    { keyword: 'c', status: 'published' },
    { keyword: 'd', status: 'ready' },
  ];
  assert.deepEqual(queuedContext(q).map((x) => x.keyword), ['a', 'b', 'd']);
});

test('overlap prompt also lists already queued topics and asks for the new keyword in "keyword"', () => {
  const [system, user] = buildMessages(
    [{ keyword: 'new kw', topic: 'new topic', angle: 'new angle' }],
    [articleContext(art('existing-slug', 'old kw', 'Old Title', 'Old answer'))],
    queuedContext([{ keyword: 'queued-kw', status: 'proposed', topic: 'queued topic', angle: 'queued angle' }, { keyword: '(next)', status: 'idea' }]),
  );
  assert.match(system.content, /queued:<keyword>/);
  assert.match(system.content, /NEW proposal keyword/);
  assert.match(user.content, /queued:queued-kw/);
  assert.doesNotMatch(user.content, /queued:\(next\)/);
});

test('the prompt lists existing articles and the new proposals, distinguishes intent not just subject', () => {
  const [system, user] = buildMessages(
    [{ keyword: 'new kw', topic: 'new topic', angle: 'new angle' }],
    [articleContext(art('existing-slug', 'old kw', 'Old Title', 'Old answer'))],
  );
  assert.match(system.content, /different angle.*different intent|different intent/i);
  assert.match(user.content, /existing-slug/);
  assert.match(user.content, /old kw/);
  assert.match(user.content, /new kw/);
});

test('findings are parsed and hold the PR; nothing found, no proposals, or no check does not', () => {
  const findings = parseFindings('```json\n{"findings":[{"keyword":"k","existing_slug":"s","reason":"same intent"}]}\n```');
  assert.equal(holdReasons({ items: 1, findings }).length, 1);
  assert.deepEqual(holdReasons({ items: 1, findings: [] }), []);
  assert.deepEqual(holdReasons({ items: 0 }), []);
  assert.deepEqual(holdReasons(null), []);
  assert.equal(holdReasons({ items: 1, error: 'timeout' }).length, 1, 'a failed check with new proposals holds');
});

test('one duplicate costs one proposal, not the whole batch', () => {
  const queue = [
    { keyword: 'keep-1', status: 'proposed', score: 9 },
    { keyword: 'dupe', status: 'proposed', score: 9 },
    { keyword: 'keep-2', status: 'idea', score: 8 },
    { keyword: 'published-one', status: 'published' },
    { keyword: 'held-one', status: 'held' },
  ];
  const findings = [{ keyword: 'dupe', existing_slug: 'start-guide', reason: 'same intent' }];
  const { dropped, kept } = pruneDuplicates(queue, findings);
  assert.deepEqual(dropped.map((q) => q.keyword), ['dupe']);
  assert.deepEqual(kept.map((q) => q.keyword), ['keep-1', 'keep-2', 'published-one', 'held-one']);
  // published/held rows are never pruned, even if a finding names their keyword
  const { dropped: d2 } = pruneDuplicates(queue, [{ keyword: 'published-one' }, { keyword: 'held-one' }]);
  assert.deepEqual(d2, []);
  // no findings → nothing changes
  assert.deepEqual(pruneDuplicates(queue, []).kept, queue);
  assert.deepEqual(pruneDuplicates(queue, null).kept, queue);
  // only new proposals may be dropped: a finding naming another queued topic must not remove it
  assert.deepEqual(pruneDuplicates(queue, [{ keyword: 'keep-2' }], ['dupe']).dropped, []);
  assert.deepEqual(pruneDuplicates(queue, [{ keyword: 'dupe' }], ['dupe']).dropped.map((q) => q.keyword), ['dupe']);
});
