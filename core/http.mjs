// Polite HTTP: one request at a time per host, spaced out, with a short cache and ETag support.
const SPACING_MS = { 'mempool.space': 400, 'api.github.com': 400, 'blockstream.info': 400, 'export.arxiv.org': 3100, 'bitcoincore.org': 1000 };
const queues = new Map();
const lastAt = new Map();
const cache = new Map(); // url -> { at, value }
const UA = 'grok-core-research/0.1';

function inLine(host, job) {
  const prev = queues.get(host) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const wait = (lastAt.get(host) || 0) + (SPACING_MS[host] ?? 300) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try { return await job(); } finally { lastAt.set(host, Date.now()); }
  });
  queues.set(host, next);
  return next;
}

// Returns { status, data, etag }. status 304 means "unchanged since the etag you sent".
export async function get(url, { as = 'json', etag, ttlMs = 0, headers = {}, timeoutMs = 20000 } = {}) {
  const hit = cache.get(url);
  if (ttlMs && hit && Date.now() - hit.at < ttlMs) return hit.value;
  const host = new URL(url).host;
  return inLine(host, async () => {
    const h = { 'user-agent': UA, ...headers };
    if (etag) h['if-none-match'] = etag;
    const res = await fetch(url, { headers: h, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 304) return { status: 304, data: null, etag };
    if (!res.ok) {
      const err = new Error(`${host} answered ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = as === 'json' ? await res.json() : await res.text();
    const value = { status: res.status, data, etag: res.headers.get('etag') || undefined };
    if (ttlMs) cache.set(url, { at: Date.now(), value });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return value;
  });
}

const MEMPOOL = 'https://mempool.space/api';
export const mempool = {
  tipHash: async () => (await get(`${MEMPOOL}/blocks/tip/hash`, { as: 'text', ttlMs: 30000 })).data.trim(),
  block: async (hash) => (await get(`${MEMPOOL}/block/${hash}`, { ttlMs: 3600000 })).data,
  // First `pages` pages of 25 transactions. The first transaction of page 0 is the coinbase.
  blockTxs: async (hash, pages = 4) => {
    const out = [];
    for (let p = 0; p < pages; p++) {
      const { data } = await get(`${MEMPOOL}/block/${hash}/txs/${p * 25}`, { ttlMs: 3600000 });
      out.push(...data);
      if (data.length < 25) break;
    }
    return out;
  },
  address: async (addr) => (await get(`${MEMPOOL}/address/${addr}`)).data,
  addressTxs: async (addr) => (await get(`${MEMPOOL}/address/${addr}/txs`)).data,
};
