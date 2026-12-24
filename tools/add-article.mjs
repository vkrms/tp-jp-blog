#!/usr/bin/env node
// Добавить черновик статьи: записать его в content/articles/<slug>.json.
//   node tools/add-article.mjs [--draft agent-out/draft-article.json] [--if-new]
// Разрешено агенту-автору (tools/agent-run.mjs): агент пишет один JSON-объект статьи в agent-out/draft-article.json
// через Write и запускает эту команду без аргументов.
// --if-new: если статья со slug уже есть — молча выйти с кодом 0 (страховка в workflow, когда агент уже добавил статью).
import fs from 'node:fs';
import { draftErrors } from './lib/add-article.mjs';
import { articlePath, loadArticles, saveArticle } from './lib/articles.mjs';

const ROOT = new URL('../', import.meta.url);
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const draftPath = arg('draft', 'agent-out/draft-article.json');
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');

let draft;
try {
  draft = JSON.parse(read(draftPath));
} catch (e) {
  console.error(`не разобран ${draftPath}: ${e.message}`);
  process.exit(1);
}
const existing = loadArticles();
if (process.argv.includes('--if-new') && existing.some((a) => a.slug === draft?.slug)) {
  console.log(`статья «${draft.slug}» уже есть — пропускаю`);
  process.exit(0);
}
const errs = draftErrors(draft, existing.map((a) => a.slug));
if (errs.length) {
  console.error('черновик не подходит:\n- ' + errs.join('\n- '));
  process.exit(1);
}
saveArticle(draft);
console.log(`добавлена статья ${articlePath(draft.slug)}. Теперь запусти: node tools/validate.mjs`);
