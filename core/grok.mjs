// Grok client with a hard daily dollar cap. With the cap at 0 it never touches the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA, config, readJson, writeJson } from './store.mjs';

const LEDGER = path.join(DATA, 'grok-ledger.json');
const BASE_URL = 'https://api.x.ai/v1'; // pinned: never follow an environment override with the configured key
// US dollars per million tokens, read from the key's own /v1/language-models list on 2026-12-07.
const PRICES = {
  'grok-4.3': { in: 1.25, out: 2.5 },
  'grok-4.20-non-reasoning': { in: 1.25, out: 2.5 },
  'grok-4.20-reasoning': { in: 1.25, out: 2.5 },
  'grok-4.5': { in: 2, out: 6 }, 'grok-4.6': { in: 2, out: 6 }, 'grok-4.7': { in: 2, out: 6 },
};
// A reasoning model can spend output tokens on thinking, so the reserve assumes more than max_tokens.
const REASONING_HEADROOM = 4;

const today = () => new Date().toISOString().slice(0, 10);
let reserved = 0;

function ledger() {
  const l = readJson(LEDGER, { day: today(), spentUsd: 0, calls: 0 });
  return l.day === today() ? l : { day: today(), spentUsd: 0, calls: 0 };
}
function readKey() {
  const dir = process.env.KEYS_DIR || path.join(os.homedir(), 'keys', 'xai');
  try { return fs.readFileSync(path.join(dir, 'key.txt'), 'utf8').split(/\r?\n/)[0].trim(); } catch { return ''; }
}

export function grokStatus() {
  const c = config(), l = ledger();
  return { model: c.grokModel, capUsd: c.grokDailyCapUsd, spentTodayUsd: Number(l.spentUsd.toFixed(4)), callsToday: l.calls, enabled: c.grokDailyCapUsd > 0 };
}

// Returns { text, costUsd } or null when the budget does not allow the call.
export async function think({ system, prompt, maxTokens = 500 }, fetchImpl = fetch) {
  const c = config();
  const price = PRICES[c.grokModel];
  if (!(c.grokDailyCapUsd > 0) || !price) return null;
  const worst = ((system.length + prompt.length) / 2.5 / 1e6) * price.in + ((maxTokens * REASONING_HEADROOM) / 1e6) * price.out;
  const l = ledger();
  if (l.spentUsd + reserved + worst > c.grokDailyCapUsd) return null;
  const key = readKey();
  if (!key) return null;
  reserved += worst;
  try {
    const res = await fetchImpl(BASE_URL + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: c.grokModel, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error('xAI answered ' + res.status);
    const j = await res.json();
    const u = j.usage || {};
    const outTokens = (u.completion_tokens || 0) + (u.completion_tokens_details?.reasoning_tokens || 0);
    // If the answer carries no usage numbers, bill the worst case rather than nothing.
    const costUsd = j.usage ? ((u.prompt_tokens || 0) / 1e6) * price.in + (outTokens / 1e6) * price.out : worst;
    const now = ledger();
    writeJson(LEDGER, { day: now.day, spentUsd: now.spentUsd + costUsd, calls: now.calls + 1 });
    const text = j.choices?.[0]?.message?.content?.trim() || '';
    return text ? { text, costUsd } : null;
  } finally {
    reserved -= worst;
  }
}
