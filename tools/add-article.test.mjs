// node --test tools/*.test.mjs — добавление статьи (tools/lib/add-article.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { draftErrors, REQUIRED_FIELDS } from './lib/add-article.mjs';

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
