// node --test tools/*.test.mjs — структурные проверки статьи (tools/lib/article-schema.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { articleShapeErrors } from './lib/article-schema.mjs';

const valid = () => ({
  level: 1,
  read_minutes: 7,
  keyword: 'キーワード',
  sections: [{ h: ['見出し', 'Heading'], b: [{ p: ['本文', 'Body'] }] }],
  update_log: [{ date: '2026-12-21', public: { ja: '初版を公開', en: 'First published' } }],
});

test('valid shape has no errors', () => {
  assert.deepEqual(articleShapeErrors(valid()), []);
});

test('regression 2026-12-21: level string + sections {heading, blocks} are rejected', () => {
  const bad = {
    level: '中級',
    read_minutes: undefined,
    keyword: undefined,
    sections: [{ heading: { ja: '見出し', en: 'Heading' }, blocks: [{ kind: 'p', ja: '本文', en: 'Body' }] }],
    update_log: [{ date: '2026-12-21', public: '初版を公開' }],
  };
  const errs = articleShapeErrors(bad).join('\n');
  assert.match(errs, /level: нужен 0 или 1/);
  assert.match(errs, /read_minutes/);
  assert.match(errs, /keyword/);
  assert.match(errs, /неизвестный ключ «heading»/);
  assert.match(errs, /неизвестный ключ «blocks»/);
  assert.match(errs, /sections\[0\]: нет поля h/);
  assert.match(errs, /sections\[0\]: нет массива b/);
  assert.match(errs, /update_log\[0\]\.public/);
});

test('section without h or b is reported', () => {
  assert.match(articleShapeErrors({ ...valid(), sections: [{ h: ['a', 'b'] }] }).join('\n'), /нет массива b/);
  assert.match(articleShapeErrors({ ...valid(), sections: [{ b: [] }] }).join('\n'), /нет поля h/);
  assert.match(articleShapeErrors({ ...valid(), sections: [{ h: ['a', 'b'], b: [], extra: 1 }] }).join('\n'), /неизвестный ключ «extra»/);
});

test('level other than 0/1 is rejected; [ja,en] update_log.public is accepted', () => {
  assert.match(articleShapeErrors({ ...valid(), level: 2 }).join('\n'), /level/);
  assert.match(articleShapeErrors({ ...valid(), level: '0' }).join('\n'), /level/);
  assert.deepEqual(articleShapeErrors({ ...valid(), update_log: [{ date: '2026-12-21', public: ['初版を公開', 'First published'] }] }), []);
});
