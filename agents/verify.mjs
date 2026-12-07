// Verification Agent: re-checks the other agents' work with different code or a different source.
import { events, verified, facts } from '../core/store.mjs';
import { SCHEMES } from '../core/pq.mjs';
import { readFile } from '../core/gitws.mjs';
import { get } from '../core/http.mjs';
import { rpc, regtestUp } from '../core/regtest.mjs';
import { unhex, hex, checkHeader, p2mrRootFromSpend, p2mrScript } from '../core/btc.mjs';

const num = (n) => n.toLocaleString('en-US');
const NAMES = { quantum: 'Quantum Agent', core: 'Core Agent', privacy: 'Privacy Agent', security: 'Security Agent', research: 'Research Agent' };

const checkable = (e) =>
  e.type === 'benchmark' ||
  (e.type === 'tx' && e.data.kind === 'p2mr-spend') ||
  (e.type === 'finding' && e.data.block?.hash) ||
  ((e.type === 'source' || e.type === 'finding') && e.data.repo && e.data.head);

async function checkBenchmark(e) {
  const f = JSON.parse(readFile(e.data.file));
  const s = SCHEMES[e.data.scheme];
  const sig = unhex(f.signature), pub = unhex(f.publicKey);
  const ok = s.verify(sig, unhex(f.message), pub) && sig.length === e.data.sigBytes && pub.length === e.data.pubBytes;
  return { pass: ok, method: 'signature re-verified from the committed file',
    title: `${s.name} benchmark ${ok ? 'holds' : 'does not hold'}: the committed signature ${ok ? 'verifies' : 'fails'}`,
    body: `Loaded ${e.data.file} from the workspace, checked the ${num(sig.length)}-byte signature against the ${num(pub.length)}-byte public key, and compared both sizes with the report.` };
}

async function checkP2mrSpend(e) {
  if (!regtestUp()) return null;
  if (facts.chainRebuiltAt && e.t < facts.chainRebuiltAt) return 'gone';
  const tx = await rpc('getrawtransaction', [e.data.txid, true, e.data.block]);
  const fund = await rpc('getrawtransaction', [tx.vin[0].txid, true]);
  const spentScript = fund.vout[tx.vin[0].vout].scriptPubKey.hex;
  const [sig, leaf, control] = tx.vin[0].txinwitness.map(unhex);
  // The leaf is <push public key> OP_CHECKSIG: strip the push header and the final opcode.
  const head = leaf[0] < 0x4c ? 1 : leaf[0] === 0x4c ? 2 : 3;
  const pub = leaf.subarray(head, leaf.length - 1);
  const s = SCHEMES[e.data.scheme];
  const rootOk = hex(p2mrScript(p2mrRootFromSpend(leaf, control))) === spentScript;
  const sigOk = s.verify(sig, unhex(e.data.txid), pub);
  const sizeOk = tx.weight === e.data.weight && tx.confirmations >= 1;
  const pass = rootOk && sigOk && sizeOk;
  return { pass, method: 'witness pulled from the mined transaction and checked off chain',
    title: `${s.name} spend ${pass ? 'checks out' : 'fails the check'}: ${sigOk ? 'signature valid' : 'signature invalid'}, ${rootOk ? 'Merkle root matches' : 'Merkle root does not match'}`,
    body: `Read transaction ${e.data.txid.slice(0, 16)}… back from the test node, rebuilt the Merkle root from the leaf and control block, and verified the ${num(sig.length)}-byte signature over the transaction id. The node itself checks none of this today. Weight reported ${num(e.data.weight)}, node says ${num(tx.weight)}.` };
}

const blockCache = new Map();
async function checkBlock(e) {
  const { hash, height, txCount } = e.data.block;
  if (!blockCache.has(hash)) {
    const header = (await get(`https://blockstream.info/api/block/${hash}/header`, { as: 'text' })).data.trim();
    const meta = (await get(`https://blockstream.info/api/block/${hash}`)).data;
    blockCache.set(hash, { header, meta });
    if (blockCache.size > 20) blockCache.delete(blockCache.keys().next().value);
  }
  const { header, meta } = blockCache.get(hash);
  const h = checkHeader(header);
  const pass = h.ok && h.hash === hash && meta.height === height && meta.tx_count === txCount;
  return { pass, method: 'block header fetched from a second source, proof of work recomputed',
    title: `Block ${num(height)} ${pass ? 'confirmed' : 'not confirmed'} from a second source`,
    body: `Fetched the 80-byte header from blockstream.info, hashed it twice here and compared: ${h.hash === hash ? 'hash matches' : 'hash differs'}, proof of work ${h.ok ? 'meets' : 'misses'} its target, ${num(meta.tx_count)} transactions ${meta.tx_count === txCount ? 'matches' : 'differs from'} the ${NAMES[e.agent] || e.agent}'s report.` };
}

async function checkCommit(e) {
  const res = await fetch(`https://github.com/${e.data.repo}/commit/${e.data.head}.patch`, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (res.status !== 200 && res.status !== 404) return null;
  const pass = res.status === 200;
  return { pass, method: 'commit looked up on github.com outside the API',
    title: `Commit ${e.data.head.slice(0, 7)} ${pass ? 'exists' : 'not found'} in ${e.data.repo}`,
    body: `Asked github.com directly for the commit the Research Agent reported. Answer: ${res.status}.` };
}

export default {
  id: 'verify',
  name: 'Verification Agent',
  role: 'Independent re-checks',
  objective: 'Trust nothing the other agents report until it has been checked again with different code or a second source.',
  everyMs: 3 * 60e3,
  async run(ctx) {
    const queue = events.slice(-400).filter((e) => e.agent !== 'verify' && checkable(e) && !verified.has(e.id) && !(ctx.mem.skipped ??= {})[e.id]);
    if (!queue.length) return ctx.log('Nothing waiting to be checked.');
    let done = 0;
    for (const e of queue.slice(0, 4)) {
      let r = null;
      try {
        r = e.type === 'benchmark' ? await checkBenchmark(e)
          : e.type === 'tx' ? await checkP2mrSpend(e)
          : e.data.block ? await checkBlock(e)
          : await checkCommit(e);
      } catch (err) {
        ctx.log(`Could not check "${e.title.slice(0, 60)}" this round: ${err.message}`);
        ctx.mem.tries = { ...(ctx.mem.tries || {}), [e.id]: (ctx.mem.tries?.[e.id] || 0) + 1 };
        if (ctx.mem.tries[e.id] >= 3) ctx.mem.skipped[e.id] = 1;
      }
      if (r === 'gone') { ctx.mem.skipped[e.id] = 1; continue; }
      if (!r) continue;
      ctx.emit('verification', r.title, r.body, { target: e.id, targetAgent: e.agent, targetTitle: e.title, pass: r.pass, method: r.method });
      done++;
    }
    if (queue.length > 4) ctx.log(`${queue.length - 4} more report${queue.length - 4 === 1 ? '' : 's'} waiting for a check.`);
    if (!done && queue.length) ctx.log('No check could be completed this round.');
  },
};
