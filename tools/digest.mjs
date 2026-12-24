#!/usr/bin/env node
// Daily pipeline digest: last 24h of workflow runs (writer/updater/discover, deploys, validates), articles
// published, queue state and open PRs. Prints markdown, appends it to $GITHUB_STEP_SUMMARY and — unless --dry —
// posts it as a comment on the single "Pipeline digest" issue (created on first run, so the repo owner gets notified).
//   node tools/digest.mjs [--dry]
import fs from 'node:fs';
import { loadArticles } from './lib/articles.mjs';
import { execFileSync } from 'node:child_process';
import { parsePolicy, openTopics, writableTopics } from './lib/agent-gate.mjs';
import { quotaState, affiliateShortage, jstToday } from './lib/writer-brief.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const dry = process.argv.includes('--dry');

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ghJson = (...args) => JSON.parse(gh(...args) || 'null');

const now = new Date();
const since = new Date(now.getTime() - 24 * 3600e3);
const jst = (d) => `${new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')} JST`;
const jstDate = (d) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

const notes = [];
let runs = [];
let prs = [];
try {
  runs = ghJson('run', 'list', '--limit', '100', '--json', 'databaseId,workflowName,status,conclusion,createdAt,headSha,displayTitle,event') ?? [];
} catch (e) {
  notes.push(`gh run list unavailable: ${String(e.message).split('\n')[0]}`);
}
try {
  prs = ghJson('pr', 'list', '--state', 'open', '--json', 'number,title,createdAt,url') ?? [];
} catch (e) {
  notes.push(`gh pr list unavailable: ${String(e.message).split('\n')[0]}`);
}

runs = runs.filter((r) => new Date(r.createdAt) >= since);
const failed = runs.filter((r) => r.conclusion && !['success', 'skipped', 'neutral'].includes(r.conclusion));
const failedDetails = [];
for (const r of failed) {
  let jobs = [];
  try {
    jobs = (ghJson('run', 'view', String(r.databaseId), '--json', 'jobs').jobs ?? [])
      .filter((j) => j.conclusion && !['success', 'skipped'].includes(j.conclusion)).map((j) => j.name);
  } catch { /* details are optional */ }
  failedDetails.push({ ...r, jobs });
}

const articles = loadArticles();
const policy = parsePolicy(read('content/policy.yaml'));
const queue = JSON.parse(read('content/queue.json')).queue;
const firstPublished = (a) => (a.update_log ?? []).map((e) => e.date).filter(Boolean).sort()[0] ?? a.updated_at;
const fresh = articles
  .map((a) => ({ slug: a.slug, title: (a.title?.ja ?? '').slice(0, 70), date: firstPublished(a) }))
  .filter((a) => a.date >= jstDate(since))
  .sort((a, b) => b.date.localeCompare(a.date));
const counts = {};
for (const q of queue) counts[q.status] = (counts[q.status] || 0) + 1;
const open = openTopics(queue).length;
const writable = writableTopics(queue, policy).length;

// The digest runs just after midnight JST, so it reports the day (and week) that has just ended.
const quotaDate = jstToday(new Date(now.getTime() - 3600e3));
const quota = quotaState({ policy, articles, queue, date: quotaDate });
const shortage = affiliateShortage({ policy, articles, queue, date: quotaDate });

const lines = [];
lines.push(`## Pipeline digest — ${jst(now)}`, '');
lines.push(`**Articles published in the last 24h:**${fresh.length ? '' : ' none'}`);
for (const a of fresh) lines.push(`- \`${a.slug}\` (${a.date}) — ${a.title}`);
lines.push('', `**Queue:** published ${counts.published ?? 0} · held ${counts.held ?? 0} · proposed ${counts.proposed ?? 0} · idea ${counts.idea ?? 0} — open ${open}/${policy.discover_backlog_cap} (writable ${writable})`, '');

if (quota.min) lines.push(`**Travel-affiliate quota (week of ${quota.monday}):** ${quota.done.length}/${quota.min}${quota.lastSlot && quota.remaining ? ' — **not met**' : ''}${quota.done.length ? ` (${quota.done.join(', ')})` : ''}`);
if (shortage) lines.push(`**Travel-affiliate topics missing from the queue:** ${shortage}`);
if (quota.min || shortage) lines.push('');

const byWf = new Map();
for (const r of runs) {
  const k = r.workflowName || '?';
  if (!byWf.has(k)) byWf.set(k, { total: 0, bad: 0 });
  const w = byWf.get(k);
  w.total++;
  if (failed.includes(r)) w.bad++;
}
lines.push(`**Runs in the last 24h:** ${runs.length}`);
for (const [name, w] of byWf) lines.push(`- ${name}: ${w.total}${w.bad ? `, **${w.bad} failed**` : ''}`);
if (failedDetails.length) {
  lines.push('', '**Failed runs:**');
  const base = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/` : '';
  for (const r of failedDetails) {
    const name = base ? `[${r.workflowName} #${r.databaseId}](${base}${r.databaseId})` : `${r.workflowName} #${r.databaseId}`;
    lines.push(`- ${name} — ${r.conclusion}${r.jobs.length ? ` (${r.jobs.join(', ')})` : ''} @ ${jst(new Date(r.createdAt))}`);
  }
}
const deploy = [...runs].filter((r) => r.workflowName === 'deploy').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
if (deploy) lines.push('', `**Last deploy:** ${deploy.conclusion} @ ${jst(new Date(deploy.createdAt))}`);
lines.push('', `**Open PRs:**${prs.length ? '' : ' none'}`);
for (const p of prs) lines.push(`- [#${p.number}${p.title.includes('[needs human]') ? ' **(needs human)**' : ''}](${p.url}) ${p.title}`);
if (notes.length) lines.push('', `_Notes:_ ${notes.join('; ')}`);
const md = lines.join('\n');

console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');

if (!dry) {
  if (!process.env.GH_TOKEN) {
    console.error('GH_TOKEN is required to post the digest (or use --dry)');
    process.exit(1);
  }
  const title = 'Pipeline digest';
  const issues = ghJson('issue', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title,url') ?? [];
  const existing = issues.find((i) => i.title === title);
  if (existing) {
    gh('issue', 'comment', String(existing.number), '--body', md);
    console.log(`\ncommented on issue #${existing.number}`);
  } else {
    const url = gh('issue', 'create', '--title', title, '--body', md);
    console.log(`\ncreated issue: ${url}`);
  }
}
