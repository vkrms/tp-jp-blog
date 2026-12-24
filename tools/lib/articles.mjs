// Статьи: один файл на статью, content/articles/<slug>.json. Все инструменты читают и пишут их через этот модуль.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const REPO = new URL('../../', import.meta.url);
export const ARTICLES_DIR = 'content/articles';
const FILE_RE = /^content\/articles\/[a-z0-9]+(-[a-z0-9]+)*\.json$/;

export const articlePath = (slug) => `${ARTICLES_DIR}/${slug}.json`;
/** Путь от корня репозитория — файл статьи? */
export const isArticleFile = (path) => FILE_RE.test(path);

const parse = (path, text) => {
  try { return JSON.parse(text); } catch (e) { throw new Error(`${path}: ${e.message}`); }
};
/** Порядок — по имени файла, одинаковый на диске и в git. */
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Имена файлов статей (от корня репозитория). */
export const listArticleFiles = (root = REPO) =>
  fs.readdirSync(new URL(`${ARTICLES_DIR}/`, root)).filter((f) => f.endsWith('.json')).sort(byName).map((f) => `${ARTICLES_DIR}/${f}`);

export const loadArticles = (root = REPO) =>
  listArticleFiles(root).map((f) => parse(f, fs.readFileSync(new URL(f, root), 'utf8')));

/** Статьи в коммите ref. */
export function loadArticlesAt(ref, root = REPO) {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  const files = git('ls-tree', '--name-only', ref, `${ARTICLES_DIR}/`).split('\n').filter((f) => f.endsWith('.json')).sort(byName);
  // Пустой список сделал бы все статьи «новыми» — лучше упасть.
  if (!files.length) throw new Error(`в коммите ${ref} нет ${ARTICLES_DIR}/`);
  return files.map((f) => parse(f, git('show', `${ref}:${f}`)));
}

export function saveArticle(article, root = REPO) {
  const path = articlePath(article?.slug);
  if (typeof article?.slug !== 'string' || !isArticleFile(path)) throw new Error(`недопустимый slug: ${article?.slug}`);
  fs.writeFileSync(new URL(path, root), JSON.stringify(article, null, 1) + '\n');
}

/** Записать только статьи, которые изменились. */
export function saveChanged(before, after, root = REPO) {
  const old = new Map(before.map((a) => [a.slug, JSON.stringify(a)]));
  const changed = after.filter((a) => old.get(a.slug) !== JSON.stringify(a));
  for (const a of changed) saveArticle(a, root);
  return changed.map((a) => a.slug);
}
