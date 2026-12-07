// Quantum Agent: times post-quantum signatures and builds BIP-360 style outputs for the test chain.
import { schnorr } from '@noble/curves/secp256k1.js';
import { SCHEMES, SCHEME_IDS } from '../core/pq.mjs';
import { sha256, hex, unhex, pushData, compactSize, tapLeafHash, tapBranchHash, segwitEncode } from '../core/btc.mjs';
import { mempool } from '../core/http.mjs';
import { regtestUp } from '../core/regtest.mjs';

const ROUNDTRIP = ['ml-dsa-44', 'falcon-512', 'slh-dsa-128s'];
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const ms = (n) => (n >= 100 ? Math.round(n) : n >= 10 ? Number(n.toFixed(1)) : Number(n.toFixed(2)));
const num = (n) => n.toLocaleString('en-US');

// Weight of a one-input, two-output spend of a P2MR output whose leaf is <public key> OP_CHECKSIG, tree depth 1.
export function spendWeight(pubLen, sigLen) {
  const base = 4 + 1 + 41 + 1 + 2 * 43 + 4;
  const leaf = pushData(Buffer.alloc(pubLen)).length + 1;
  const witness = 1 + compactSize(sigLen).length + sigLen + compactSize(leaf).length + leaf + 1 + 33;
  return base * 4 + 2 + witness;
}
const BLOCK_ROOM = 3996000; // 4,000,000 weight units minus room for the miner's own transaction

async function benchmark(ctx) {
  const i = ctx.mem.next ?? 0;
  const id = SCHEME_IDS[i % SCHEME_IDS.length];
  ctx.mem.next = i + 1;
  const s = SCHEMES[id];
  let tip = null;
  try { tip = await mempool.tipHash(); } catch { /* offline: still benchmark */ }
  const message = sha256(Buffer.from('grok-core benchmark ' + (tip || new Date().toISOString())));
  const tk = [], ts = [], tv = [];
  let keys, sig;
  for (let k = 0; k < s.iterations; k++) {
    const a = performance.now();
    keys = s.keygen();
    const b = performance.now();
    sig = s.sign(message, keys.secretKey);
    const c = performance.now();
    if (!s.verify(sig, message, keys.publicKey)) throw new Error(`${s.name} produced a signature that does not verify`);
    const d = performance.now();
    tk.push(b - a); ts.push(c - b); tv.push(d - c);
    await new Promise((r) => setImmediate(r)); // let the server answer requests between runs
  }
  const weight = spendWeight(keys.publicKey.length, sig.length);
  const baseline = spendWeight(32, 64);
  const file = `quantum/bench/${id}.json`;
  ctx.save(file, { scheme: id, message: hex(message), publicKey: hex(keys.publicKey), signature: hex(sig) });
  const data = {
    scheme: id, name: s.name, family: s.family, quantumSafe: s.quantumSafe, iterations: s.iterations,
    pubBytes: keys.publicKey.length, sigBytes: sig.length,
    keygenMs: ms(median(tk)), signMs: ms(median(ts)), verifyMs: ms(median(tv)),
    spendWeight: weight, spendsPerBlock: Math.floor(BLOCK_ROOM / weight), schnorrSpendsPerBlock: Math.floor(BLOCK_ROOM / baseline),
    tip, file, sigSha256: hex(sha256(sig)),
  };
  ctx.emit('benchmark', `${s.name}: ${num(sig.length)}-byte signature, signs in ${data.signMs} ms, verifies in ${data.verifyMs} ms`,
    `Median of ${s.iterations} run${s.iterations === 1 ? '' : 's'} on this machine, signing a message tied to the newest Bitcoin block. ` +
    `A one-input spend would weigh ${num(weight)} units, so about ${num(data.spendsPerBlock)} fit in a block` +
    (id === 'schnorr' ? '.' : ` (Schnorr in the same output type: ${num(data.schnorrSpendsPerBlock)}).`), data);
  ctx.commit(`Benchmark ${s.name}: sign ${data.signMs} ms, verify ${data.verifyMs} ms, ${sig.length}-byte signature`);
}

// Build a two-leaf Merkle tree: one leaf for the post-quantum key, one classical fallback leaf.
// BIP-360 warns that a one-leaf tree would be spendable by anyone, so the tree always has depth 1.
function startRoundTrip(ctx) {
  const n = ctx.mem.roundTrips ?? 0;
  const scheme = ROUNDTRIP[n % ROUNDTRIP.length];
  ctx.mem.roundTrips = n + 1;
  const s = SCHEMES[scheme];
  const keys = s.keygen();
  const leafPq = Buffer.concat([pushData(Buffer.from(keys.publicKey)), Buffer.from([0xac])]);
  const fallback = schnorr.getPublicKey(schnorr.utils.randomSecretKey());
  const leafClassic = Buffer.concat([Buffer.from([0x20]), Buffer.from(fallback), Buffer.from([0xac])]);
  const hPq = tapLeafHash(leafPq), hClassic = tapLeafHash(leafClassic);
  const root = tapBranchHash(hPq, hClassic);
  const address = segwitEncode('bcrt', 2, root);
  const rt = 'rt' + (n + 1);
  ctx.mem.inflight = { rt, scheme, secretKey: hex(keys.secretKey), leaf: hex(leafPq), control: hex(Buffer.concat([Buffer.from([0xc1]), hClassic])), root: hex(root), address, at: Date.now() };
  ctx.post('core', 'fund-p2mr', { rt, scheme, address, root: hex(root) });
  ctx.emit('task', `Built a quantum-safe output with ${s.name} and asked the Core Agent to fund it`,
    `Pay-to-Merkle-Root as BIP-360 describes it: SegWit version 2, no key path. The tree has two leaves, a ${num(keys.publicKey.length)}-byte ${s.name} key and a classical fallback. Test address ${address}.`,
    { rt, scheme, address, root: hex(root), leafBytes: leafPq.length, to: 'core' });
}

function signSpend(ctx, task) {
  const f = ctx.mem.inflight;
  if (!f || f.rt !== task.payload.rt) return ctx.log(`Got a signing request for ${task.payload.rt}, which I no longer hold a key for.`);
  const s = SCHEMES[f.scheme];
  const sig = s.sign(unhex(task.payload.spendTxid), unhex(f.secretKey));
  ctx.post('core', 'spend-p2mr', { rt: f.rt, scheme: f.scheme, signature: hex(sig), leaf: f.leaf, control: f.control, root: f.root });
  ctx.emit('task', `Signed the spend with ${s.name} and handed it back to the Core Agent`,
    `${num(sig.length)}-byte signature over the spending transaction's id ${task.payload.spendTxid.slice(0, 16)}…. The test key is now deleted.`,
    { rt: f.rt, scheme: f.scheme, sigBytes: sig.length, to: 'core' });
  delete ctx.mem.inflight;
}

export default {
  id: 'quantum',
  name: 'Quantum Agent',
  role: 'Post-quantum signatures',
  objective: "Measure post-quantum signatures against today's Schnorr, and prove a quantum-safe output end to end on the test chain.",
  everyMs: 4 * 60e3,
  async run(ctx) {
    for (const t of ctx.tasks) if (t.kind === 'sign-spend') signSpend(ctx, t);
    await benchmark(ctx);
    const stale = ctx.mem.inflight && Date.now() - ctx.mem.inflight.at > 30 * 60e3;
    if (regtestUp() && (!ctx.mem.inflight || stale) && (ctx.mem.next - 1) % 3 === 0) startRoundTrip(ctx);
  },
};
