// Security Agent: counts coins paid to visible public keys, and watches Bitcoin Core releases and advisories.
import { get, mempool } from '../core/http.mjs';
import { coreVersion } from '../core/regtest.mjs';
import { setFact } from '../core/store.mjs';

const num = (n) => n.toLocaleString('en-US');
// Output types whose public key is on the chain from the moment they are paid.
const VISIBLE = new Set(['v1_p2tr', 'p2pk', 'multisig']);

export function census(txs) {
  const c = { outputs: 0, sats: 0, visibleOutputs: 0, visibleSats: 0, byType: {} };
  for (const tx of txs) {
    if (tx.vin.some((i) => i.is_coinbase)) continue;
    for (const o of tx.vout) {
      if (o.scriptpubkey_type === 'op_return') continue;
      c.outputs++;
      c.sats += o.value;
      c.byType[o.scriptpubkey_type] = (c.byType[o.scriptpubkey_type] || 0) + 1;
      if (VISIBLE.has(o.scriptpubkey_type)) { c.visibleOutputs++; c.visibleSats += o.value; }
    }
  }
  return c;
}

async function blockCensus(ctx) {
  const tip = await mempool.tipHash();
  if (ctx.mem.lastBlock === tip) return ctx.log('No new Bitcoin block since my last count.');
  const block = await mempool.block(tip);
  const c = census(await mempool.blockTxs(tip, 4));
  ctx.mem.lastBlock = tip;
  if (!c.outputs) return;
  ctx.emit('finding', `Block ${num(block.height)}: ${c.visibleOutputs} of ${c.outputs} sampled outputs were paid to a visible public key`,
    `Those outputs hold ${(c.visibleSats / 1e8).toFixed(4)} of the ${(c.sats / 1e8).toFixed(4)} BTC in the sample. ` +
    'A visible key (Taproot, old pay-to-public-key, bare multisig) is what a future quantum computer would attack first; hashed address types hide the key until the coins are spent.',
    { block: { hash: tip, height: block.height, txCount: block.tx_count }, census: c });
  ctx.save('security/latest-census.json', { block: block.height, hash: tip, ...c });
  ctx.commit(`Key exposure count for block ${block.height}: ${c.visibleOutputs}/${c.outputs} outputs`);
}

async function watchRelease(ctx) {
  const res = await get('https://api.github.com/repos/bitcoin/bitcoin/releases/latest', { etag: ctx.mem.releaseEtag, headers: { accept: 'application/vnd.github+json' } });
  if (res.status === 304) return;
  ctx.mem.releaseEtag = res.etag;
  const tag = res.data.tag_name;
  if (ctx.mem.release === tag) return;
  const lab = coreVersion();
  const same = lab && lab.startsWith(tag.replace(/^v/, ''));
  ctx.emit('finding', `Bitcoin Core's newest release is ${tag}`,
    `Published ${res.data.published_at.slice(0, 10)}. ` + (lab ? `The lab node runs ${lab}${same ? ', so the tests here reflect current rules.' : ', which is behind: test results may not match the newest rules.'}` : 'The lab node is not running.'),
    { release: tag, published: res.data.published_at, lab, url: res.data.html_url });
  ctx.mem.release = tag;
  setFact('coreRelease', { tag, published: res.data.published_at });
}

async function watchAdvisories(ctx) {
  if (ctx.mem.advisoriesAt && Date.now() - ctx.mem.advisoriesAt < 6 * 3600e3) return;
  const html = (await get('https://bitcoincore.org/en/security-advisories/', { as: 'text' })).data;
  ctx.mem.advisoriesAt = Date.now();
  const found = [...html.matchAll(/<a href="(\/en\/20\d{2}\/[^"]+)"[^>]*>\s*(CVE-\d{4}-\d+)/g)].map((m) => ({ path: m[1], cve: m[2] }));
  if (!found.length) return ctx.log('Could not read the Bitcoin Core advisory list this round.');
  const seen = (ctx.mem.advisories ??= []);
  const fresh = found.filter((a) => !seen.includes(a.cve));
  if (!seen.length) {
    ctx.emit('source', `Now tracking ${found.length} published Bitcoin Core security advisories`, 'From bitcoincore.org. Any new advisory will show up here as a finding.', { advisories: found.length, url: 'https://bitcoincore.org/en/security-advisories/' });
  } else {
    for (const a of fresh) ctx.emit('finding', `New Bitcoin Core security advisory: ${a.cve}`, 'Published on bitcoincore.org.', { cve: a.cve, url: 'https://bitcoincore.org' + a.path });
  }
  seen.push(...fresh.map((a) => a.cve));
  setFact('advisories', { count: seen.length, checked: new Date().toISOString() });
}

export default {
  id: 'security',
  name: 'Security Agent',
  role: 'Key exposure and node advisories',
  objective: 'Track how many coins sit behind visible public keys, and catch every new Bitcoin Core release and security advisory.',
  everyMs: 9 * 60e3,
  async run(ctx) {
    for (const [what, job] of [['the newest block', blockCensus], ['the release feed', watchRelease], ['the advisory list', watchAdvisories]]) {
      try { await job(ctx); } catch (e) { ctx.log(`Could not read ${what}: ${e.message}`); }
    }
  },
};
