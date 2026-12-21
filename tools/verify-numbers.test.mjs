// node --test tools/*.test.mjs — автосверка цифр (tools/lib/verify-numbers.mjs), без сети.
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedFigures, sourceUrls, htmlToText, buildMessages, parseResults, holdReasons, isRealMismatch, roundingUnit, datesIn } from './lib/verify-numbers.mjs';

const art = (slug, paragraphs, extra = {}) => ({ slug, title: ['t', 't'], eyebrow: ['e', 'e'], answer_first: ['a', 'a'],
  sections: [{ h: ['h', 'h'], b: paragraphs.map((p) => ({ p })) }], faq: [], matome: [], sources: [], ...extra });

test('only new or changed strings with digits are checked', () => {
  const base = [art('x', [['2026年9月は148万人', 'Sep: 1.48m'], ['変わらない文', 'unchanged']])];
  const next = [art('x', [['2026年10月は127万人', 'Oct: 1.27m'], ['変わらない文', 'unchanged'], ['数字なし', 'no digits']])];
  assert.deepEqual(changedFigures(base, next).map((f) => f.text), ['2026年10月は127万人', 'Oct: 1.27m']);
});

test('source urls: links in changed text first, registry hosts only', () => {
  const sources = [{ id: 'tv', url: 'https://www.travelvoice.jp/x' }, { id: 'int', url: 'internal: TP' }];
  const next = [art('x', [['[JNTO](https://www.travelvoice.jp/20261118-160890)によると127万人', 'x'], ['[evil](https://evil.example/p)で3人', 'y']], { sources: ['tv'] })];
  const figs = changedFigures([], next);
  assert.deepEqual(sourceUrls(figs, next, sources), ['https://www.travelvoice.jp/20261118-160890', 'https://www.travelvoice.jp/x']);
});

test('html to text drops scripts and tags', () => {
  assert.equal(htmlToText('<script>x()</script><p>127万1800人&nbsp;です</p><style>p{}</style>'), '127万1800人 です');
});

test('model answers are parsed, also inside ```json fences', () => {
  assert.equal(parseResults('```json\n{"results":[{"id":0,"status":"ok"}]}\n```').length, 1);
  assert.throws(() => parseResults('{"nope":1}'));
});

test('only numeric mismatches hold; equal values in other formats are false alarms', () => {
  assert.equal(isRealMismatch({ status: 'mismatch', article_value: 1663710, source_value: 1663474 }), true);
  assert.equal(isRealMismatch({ status: 'mismatch', article_value: 3912500, source_value: 3912500 }), false);
  assert.equal(isRealMismatch({ status: 'mismatch', article_value: null, source_value: 5 }), false);
  const check = { statements: 3, results: [
    { status: 'mismatch', figure: '1,663,710', article_value: 1663710, source_value: 1663474, source_says: '166万3474人' },
    { status: 'mismatch', figure: '3,912,500', article_value: 3912500, source_value: 3912500 },
    { status: 'unverifiable', figure: '36%' },
  ] };
  assert.equal(holdReasons(check).length, 1);
});

test('rounding to the unit the article writes is not a mismatch; a wrong digit is', () => {
  const mm = (figure, a, b) => isRealMismatch({ status: 'mismatch', figure, article_value: a, source_value: b });
  // корректное округление 1,271,800 → 127万 (младший записанный разряд — 万)
  assert.equal(mm('127万人', 1270000, 1271800), false);
  assert.equal(mm('1.27 million', 1270000, 1271800), false);
  assert.equal(mm('166万3千人', 1663000, 1663474), false);
  // не округление, а сдвиг на целый младший разряд
  assert.equal(mm('166万4千人', 1664000, 1663474), true);
  // ошибка в цифре: 127.8万 вместо 127.18万 (2026-12-10 — именно это пропустил валидатор)
  assert.equal(mm('127万8千人', 1278000, 1271800), true);
  assert.equal(mm('1.278 million', 1278000, 1271800), true);
  // точная запись — сверяется точно
  assert.equal(mm('1,271,800', 1271800, 1271800), false);
  assert.equal(mm('1271800', 1272000, 1271800), true);
  // без записи разряда — тоже точно (старое поведение сохраняется)
  assert.equal(isRealMismatch({ status: 'mismatch', article_value: 1663710, source_value: 1663474 }), true);
});

