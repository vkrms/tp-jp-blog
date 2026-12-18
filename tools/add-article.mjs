#!/usr/bin/env node
// Добавить черновик статьи в content/articles.json.
//   node tools/add-article.mjs [--draft agent-out/draft-article.json] [--if-new]
// Разрешено агенту-автору (tools/agent-run.mjs): агент пишет один JSON-объект статьи в agent-out/draft-article.json
// через Write и запускает эту команду без аргументов. Файл не переформатируется — статья дописывается в конец.
// --if-new: если статья со slug уже есть — молча выйти с кодом 0 (страховка в workflow, когда агент уже добавил статью).
import fs from 'node:fs';
import { appendArticle, draftErrors } from './lib/add-article.mjs';

const ROOT = new URL('../', import.meta.url);
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const draftPath = arg('draft', 'agent-out/draft-article.json');
const articlesPath = 'content/articles.json';
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');

let draft;
try {
  draft = JSON.parse(read(draftPath));
} catch (e) {
  console.error(`не разобран ${draftPath}: ${e.message}`);
  process.exit(1);
}
const text = read(articlesPath);
const existing = JSON.parse(text);
if (process.argv.includes('--if-new') && existing.some((a) => a.slug === draft?.slug)) {
  console.log(`статья «${draft.slug}» уже есть в content/articles.json — пропускаю`);
  process.exit(0);
}
const errs = draftErrors(draft, existing.map((a) => a.slug));
if (errs.length) {
  console.error('черновик не подходит:\n- ' + errs.join('\n- '));
  process.exit(1);
}
fs.writeFileSync(new URL(articlesPath, ROOT), appendArticle(text, draft));
console.log(`добавлена статья «${draft.slug}». Теперь запусти: node tools/validate.mjs`);
