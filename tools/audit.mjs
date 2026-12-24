// Аудит свежих статей (tools/lib/audit.mjs). Пишет agent-out/audit.md; при подтверждённой исключённой теме скрывает
// не больше одной статьи за запуск. Расхождения с источниками только перечисляет (пока CLAIMS_MODE не repair).
//   node tools/audit.mjs
import fs from 'node:fs';
import { recentArticles, confirmMessages, parseConfirm, hideArticle } from './lib/audit.mjs';
import { changedText, buildMessages, parseFindings } from './lib/check-topics.mjs';
import { claimItems } from './lib/check-claims.mjs';
import { askJson, runClaims } from './lib/claims-run.mjs';
import { jstToday } from './lib/writer-brief.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const articles = JSON.parse(read('content/articles.json'));
const { sources } = JSON.parse(read('content/sources.json'));
const excluded = JSON.parse(read('content/rules.json')).excluded_topics;
const recent = recentArticles(articles, jstToday());
const lines = [], spent = {};
let hidden = '', failed = false;

for (const a of recent) {
  try {
    const items = changedText([], [a]);
    const findings = await askJson(buildMessages(items, excluded), parseFindings, spent, 'seo-blog-audit');
    if (findings.length) {
      const second = await askJson(confirmMessages(a.slug, findings, items), parseConfirm, spent, 'seo-blog-audit');
      if (second.confirmed && !hidden) { hidden = a.slug; lines.push(`- **${a.slug} снята с сайта**: «${second.evidence}» (вернуть: убрать publish_at)`); }
      else lines.push(`- ${a.slug}: возможная исключённая тема, ${second.confirmed ? 'подтверждена, но за запуск снимается одна статья' : 'вторая проверка не подтвердила'}: «${findings[0].evidence}»`);
    }
  } catch (e) { failed = true; lines.push(`- ${a.slug}: проверка тем не выполнена (${e.message.slice(0, 120)})`); }
  try {
    const items = claimItems([], [a]);
    if (!items.length) continue;
    const res = await runClaims(items, [a], sources, spent);
    for (const f of res.fixes) lines.push(`- ${a.slug}: не подтверждается источником: «${f.sentence.slice(0, 120)}»`);
    if (res.unchecked.length) lines.push(`- ${a.slug}: не проверено предложений: ${res.unchecked.length}`);
  } catch (e) { failed = true; lines.push(`- ${a.slug}: проверка утверждений не выполнена (${e.message.slice(0, 120)})`); }
}

if (hidden) fs.writeFileSync(new URL('content/articles.json', ROOT), JSON.stringify(hideArticle(articles, hidden), null, 1) + '\n');
const md = [`### Аудит: проверено статей ${recent.length}`, ...(lines.length ? lines : ['- замечаний нет'])].join('\n');
fs.mkdirSync(new URL('agent-out/', ROOT), { recursive: true });
fs.writeFileSync(new URL('agent-out/audit.md', ROOT), md + '\n');
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `hidden=${hidden}\nfindings=${lines.length}\nfailed=${failed}\n`);
console.log(md);
