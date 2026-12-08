// Carry the visitor's incoming query params (UTM, ad click IDs, any other tracking param) over to
// Travelpayouts links, so the landing page receives the same attribution the blog did. The site is
// static, so the links are built without the visitor's params; this script appends them at load.
//
// Params are remembered per tab (sessionStorage) and reused on later pages of the same visit, so a
// visitor who lands on one page and clicks an outbound link on another keeps the attribution.
// A fresh external arrival (referrer outside the site) resets what is remembered, so stale params
// from an earlier visit in the same tab do not stick.
//
// Only Travelpayouts links that already carry our `tp_place` are touched (see `withTpPlace` in
// i18n/ui.ts). A param already present on the link wins over the visitor's; `tp_place` and PII are
// never copied.

const TP_HOST = 'travelpayouts.com';
const STORAGE_KEY = 'tp-landing-params';
// `tp_place` is ours (the link already has it) and `email` is PII (analytics.ts redacts it too).
const NEVER_COPY = new Set(['tp_place', 'email']);

type Params = Record<string, string>;

const collect = (search: string): Params => {
  const out: Params = {};
  new URLSearchParams(search).forEach((value, key) => {
    if (key && value && !NEVER_COPY.has(key)) out[key] = value;
  });
  return out;
};

const readStored = (): Params => {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Params = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key && typeof value === 'string' && value && !NEVER_COPY.has(key)) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
};

const writeStored = (params: Params): void => {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(params));
  } catch {
    // Private mode or a full store: attribution is best-effort and must never break the page.
  }
};

// A same-site referrer means an internal navigation, so the remembered params still belong to this
// visit. An empty or external referrer is a new arrival.
const isInternalReferrer = (): boolean => {
  if (!document.referrer) return false;
  try {
    return new URL(document.referrer).origin === location.origin;
  } catch {
    return false;
  }
};

const isTpLink = (url: URL): boolean => {
  const host = url.hostname.toLowerCase();
  return (host === TP_HOST || host.endsWith('.' + TP_HOST)) && url.searchParams.has('tp_place');
};

const apply = (a: HTMLAnchorElement, params: Params): void => {
  let url: URL;
  try {
    url = new URL(a.href);
  } catch {
    return;
  }
  if (!isTpLink(url)) return;
  const before = url.toString();
  for (const [key, value] of Object.entries(params)) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  const after = url.toString();
  if (after !== before) a.href = after;
};

const run = (): void => {
  const stored = isInternalReferrer() ? readStored() : {};
  // The current address wins over the remembered values (last touch).
  const params = { ...stored, ...collect(location.search) };
  // Always persist: a fresh arrival without params must clear the previous visit's set.
  writeStored(params);
  if (Object.keys(params).length === 0) return;
  document.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => apply(a, params));
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', run, { once: true });
} else {
  run();
}
