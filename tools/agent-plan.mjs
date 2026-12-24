// План запусков агентов (tools/lib/agent-plan.mjs).
//   node tools/agent-plan.mjs                     план на 14 дней: дата, день недели и часы слотов (JST)
//   node tools/agent-plan.mjs --today             задачи, чей час наступил сейчас (JSON-массив в $GITHUB_OUTPUT):
//                                                 [] | ["writer"] | ["writer","updater"] | …
//   node tools/agent-plan.mjs --today --any-hour  все задачи на сегодня, без сверки часа (ручной запуск workflow)
// Соль плана: env AGENT_PLAN_SALT (переменная репозитория), чтобы при желании «перетасовать» часы.
// Голодная очередь: если доступных тем нет, writer всё равно пропустил бы себя на pre-check, поэтому вместо
// него запускается discover (и в первый час окна — чтобы тема успела появиться к слоту writer'а в этом же дне).
import fs from 'node:fs';
import { loadArticles } from './lib/articles.mjs';
import { jstInfo, dayPlan, tasksFor, planDays, rescueTasks } from './lib/agent-plan.mjs';
import { parsePolicy } from './lib/agent-gate.mjs';
import { availableTopics, quotaStarved, jstToday } from './lib/writer-brief.mjs';

const salt = process.env.AGENT_PLAN_SALT ?? '';
const DAY = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const at = (hour) => `${String(hour).padStart(2, '0')}:00`;
const line = ({ hour, task }) => `${task} ${at(hour)}`;
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

const policy = parsePolicy(read('../content/policy.yaml'));
const queue = JSON.parse(read('../content/queue.json')).queue ?? [];
const articles = loadArticles();
const ctx = { policy, queue, articles, date: jstToday() };
const writable = availableTopics(ctx).length;
const starved = quotaStarved(ctx);

if (process.argv.includes('--today')) {
  const { date, hour } = jstInfo();
  const anyHour = process.argv.includes('--any-hour');
  const planned = anyHour ? dayPlan(new Date(), salt).map((s) => s.task) : tasksFor(new Date(), salt);
  const tasks = rescueTasks(planned, { hour, writable, discoveryEnabled: policy.topic_discovery, quotaStarved: starved });
  const today = dayPlan(new Date(), salt).map(line).join(', ') || 'none';
  console.log(`${date} (JST ${at(hour)}): ${tasks.length ? tasks.join(' + ') : 'none'}`);
  console.log(`today's plan: ${today}${anyHour ? ' (--any-hour: ignoring the hour)' : ''}`);
  console.log(`queue: ${writable} writable topic(s)`);
  if (starved) console.log('no topic for the unmet travel-affiliate quota');
  if (writable === 0 && tasks.includes('discover')) console.log('queue is empty → discover runs instead of the writer');
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `tasks=${JSON.stringify(tasks)}\n`);
} else {
  console.log(`queue: ${writable} writable topic(s)${writable === 0 ? ' — discover stands in for the writer until one appears' : ''}`);
  for (const d of planDays(14, new Date(), salt)) {
    console.log(`${d.date} ${DAY[d.isoDay]}: ${d.plan.map(line).join(', ') || '—'}`);
  }
}
