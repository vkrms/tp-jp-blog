import test from 'node:test';
import assert from 'node:assert/strict';
import { claimItems, quoteOnPage, safeReplacement, inventedQuote, judge, applyRepairs, tooMuchCut, holdReasons, splitSentences } from './lib/check-claims.mjs';

const URL1 = 'https://www.japan-affiliate.org/news/survey2025/';
const pages = [{ url: URL1, text: '月3万円以上のアフィリエイト収入があるアフィリエイトサイト運営者は全体の12.4％' }];
const art = () => ({
  slug: 'a', title: { ja: 'タイトル', en: 'Title' }, answer_first: { ja: '答え。', en: 'Answer.' },
  sections: [{ h: ['見出し', 'Heading'], b: [
    { p: [`[JAO調査](${URL1})によると、稼ぐブロガーは12.4%です。優先順位が重要です。`, 'Priorities matter.'] },
    { point: [['ポイント', 'Point'], ['JAO調査では、書く時間が長いです。', 'The survey says they write longer.']] },
    { table: { head: [['軸', 'Axis']], rows: [[['公式の値', 'Official value']]] } },
  ] }],
  faq: [[['質問？', 'Question?'], ['JAO調査によると、3～6ヶ月で成果が出ます。', 'Keep a long view.']]],
  matome: [['まとめ。', 'Summary.']],
});

test('only new sentences that link or name a source are checked', () => {
  const items = claimItems([], [art()]);
  assert.ok(items.some((x) => x.sentence.includes('12.4%')));
  assert.ok(!items.some((x) => x.sentence === '優先順位が重要です。'));
  assert.equal(claimItems([art()], [art()]).length, 0);
  assert.deepEqual(splitSentences('Rates are 3.5% today. Next one.'), ['Rates are 3.5% today.', ' Next one.']);
});

test('a quote counts only if it is on the page; a replacement may not add numbers or links', () => {
  assert.ok(quoteOnPage('運営者は全体の12.4%', pages));
  assert.ok(!quoteOnPage('記事作成に多くの時間を使う', pages));
  assert.ok(safeReplacement('稼ぐブロガーは12.4%です。', '運営者は12.4%です。'));
  assert.ok(!safeReplacement('成果が出ます。', '6ヶ月で成果が出ます。'));
  assert.ok(!safeReplacement('成果が出ます。', '[出典](https://example.com/)です。'));
});

test('unsupported sentences are narrowed or removed with their block; unreadable sources are not', () => {
  const items = claimItems([], [art()]);
  const results = items.map((x) => (x.sentence.includes('12.4%')
    ? { id: x.id, verdict: 'unsupported', replacement: `[JAO調査](${URL1})によると、運営者の12.4%です。` }
    : { id: x.id, verdict: 'supported', quote: 'このページにない引用文です', replacement: '' }));
  const { fixes, unchecked } = judge(items, results, pages);
  assert.equal(unchecked.length, 0);
  const { articles, failed } = applyRepairs([art()], fixes);
  assert.deepEqual(failed, []);
  const [a] = articles;
  assert.ok(a.sections[0].b[0].p[0].startsWith(`[JAO調査](${URL1})によると、運営者の12.4%です。`));
  assert.equal(a.sections[0].b.length, 1); // point и строка таблицы опустели
  assert.equal(a.faq.length, 0);
  assert.equal(tooMuchCut([art()], articles).length, 1);
  assert.equal(judge(items, results, []).fixes.length, items.filter((x) => !x.links.length).length);
});

test('a field that cannot be removed fails, and only unrepaired problems hold', () => {
  const a = art();
  const { failed } = applyRepairs([a], [{ slug: 'a', path: ['answer_first', 'ja'], sentence: '答え。', replacement: '' }]);
  assert.equal(failed.length, 1);
  assert.deepEqual(holdReasons({ items: 3, fixes: [{}], unchecked: [], failed: [] }), []);
  assert.equal(holdReasons({ items: 3, error: 'x' }).length, 1);
});

test('an invented quotation is rejected, a paraphrase is not; a list lead-in is never silently deleted', () => {
  const page = [{ url: URL1, text: '更新の有無ではなく、ページの目的で評価する。目的を果たしているかを見る。目的を果たすために更新が必要なページ。' }];
  assert.ok(inventedQuote('JAO調査では「記事作成に多くの時間を使う」傾向があります。', page));
  assert.ok(!inventedQuote('ガイドラインでは「ページの目的を果たしているか」で評価されます。', page));
  const lead = [{ id: 0, slug: 'a', sentence: 'ガイドラインは次を示しています：', links: [] }];
  const res = judge(lead, [{ id: 0, verdict: 'unsupported', replacement: '' }], pages);
  assert.equal(res.fixes.length, 0);
  assert.equal(res.failed.length, 1);
});
