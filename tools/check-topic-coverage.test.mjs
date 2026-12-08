// node --test tools/*.test.mjs — разбор ответов модели при проверке покрытия held-тем реестром источников
// (tools/check-topic-coverage.mjs), без сети.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonLoose, parseCandidates, parseVerdict, registryLines, topicBrief, sourceBlocked } from './check-topic-coverage.mjs';

test('json is read from a fenced block with chatter around it', () => {
  assert.deepEqual(parseJsonLoose('Вот ответ:\n```json\n{"a":1}\n```\nготово'), { a: 1 });
  assert.deepEqual(parseJsonLoose('{"a":{"b":2}} trailing'), { a: { b: 2 } });
});

test('only real registry ids are accepted, at most 3 per topic', () => {
  const known = new Set(['mlit', 'jnto', 'estat', 'meti']);
  const picks = parseCandidates(
    '```json\n{"picks":[{"keyword":"k1","sources":["mlit","nope","jnto","estat","meti"]},{"keyword":"k2","sources":["nope"]},{"sources":["mlit"]},{"keyword":"k3","sources":["meti"]}]}\n```',
    known,
  );
  assert.deepEqual(picks, { k1: ['mlit', 'jnto', 'estat'], k3: ['meti'] });
  assert.deepEqual(parseCandidates('{"picks":[]}', known), {});
});

test('a topic is feasible only when the model cites a source and an on-topic figure', () => {
  const ok = parseVerdict('{"feasible":true,"topic_match":2,"sources":["jnto"],"evidence":"2026年10月 訪日外客数 3,890,100人","why":"JNTO publishes it"}');
  assert.equal(ok.feasible, true);
  assert.deepEqual(ok.sources, ['jnto']);
  assert.match(ok.evidence, /3,890,100/);

  // «можно» без источника — не вердикт: писать не из чего
  assert.equal(parseVerdict('{"feasible":true,"topic_match":2,"sources":[],"why":"seems fine"}').feasible, false);
  // строка вместо true не годится
  assert.equal(parseVerdict('{"feasible":"yes","topic_match":2,"sources":["jnto"],"evidence":"1,234人"}').feasible, false);
  // нестроковые источники отбрасываются
  assert.deepEqual(parseVerdict('{"feasible":true,"topic_match":2,"sources":["jnto",7,null],"evidence":"634,000人"}').sources, ['jnto']);
  // источник без цифры — не покрытие: качественные статьи не пишутся (решение владельца)
  assert.equal(parseVerdict('{"feasible":true,"topic_match":2,"sources":["a8yearend"],"evidence":"キャンペーンに「帰省・旅行」を含む"}').feasible, false);
  // цифра не о том (match 0-1) — тоже не покрытие, даже если модель сказала feasible
  const offTopic = parseVerdict('{"feasible":true,"topic_match":0,"sources":["jao25"],"evidence":"12.4% earn over 30,000 yen/month"}');
  assert.equal(offTopic.feasible, false);
  assert.equal(offTopic.topic_match, 0);
  // match не указан — считаем -1, не пишем
  assert.equal(parseVerdict('{"feasible":true,"sources":["jnto"],"evidence":"1,234人"}').topic_match, -1);
});

test('evidence and reasoning are flattened and capped', () => {
  const v = parseVerdict(`{"feasible":false,"why":"${'x '.repeat(400)}"}`);
  assert.equal(v.why.includes('\n'), false);
  assert.equal(v.why.length, 300);
  assert.equal(v.evidence, '');
});

test('registry lines carry id, type, Japanese name and the usage rule', () => {
  const lines = registryLines([
    { id: 'jnto', type: 'official', name: { ja: '日本政府観光局', en: 'JNTO' }, note: 'Всегда подписывать 日本政府観光局(JNTO)' },
    { id: 'jtb', type: 'forecast', name: { en: 'JTB' } },
  ]);
  assert.match(lines[0], /^- jnto \[official\] 日本政府観光局 — Всегда подписывать/);
  assert.equal(lines[1], '- jtb [forecast] JTB');
});

test('topic brief gives both stages the same description and drops empty fields', () => {
  const full = topicBrief({ keyword: 'kw', topic: 'тема', intent: 'info', angle: 'угол', sources_planned: ['jnto', 'estat'] });
  assert.match(full, /^keyword: kw$/m);
  assert.match(full, /^angle: угол$/m);
  assert.match(full, /^previously planned sources: jnto, estat$/m);
  assert.equal(topicBrief({ keyword: 'kw', topic: 'тема' }), 'keyword: kw\ntopic: тема');
  // причина прошлого held добавляется одной строкой, без переводов строк
  assert.match(topicBrief({ keyword: 'kw', reason: 'нет\nданных' }), /^previous writer held it because: нет данных$/m);
});

test('only source-blocked holds are re-checked, policy holds are left alone', () => {
  const queue = [
    { keyword: 'no-sources', status: 'held', reason: 'нет tier 1' },
    { keyword: 'explicit', status: 'held', hold_kind: 'no-sources' },
    { keyword: 'excluded', status: 'held', hold_kind: 'excluded' },
    { keyword: 'niche', status: 'held', hold_kind: 'low-demand' },
    { keyword: 'dupe', status: 'held', hold_kind: 'duplicate' },
    { keyword: 'waiting', status: 'proposed' },
    { keyword: 'done', status: 'published' },
  ];
  assert.deepEqual(sourceBlocked(queue).map((t) => t.keyword), ['no-sources', 'explicit']);
});
