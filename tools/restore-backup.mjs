#!/usr/bin/env node
// Откат статьи к сохранённой резервной копии (content/backups/<slug>.initial.json или --from=путь).
// Использование: node tools/restore-backup.mjs <slug> [--from=path] [--dry]
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { saveArticle, articlePath } from './lib/articles.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const slug = process.argv[2];
if (!slug) throw new Error('usage: node tools/restore-backup.mjs <slug> [--from=path] [--dry]');
const dry = process.argv.includes('--dry');

const backupPath = arg('from', `content/backups/${slug}.initial.json`);
const backup = JSON.parse(read(backupPath));
const restored = backup.article;
if (!restored || restored.slug !== slug) throw new Error(`backup at ${backupPath} does not hold an article for "${slug}"`);

const path = articlePath(slug);
if (!fs.existsSync(new URL(path, ROOT))) throw new Error(`no article "${slug}" (${path})`);

console.log(`restoring ${slug} from ${backupPath} (backed up ${backup.backed_up_at}, source commit ${backup.source_commit})`);
if (dry) { console.log('dry run: article not modified'); process.exit(0); }

const orig = read(path);
saveArticle(restored);
try {
  execFileSync('node', ['tools/validate.mjs'], { cwd: ROOT, stdio: 'inherit' });
} catch {
  fs.writeFileSync(new URL(path, ROOT), orig);
  console.error('validator failed: article restored to its pre-restore state');
  process.exit(1);
}
console.log('done: article restored to the backed-up version');