test('rounding unit is the smallest place written in the figure', () => {
  assert.equal(roundingUnit('127万'), 1e4);
  assert.equal(roundingUnit('127万8千'), 1e3);
  assert.equal(roundingUnit('391万2500'), 1); // цифры до единиц — разряд 1
  assert.equal(roundingUnit('1.27 million'), 1e4);
  assert.equal(roundingUnit('23.5%'), 0.1);
  assert.equal(roundingUnit('1,271,800'), 1);
  assert.equal(roundingUnit(undefined), 1);
});

test('no figures → nothing to hold; verifier error with figures → hold', () => {
  assert.deepEqual(holdReasons({ statements: 0 }), []);
  assert.equal(holdReasons({ statements: 2, error: 'timeout' }).length, 1);
});

test('dates are extracted from numeric, Japanese and English formats', () => {
  assert.deepEqual(datesIn('12/16-1/3'), [{ m: 12, d: 16 }, { m: 1, d: 3 }]);
  assert.deepEqual(datesIn('16 Dec – 3 Jan'), [{ m: 12, d: 16 }, { m: 1, d: 3 }]);
  assert.deepEqual(datesIn('12月16日から2027年1月3日まで'), [{ m: 12, d: 16 }, { y: 2027, m: 1, d: 3 }]);
  assert.deepEqual(datesIn('2026/10/21〜12/2'), [{ y: 2026, m: 10, d: 21 }, { m: 12, d: 2 }]);
  assert.deepEqual(datesIn('127万人'), []);
  assert.deepEqual(datesIn('3,912,500'), []);
});

test('date ranges are compared by dates, not by the model numeric values (2026-12-19 PR #61)', () => {
  const src = 'スターラックス航空は、台湾・アメリカ・プラハ行きを対象とした「JXmas SALE」を、12月16日から2027年1月3日まで販売している。';
  const mm = (figure, source_says = src, a = 20261216, b = 20270103) => isRealMismatch({ status: 'mismatch', figure, article_value: a, source_value: b, source_says });
  assert.equal(mm('12/16-1/3'), false);
  assert.equal(mm('16 Dec – 3 Jan'), false);
  assert.equal(mm('12月16日〜2027年1月3日'), false);
  assert.equal(mm('12/16-1/4'), true); // a genuinely different end date
  assert.equal(mm('2025/12/16-2026/1/3'), true); // wrong year when the article states one
  // a single date (sale end) that occurs in the source range is fine too
  assert.equal(isRealMismatch({ status: 'mismatch', figure: '終了12/18', article_value: 1218, source_value: 1217, source_says: '12月17日午前11時から18日まで開催する。' }), false);
  // numeric mismatches are still mismatches
  assert.equal(isRealMismatch({ status: 'mismatch', figure: '391万2500人', article_value: 3912500, source_value: 3900000 }), true);
});

test('checker prompt: date ranges in other formats are equal, not start/end numbers', () => {
  const [system] = buildMessages([{ slug: 'sales-calendar', text: '12/16-1/3' }], [{ url: 'https://www.traicy.com/x', text: 'page' }]);
  assert.match(system.content, /12\/16-1\/3/);
  assert.match(system.content, /12月16日から2027年1月3日/);
  assert.match(system.content, /do NOT put its start date in article_value/i);
});

test('checker prompt: linked statement → its own page, not a look-alike campaign or a check date or a lower bound', () => {
  // 2026-12-12..15: three updater PRs held on false positives — a new Trinity sale matched to the old one
  // (same promo code DEC26), "checked on 13 Dec" matched to a publication date, "32都市以上" rejected against a 46-city list.
  const [system, user] = buildMessages(
    [{ slug: 'sales-calendar', text: '[年末大感謝祭](https://www.traicy.com/?p=395765) 12/10〜12/20、最大20%オフ' }],
    [{ url: 'https://www.traicy.com/?p=395765', text: 'page' }],
  );
  assert.match(system.content, /links to one of the source pages.*ONLY with that page/i);
  assert.match(system.content, /page publication date/i);
  assert.match(system.content, /checked on <date>/);
  assert.match(system.content, /lower bound/i);
  assert.match(system.content, /32都市以上/);
  assert.match(user.content, /p=395765/);
});
