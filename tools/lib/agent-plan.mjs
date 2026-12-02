// План запусков агентов во времени. Writer и updater получают слот КАЖДЫЙ день, discover — 1–2 будних дня
// в неделю (как раньше, он только предлагает темы). Время старта — случайный час в окне японских рабочих часов
// (`WINDOW`), свой у каждой задачи и свой на каждый день. Выбор детерминирован по дате (+ `AGENT_PLAN_SALT`),
// поэтому повторный запуск в тот же час даёт тот же ответ.
//
// GitHub Actions не умеет «cron в случайное время», поэтому schedule.yml стреляет каждый час внутри окна
// (`0 0-8 * * *` = 09:00–17:00 JST), а plan-шаг решает, чей это час. Задержка cron внутри часа безопасна:
// сверяется только час. Если GitHub отложил запуск на следующий час, этот слот дня просто пропустит —
// тогда агента можно запустить вручную (workflow_dispatch берёт весь план на сегодня).

const TZ_OFFSET_H = 9; // Asia/Tokyo, без летнего времени
export const TASKS = ['writer', 'updater', 'discover'];
/** Задачи, которые запускаются каждый день. */
export const DAILY_TASKS = ['writer', 'updater'];
/**
 * Окно старта в часах JST (включительно): 09:00–17:00 — рабочие часы 9–18, чтобы запуск не начинался вечером.
 * Меняя окно, не забудь поправить cron в .github/workflows/schedule.yml (`0 0-8 * * *` = 09:00–17:00 JST).
 */
export const WINDOW = { from: 9, to: 17 };
const WEEKDAYS = [1, 2, 3, 4, 5]; // пн–пт (ISO: 1 = понедельник) — дни для discover

/** Дата и время в Японии: { date: 'YYYY-MM-DD', isoYear, isoWeek, isoDay, hour } */
export function jstInfo(now = new Date()) {
  const t = new Date(now.getTime() + TZ_OFFSET_H * 3600_000); // поля UTC этой даты = время в Японии
  const date = t.toISOString().slice(0, 10);
  const isoDay = t.getUTCDay() || 7;
  const thursday = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 4 - isoDay));
  const isoYear = thursday.getUTCFullYear();
  const isoWeek = Math.ceil(((thursday - Date.UTC(isoYear, 0, 1)) / 86400000 + 1) / 7);
  return { date, isoYear, isoWeek, isoDay, hour: t.getUTCHours() };
}

/** Детерминированный генератор случайных чисел от строки (FNV-1a → mulberry32). */
function rng(seedText) {
  let h = 2166136261;
  for (const c of seedText) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** n (1 либо 2, решает сам) различных случайных будних дней. */
function pickDays(r) {
  const n = r() < 0.5 ? 1 : 2;
  const pool = [...WEEKDAYS];
  const days = [];
  for (let i = 0; i < n; i++) days.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
  return days;
}

/** Будние дни недели, на которые выпадает discover (1–2, детерминированно по ISO-неделе). */
function discoverDays(isoYear, isoWeek, salt) {
  return pickDays(rng(`${isoYear}-W${isoWeek}:discover:${salt}`));
}

/**
 * Слот на день: [{ task, hour }] — writer и updater всегда, discover — только в свои дни недели.
 * Часы старта не повторяются внутри дня, порядок задач стабилен (TASKS).
 */
export function dayPlan(now = new Date(), salt = '') {
  const { date, isoYear, isoWeek, isoDay } = jstInfo(now);
  const r = rng(`${date}:${salt}`);
  const hours = [];
  for (let h = WINDOW.from; h <= WINDOW.to; h++) hours.push(h);
  const takeHour = () => hours.splice(Math.floor(r() * hours.length), 1)[0];
  const plan = DAILY_TASKS.map((task) => ({ task, hour: takeHour() }));
  if (discoverDays(isoYear, isoWeek, salt).includes(isoDay)) plan.push({ task: 'discover', hour: takeHour() });
  return plan;
}

/** Задачи, чей час наступил прямо сейчас (время Японии): [] | ['writer'] | ['writer','updater'] | … */
export function tasksFor(now = new Date(), salt = '') {
  const { hour } = jstInfo(now);
  return dayPlan(now, salt).filter((s) => s.hour === hour).map((s) => s.task);
}

/** План на `count` дней вперёд (включая сегодня). */
export function planDays(count = 14, now = new Date(), salt = '') {
  return Array.from({ length: count }, (_, i) => {
    const at = new Date(now.getTime() + i * 86400_000);
    const { date, isoDay } = jstInfo(at);
    return { date, isoDay, plan: dayPlan(at, salt) };
  });
}
