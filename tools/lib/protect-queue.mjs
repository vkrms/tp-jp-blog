// Поля очереди, которыми владеет код (docs/spec-autonomy.md, §6.4): после любого агента они берутся из базового коммита.
// 2026-12-24 discover испортил строку в blocked_topics — агент не должен этого уметь.
const WRITER_FIELDS = ['status', 'reason', 'published_slug', 'published_at', 'sources_used'];

// 2026-12-25 discover дописал темы не в `queue`, а в соседний список; список восстановили, и темы молча пропали.
const CODE_LISTS = ['blocked_topics', 'dropped_topics'];
const isProposal = (r) => Boolean(r?.keyword && r.topic && ['proposed', 'idea'].includes(r.status) && Array.isArray(r.sources_planned));

/** Новые темы, которые discover по ошибке положил в список, принадлежащий коду. */
export function misplacedProposals(base, next) {
  const seen = new Set([...base.queue, ...next.queue].map((q) => q.keyword));
  return CODE_LISTS.flatMap((k) => (Array.isArray(next[k]) ? next[k] : []))
    .filter((r) => isProposal(r) && !seen.has(r.keyword) && seen.add(r.keyword));
}

export function protectQueue(base, next, task) {
  const before = new Map(base.queue.map((q) => [q.keyword, q]));
  const incoming = task === 'discover' ? [...next.queue, ...misplacedProposals(base, next)] : next.queue;
  const rows = incoming.map((row) => {
    const old = before.get(row.keyword);
    if (!old) {
      const { published_slug: _s, published_at: _d, ...fresh } = row;
      // writer может дописать published_slug своей строке, только если она уже была в очереди
      return { ...fresh, status: ['proposed', 'idea'].includes(row.status) ? row.status : 'proposed' };
    }
    if (task !== 'writer') return old;
    const out = { ...old };
    if (['published', 'held'].includes(row.status)) for (const f of WRITER_FIELDS) if (f in row) out[f] = row[f];
    return out;
  });
  const present = new Set(rows.map((q) => q.keyword));
  const restored = base.queue.filter((q) => !present.has(q.keyword));
  const out = { ...next, queue: [...rows, ...restored] };
  for (const k of ['_comment', 'blocked_topics']) if (k in base) out[k] = base[k];
  if ('dropped_topics' in base) out.dropped_topics = base.dropped_topics;
  else delete out.dropped_topics;
  return out;
}
