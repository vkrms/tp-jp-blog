// node --test tools/*.test.mjs — память об отклонённых темах (tools/lib/dropped-topics.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DROPPED, rememberDropped, droppedSection } from './lib/dropped-topics.mjs';
import { protectQueue } from './lib/protect-queue.mjs';
import { toDrop } from './lib/check-plans.mjs';

test('dropped topics are kept with a reason; a repeat replaces the old entry; the list is capped', () => {
  let file = rememberDropped({ queue: [], blocked_topics: ['b'] }, [{ keyword: 'a', topic: 'A', reason: 'r1' }], '2026-12-24');
  file = rememberDropped(file, [{ keyword: 'a', topic: 'A', reason: 'r2' }], '2026-12-25');
  assert.deepEqual(file.dropped_topics, [{ keyword: 'a', topic: 'A', reason: 'r2', date: '2026-12-25' }]);
  assert.deepEqual(file.blocked_topics, ['b']);
  assert.equal(rememberDropped(file, [], '2026-12-26'), file);
  const many = Array.from({ length: MAX_DROPPED + 5 }, (_, i) => ({ keyword: `k${i}`, reason: 'r' }));
  const capped = rememberDropped(file, many, '2026-12-26').dropped_topics;
  assert.equal(capped.length, MAX_DROPPED);
  assert.equal(capped.at(-1).keyword, `k${MAX_DROPPED + 4}`);
});

test('discover sees every dropped topic with its reason', () => {
  assert.equal(droppedSection({ queue: [] }), '');
  const text = droppedSection({ dropped_topics: [{ keyword: 'a', topic: 'A', reason: 'повторяет x' }] });
  assert.match(text, /- a \(A\) — повторяет x/);
});

test('the plan check passes on why the topic was dropped', () => {
  const [d] = toDrop([{ keyword: 'a', topic: 'A' }], [{ keyword: 'a', problem: 'excluded', evidence: '単価別', reason: 'Sorts programs by payout.' }], []);
  assert.equal(d.topic, 'A');
  assert.match(d.reason, /単価別.*Sorts programs by payout/);
});

test('agents cannot edit or invent dropped_topics', () => {
  const list = [{ keyword: 'a', reason: 'r' }];
  assert.deepEqual(protectQueue({ queue: [], dropped_topics: list }, { queue: [] }, 'discover').dropped_topics, list);
  assert.ok(!('dropped_topics' in protectQueue({ queue: [] }, { queue: [], dropped_topics: list }, 'discover')));
});

test('proposals that discover put into a code-owned list are moved to the queue', () => {
  const base = { queue: [{ keyword: 'old', status: 'idea' }], blocked_topics: [{ topic: 'x' }], dropped_topics: [{ keyword: 'd', topic: 'D', reason: 'r', date: '2026-12-24' }] };
  const row = { keyword: 'new', topic: 'N', status: 'proposed', sources_planned: ['tpblog'] };
  for (const list of ['blocked_topics', 'dropped_topics']) {
    const next = { ...base, [list]: [...base[list], row, { keyword: 'fake', topic: 'F', reason: 'made up' }] };
    const out = protectQueue(base, next, 'discover');
    assert.deepEqual(out.queue.map((q) => q.keyword), ['old', 'new']);
    assert.deepEqual(out[list], base[list]);
    assert.deepEqual(protectQueue(base, next, 'updater').queue, base.queue);
  }
});
