// Ремонт JSON после правок агента. Две независимые причины поломки встречались на практике:
//  (a) типографские кавычки “ ” вместо ASCII " на месте JSON-разделителей — у ключей (“key”: ) и/или
//      у границ строковых значений (: “текст”,);
//  (b) внутри значения — незаэкранированная ASCII-кавычка ("…Singapore Airlines "SQ Wanderlust"…"),
//      которой агент процитировал название, не подумав, что это ломает саму JSON-строку.
//
// Контент легитимно содержит “ ” как обычную типографику ВНУТРИ текста (87+ случаев в опубликованных статьях,
// в том числе в самом начале/конце предложения — «…“you can’t earn”, but…» выглядит ровно как разделитель, но
// это настоящая цитата). Различить «кавычка как разделитель» и «кавычка как типографика» по контексту ненадёжно.
// Но в этом формате (отступ 1 у JSON.stringify) каждое строковое значение, каким бы длинным оно ни было, лежит
// на своей строке целиком — поэтому вместо контекстных догадок берём ПЕРВЫЙ и ПОСЛЕДНИЙ символ именно значения
// (после пропуска `"key": `, если он есть, и конечной запятой): если это кривая кавычка — чиним (а); если же
// формат самого значения уже корректный (оба края — ASCII "), но внутри остался «голый» незаэкранированный "
// — экранируем его (б): это всегда безопасно и однозначно (валидный JSON никогда не содержит такого внутри
// строки), и не меняет итоговый текст — только его JSON-кодировку.
//
// Чиним только строки, которых не было в содержимом файла на начало запуска (`baseText`) дословно — лишняя
// осторожность (по конструкции выше она и не обязательна: на уже-валидной чужой строке менять всё равно нечего).
// Без `baseText` (например report.json — агент пишет его с нуля, в git его не существует) правим все строки.
//
// Если после ремонта JSON всё равно не разбирается, текст возвращается как был (гейт отклонит результат).

const parses = (t) => { try { JSON.parse(t); return true; } catch { return false; } };
const CURLY_DOUBLE = /[“”„‟]/;
const KEY_PREFIX = /^"[A-Za-z_][A-Za-z0-9_]*"\s*:\s*/; // "ключ":  — ключи в этой схеме всегда ASCII-идентификаторы

/** “key”: → "key": на одной строке — ключи всегда ASCII, поэтому однозначно. */
function fixKeyOnLine(line) {
  let fixed = 0;
  const out = line.replace(/[“”„‟]([A-Za-z_][A-Za-z0-9_]*)[“”„‟](\s*:)/, (_, key, colon) => { fixed++; return `"${key}"${colon}`; });
  return { line: out, fixed };
}

/** Границы значения на строке: позиция первого и последнего символа после "ключ": и до конечной запятой. */
function valueBounds(line) {
  const leadWs = /^\s*/.exec(line)[0].length;
  let end = line.length;
  while (end > leadWs && /\s/.test(line[end - 1])) end--;
  if (end > leadWs && line[end - 1] === ',') end--;
  while (end > leadWs && /\s/.test(line[end - 1])) end--;

  const body = line.slice(leadWs, end);
  const keyMatch = KEY_PREFIX.exec(body);
  const start = leadWs + (keyMatch ? keyMatch[0].length : 0);
  return { start, end }; // [start, end) — end не включает конечную запятую/пробелы
}

/** Первый и последний символ значения — если кривая кавычка, чиним (а). */
function fixValueEdgesOnLine(line) {
  const { start, end } = valueBounds(line);
  if (start >= end) return { line, fixed: 0 };

  let fixed = 0;
  let out = line;
  const lastIdx = end - 1;
  if (lastIdx > start && CURLY_DOUBLE.test(out[lastIdx])) { out = out.slice(0, lastIdx) + '"' + out.slice(lastIdx + 1); fixed++; }
  if (CURLY_DOUBLE.test(out[start])) { out = out.slice(0, start) + '"' + out.slice(start + 1); fixed++; }
  return { line: out, fixed };
}

/**
 * Если значение уже правильно ограничено ASCII-кавычками (после fixValueEdgesOnLine), но внутри остался «голый»
 * незаэкранированный " — экранируем (б). Не трогает уже заэкранированные \" (не удваивает экранирование).
 */
function escapeInteriorQuotesOnLine(line) {
  const { start, end } = valueBounds(line);
  if (start >= end - 1 || line[start] !== '"' || line[end - 1] !== '"') return { line, fixed: 0 }; // не строка-значение

  let fixed = 0;
  let out = line.slice(0, start + 1);
  for (let i = start + 1; i < end - 1; i++) {
    if (line[i] === '"' && line[i - 1] !== '\\') { out += '\\"'; fixed++; }
    else out += line[i];
  }
  out += line.slice(end - 1);
  return { line: out, fixed };
}

/** @returns {{text: string, fixed: number, ok: boolean}} */
export function repairJsonText(text, baseText = null) {
  if (parses(text)) return { text, fixed: 0, ok: true };

  const baseLines = baseText !== null ? new Set(baseText.split('\n')) : null;
  const lines = text.split('\n');
  let fixed = 0;

  for (let i = 0; i < lines.length; i++) {
    if (baseLines && baseLines.has(lines[i])) continue; // дословно как в начале запуска — не трогаем
    let line = lines[i];
    for (const step of [fixKeyOnLine, fixValueEdgesOnLine, escapeInteriorQuotesOnLine]) {
      const r = step(line);
      line = r.line;
      fixed += r.fixed;
    }
    lines[i] = line;
  }

  const candidate = lines.join('\n');
  return { text: candidate, fixed, ok: parses(candidate) };
}
