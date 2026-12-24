//   node tools/deploy-check.mjs smoke --sha <sha>   # после деплоя: на сайте эта версия, sitemap и свежая статья отвечают 200
//   node tools/deploy-check.mjs retry               # по расписанию: сайт отстал от main — запустить deploy ещё раз
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { needsDeploy, smokeTargets } from './lib/deploy-state.mjs';
import { jstToday } from './lib/writer-brief.mjs';

const ROOT = new URL('../', import.meta.url);
const SITE = 'https://jp-blog.travelpayouts.com';
const run = (cmd, ...a) => execFileSync(cmd, a, { cwd: ROOT, encoding: 'utf8' }).trim();
const get = (url) => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
const liveSha = async () => { const r = await get(`${SITE}/version.txt?t=${Date.now()}`); return r.ok ? (await r.text()).trim() : ''; };

const mode = process.argv[2];
if (mode === 'smoke') {
  const sha = process.argv[process.argv.indexOf('--sha') + 1];
  const bad = [];
  const live = await liveSha();
  if (live !== sha) bad.push(`version.txt: ${live || 'нет'}, ожидалось ${sha}`);
  for (const url of smokeTargets(JSON.parse(fs.readFileSync(new URL('content/articles.json', ROOT), 'utf8')), jstToday(), SITE)) {
    const r = await get(url);
    if (r.status !== 200) bad.push(`${url}: ${r.status}`);
  }
  console.log(bad.length ? bad.join('\n') : 'smoke check: ok');
  process.exit(bad.length ? 1 : 0);
} else if (mode === 'retry') {
  const siteSha = run('git', 'log', '-1', '--format=%H', '--', 'content', 'astro', 'package.json', 'package-lock.json', 'tools/deploy.sh', 'tools/rsync-exclude.txt');
  const sha = await liveSha();
  const includes = (need) => spawnSync('git', ['merge-base', '--is-ancestor', need, sha], { cwd: ROOT }).status === 0;
  const running = ['in_progress', 'queued', 'pending'].some((s) => JSON.parse(run('gh', 'run', 'list', '--workflow', 'deploy.yml', '--status', s, '--json', 'databaseId')).length);
  if (needsDeploy({ liveSha: sha, siteSha, includes, running })) {
    run('gh', 'workflow', 'run', 'deploy.yml', '--ref', 'main');
    console.log(`сайт отстал (${sha || 'версия неизвестна'} → ${siteSha}), deploy запущен`);
  } else console.log(running ? 'deploy уже идёт' : 'сайт актуален');
} else {
  console.error('usage: node tools/deploy-check.mjs smoke --sha <sha> | retry');
  process.exit(2);
}
