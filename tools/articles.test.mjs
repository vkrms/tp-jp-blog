// node --test tools/*.test.mjs — файлы статей (tools/lib/articles.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isArticleFile, listArticleFiles, loadArticles, loadArticlesAt, saveArticle, saveChanged } from './lib/articles.mjs';

const repo = (t) => {
  const dir = fs.mkdtempSync(`${os.tmpdir()}/articles-`);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.mkdirSync(`${dir}/content/articles`, { recursive: true });
  return pathToFileURL(`${dir}/`);
};

test('articles are saved one per file and read back in file-name order', (t) => {
  const root = repo(t);
  saveArticle({ slug: 'b-two', n: 1 }, root);
  saveArticle({ slug: 'a', n: 1 }, root);
  assert.deepEqual(listArticleFiles(root), ['content/articles/a.json', 'content/articles/b-two.json']);
  assert.deepEqual(loadArticles(root).map((a) => a.slug), ['a', 'b-two']);
  assert.throws(() => saveArticle({ slug: '../x' }, root), /slug/);
  assert.throws(() => saveArticle({}, root), /slug/);
});

test('saveChanged writes only the changed articles', (t) => {
  const root = repo(t);
  const before = [{ slug: 'a', n: 1 }, { slug: 'b', n: 1 }];
  assert.deepEqual(saveChanged(before, [{ slug: 'a', n: 1 }, { slug: 'b', n: 2 }], root), ['b']);
  assert.deepEqual(listArticleFiles(root), ['content/articles/b.json']);
});

test('loadArticlesAt reads the commit, not the disk; no articles there is an error', (t) => {
  const root = repo(t);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  assert.throws(() => loadArticlesAt('HEAD', root), /нет content\/articles/);
  saveArticle({ slug: 'b', n: 1 }, root);
  saveArticle({ slug: 'a', n: 1 }, root);
  git('add', '.');
  git('commit', '-q', '-m', 'two');
  saveArticle({ slug: 'a', n: 2 }, root);
  saveArticle({ slug: 'c', n: 1 }, root);
  assert.deepEqual(loadArticlesAt('HEAD', root), [{ slug: 'a', n: 1 }, { slug: 'b', n: 1 }]);
});

test('a broken article names its file', (t) => {
  const root = repo(t);
  fs.writeFileSync(new URL('content/articles/bad.json', root), '{');
  assert.throws(() => loadArticles(root), /content\/articles\/bad\.json/);
});

test('isArticleFile accepts only content/articles/<slug>.json', () => {
  assert.ok(isArticleFile('content/articles/ai-seo.json'));
  for (const f of ['content/articles.json', 'content/articles/x/y.json', 'content/articles/Bad.json', 'content/articles/notes.md', 'content/articles/../queue.json']) assert.ok(!isArticleFile(f), f);
});
