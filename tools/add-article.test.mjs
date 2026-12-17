// node --test tools/*.test.mjs — добавление статьи (tools/lib/add-article.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { appendArticle, draftErrors, REQUIRED_FIELDS } from './lib/add-article.mjs';

const draft = (over = {}) => ({
  slug: 'new-article',
  category: 'travel',
  title: { ja: 'タイトル', en: 'Title' },
  answer_first: { ja: '答え', en: 'Answer' },
  sections: [{ h: ['見出し', 'Heading'], b: [{ p: ['本文', 'Body'] }] }],
  faq: [[['質問', 'Question'], ['回答', 'Answer']]],
  matome: [['まとめ', 'Summary']],
  sources: ['tvin_oct'],
  update_log: [{ date: '2026-12-16', public: { ja: '初版を公開', en: 'First published' } }],
  updated_at: '2026-12-16',
  ...over,
});

test('appendArticle adds the draft at the end and keeps the existing text byte-for-byte', () => {
  // компактная запись (как у старых статей в файле) не должна переформатироваться
  const text = '[\n {\n  "slug": "old",\n  "faq": [\n   [["q", "q"], ["a", "a"]]\n  ]\n }\n]\n';
  const d = draft();
  const next = appendArticle(text, d);
  assert.ok(next.startsWith(text.slice(0, text.lastIndexOf('\n]'))), 'existing content untouched');
  const parsed = JSON.parse(next);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], JSON.parse(text)[0]);
  assert.deepEqual(parsed[1], d);
  assert.ok(next.endsWith('\n]\n'));
});

test('appendArticle works on the real content/articles.json without reformatting it', () => {
  const text = fs.readFileSync(new URL('../content/articles.json', import.meta.url), 'utf8');
  const before = JSON.parse(text);
  const d = draft({ slug: 'zz-test-only' });
  const next = appendArticle(text, d);
  assert.equal(next.slice(0, text.lastIndexOf('\n]')), text.slice(0, text.lastIndexOf('\n]')));
  assert.equal(JSON.parse(next).length, before.length + 1);
});

test('appendArticle handles an empty array', () => {
  const d = draft();
  assert.deepEqual(JSON.parse(appendArticle('[]\n', d)), [d]);
});

test('draftErrors: duplicate slug, reserved "en", bad slug and missing required fields', () => {
  assert.deepEqual(draftErrors(draft(), ['other']), []);
  assert.match(draftErrors(draft(), ['new-article']).join(' '), /уже есть/);
  assert.match(draftErrors(draft({ slug: 'en' })).join(' '), /slug/);
  assert.match(draftErrors(draft({ slug: 'Bad Slug' })).join(' '), /slug/);
  assert.deepEqual(draftErrors(draft({ slug: 'en-article' })), []);
  assert.deepEqual(draftErrors([draft()]).length, 1);
  for (const f of REQUIRED_FIELDS) {
    const errs = draftErrors(draft({ [f]: null })).join(' ');
    assert.match(errs, new RegExp(`нет поля ${f}`), `missing ${f} should be reported`);
  }
  assert.match(draftErrors(draft({ updated_at: '16.12.2026' })).join(' '), /updated_at/);
});
