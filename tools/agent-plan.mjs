// План запусков агентов (tools/lib/agent-plan.mjs).
//   node tools/agent-plan.mjs                     план на 14 дней: дата, день недели и часы слотов (JST)
//   node tools/agent-plan.mjs --today             задачи, чей час наступил сейчас (JSON-массив в $GITHUB_OUTPUT):
//                                                 [] | ["writer"] | ["writer","updater"] | …
//   node tools/agent-plan.mjs --today --any-hour  все задачи на сегодня, без сверки часа (ручной запуск workflow)
// Соль плана: env AGENT_PLAN_SALT (переменная репозитория), чтобы при желании «перетасовать» часы.
import fs from 'node:fs';
import { jstInfo, dayPlan, tasksFor, planDays } from './lib/agent-plan.mjs';

const salt = process.env.AGENT_PLAN_SALT ?? '';
const DAY = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const at = (hour) => `${String(hour).padStart(2, '0')}:00`;
const line = ({ hour, task }) => `${task} ${at(hour)}`;

if (process.argv.includes('--today')) {
  const { date, hour } = jstInfo();
  const anyHour = process.argv.includes('--any-hour');
  const tasks = anyHour ? dayPlan(new Date(), salt).map((s) => s.task) : tasksFor(new Date(), salt);
  const today = dayPlan(new Date(), salt).map(line).join(', ') || 'none';
  console.log(`${date} (JST ${at(hour)}): ${tasks.length ? tasks.join(' + ') : 'none'}`);
  console.log(`today's plan: ${today}${anyHour ? ' (--any-hour: ignoring the hour)' : ''}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `tasks=${JSON.stringify(tasks)}\n`);
} else {
  for (const d of planDays(14, new Date(), salt)) {
    console.log(`${d.date} ${DAY[d.isoDay]}: ${d.plan.map(line).join(', ') || '—'}`);
  }
}
