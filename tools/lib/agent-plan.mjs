// План запусков агентов во времени. updater и discover получают слот КАЖДЫЙ день: без человека в цикле очередь
// тем должна пополняться постоянно (discover только предлагает темы — дешёвая модель). writer — только по рабочим
// дням (пн–пт): правило владельца — 5 статей в неделю, по одной в рабочий день (`WORKDAY_ONLY`). Время старта —
// случайный час в окне японских рабочих часов (`WINDOW`), свой у каждой задачи и свой на каждый день. Выбор
// детерминирован по дате (+ `AGENT_PLAN_SALT`), поэтому повторный запуск в тот же час даёт тот же ответ.
//
// GitHub Actions не умеет «cron в случайное время», поэтому schedule.yml стреляет каждый час внутри окна
// (`0 0-8 * * *` = 09:00–17:00 JST), а plan-шаг решает, чей это час. Задержка cron внутри часа безопасна:
// сверяется только час. Если GitHub отложил запуск на следующий час, этот слот дня просто пропустит —
// тогда агента можно запустить вручную (workflow_dispatch берёт весь план на сегодня).

const TZ_OFFSET_H = 9; // Asia/Tokyo, без летнего времени
export const TASKS = ['writer', 'updater', 'discover'];
/** Задачи, которые запускаются каждый день (все три). */
export const DAILY_TASKS = ['writer', 'updater', 'discover'];
/**
 * Задачи, которые получают слот только по рабочим дням (пн–пт): писатель — одна статья в рабочий день, то есть
 * 5 в неделю без выходных выпусков. updater и discover работают и в выходные (факты обновляются, очередь полна).
 */
export const WORKDAY_ONLY = ['writer'];
/**
 * Окно старта в часах JST (включительно): 09:00–17:00 — рабочие часы 9–18, чтобы запуск не начинался вечером.
 * Меняя окно, не забудь поправить cron в .github/workflows/schedule.yml (`0 0-8 * * *` = 09:00–17:00 JST).
 */
export const WINDOW = { from: 9, to: 17 };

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

/**
 * Слот на день: [{ task, hour }] — по одному часу на каждую задачу из DAILY_TASKS; в выходные workday-задачи
 * выпадают (`WORKDAY_ONLY`). Часы старта не повторяются внутри дня, порядок задач стабилен (TASKS).
 */
export function dayPlan(now = new Date(), salt = '') {
  const { date, isoDay } = jstInfo(now);
  const r = rng(`${date}:${salt}`);
  const hours = [];
  for (let h = WINDOW.from; h <= WINDOW.to; h++) hours.push(h);
  const takeHour = () => hours.splice(Math.floor(r() * hours.length), 1)[0];
  // Часы разыгрываются для всех задач (план рабочего дня при этом не меняется), и только потом снимаются
  // задачи выходного дня — так рабочие дни остаются ровно такими же, какими были до этого правила.
  const workday = isoDay <= 5;
  return DAILY_TASKS.map((task) => ({ task, hour: takeHour() }))
    .filter((s) => workday || !WORKDAY_ONLY.includes(s.task));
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

/**
 * Страховка от голодной очереди. Если доступных тем нет (`writable === 0`), writer в этом часу всё равно
 * пропустит себя на pre-check — поэтому вместо него запускаем discover. Кроме собственного слота discover это
 * происходит в первый час окна, чтобы тема успела появиться к слоту writer'а в том же дне (иначе пустой день).
 * Чистая функция: очередь и policy читает CLI, здесь — только решение.
 *
 * @param {string[]} tasks задачи, чей час наступил
 * `quotaStarved`: темы есть, но ни одной для незакрытой квоты «про тревел-аффилиатку» — writer остаётся, а discover
 * добавляется в первый час окна.
 *
 * @param {{ hour: number, writable: number, discoveryEnabled: boolean, quotaStarved: boolean }} ctx
 */
export function rescueTasks(tasks, { hour = 0, writable = 1, discoveryEnabled = false, quotaStarved = false } = {}) {
  if (writable > 0) {
    return quotaStarved && discoveryEnabled && hour === WINDOW.from && !tasks.includes('discover') ? [...tasks, 'discover'] : tasks;
  }
  const withoutWriter = tasks.filter((t) => t !== 'writer');
  if (!discoveryEnabled) return withoutWriter;
  if (hour !== WINDOW.from && !tasks.includes('writer')) return withoutWriter;
  return withoutWriter.includes('discover') ? withoutWriter : [...withoutWriter, 'discover'];
}
