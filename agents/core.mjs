// Core Agent: runs the private test chain and records what a Bitcoin Core node accepts, refuses or mines.
import { rpc, wrpc, regtestUp, flushChain } from '../core/regtest.mjs';
import { unhex, hex, serializeTx, txid as txidOf, p2mrScript } from '../core/btc.mjs';
import { SCHEMES } from '../core/pq.mjs';

const btc = (sats) => (sats / 1e8).toFixed(8);
const num = (n) => n.toLocaleString('en-US');
const FUND_SATS = 100000, SPEND_FEE_SATS = 5000;

async function biggestCoin() {
  const coins = (await wrpc('listunspent', [1, 9999999])).filter((c) => c.spendable && c.amount >= 1);
  if (!coins.length) throw new Error('the test wallet has no mature coins');
  return coins.sort((a, b) => b.amount - a.amount)[0];
}
// One-input transaction: the given outputs plus change, paying exactly feeSats.
async function craft(outputs, spendSats, feeSats) {
  const coin = await biggestCoin();
  const change = await wrpc('getrawchangeaddress');
  const changeSats = Math.round(coin.amount * 1e8) - spendSats - feeSats;
  const raw = await rpc('createrawtransaction', [[{ txid: coin.txid, vout: coin.vout }], [...outputs, { [change]: btc(changeSats) }]]);
  return (await wrpc('signrawtransactionwithwallet', [raw])).hex;
}
async function test(txHex) {
  const [r] = await rpc('testmempoolaccept', [[txHex], 0]);
  return { allowed: r.allowed, reason: r['reject-reason'] || '', vsize: r.vsize };
}
async function mine(txs) {
  const addr = await wrpc('getnewaddress');
  if (txs) return rpc('generateblock', [addr, txs]);
  return { hash: (await rpc('generatetoaddress', [1, addr]))[0] };
}
// Smallest value in (lo, hi] for which ok(value) is true, assuming ok flips once.
async function bisect(lo, hi, ok) {
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await ok(mid)) hi = mid; else lo = mid;
  }
  return hi;
}
function record(ctx, id, title, expected, observed, body, data = {}) {
  const pass = String(expected) === String(observed);
  ctx.emit('experiment', title, body, { experiment: id, expected, observed, pass, ...data });
  return pass;
}

const DUST_TYPES = [
  { key: 'p2wpkh', label: 'native SegWit', expected: 294, address: () => wrpc('getnewaddress', ['', 'bech32']) },
  { key: 'p2tr', label: 'Taproot', expected: 330, address: () => wrpc('getnewaddress', ['', 'bech32m']) },
  { key: 'p2pkh', label: 'legacy', expected: 546, address: () => wrpc('getnewaddress', ['', 'legacy']) },
  { key: 'p2sh', label: 'wrapped SegWit', expected: 540, address: () => wrpc('getnewaddress', ['', 'p2sh-segwit']) },
  { key: 'p2mr', label: 'Pay-to-Merkle-Root (SegWit version 2)', expected: 330 }, // uses the newest address the Quantum Agent built
];

async function dustFloor(ctx, t) {
  const address = t.key === 'p2mr' ? ctx.mem.lastP2mrAddress : await t.address();
  if (!address) return ctx.log('No Pay-to-Merkle-Root address has been built yet; the dust test for it waits for the Quantum Agent.');
  let reason = '';
  const floor = await bisect(0, 1000, async (sats) => {
    const r = await test(await craft([{ [address]: btc(sats) }], sats, 1000));
    if (!r.allowed) reason = r.reason;
    return r.allowed;
  });
  record(ctx, 'dust-' + t.key, `Smallest ${t.label} output the node will relay: ${floor} satoshis`,
    t.expected, floor,
    `Found by testing values until the answer flipped. One satoshi lower is refused with "${reason}". ` +
    (t.key === 'p2mr' ? `The node sizes every 32-byte SegWit program the same way, so the expected limit is Taproot's ${t.expected}.` : `Bitcoin Core's documented dust limit for this output type is ${t.expected}.`),
    { unit: 'satoshis', outputType: t.key });
}

async function feeFloor(ctx) {
  const address = await wrpc('getnewaddress');
  const info = await rpc('getmempoolinfo');
  let vsize = 0, reason = '';
  const floor = await bisect(-1, 2000, async (fee) => {
    const r = await test(await craft([{ [address]: btc(100000) }], 100000, fee));
    if (r.allowed) vsize = r.vsize; else reason = r.reason;
    return r.allowed;
  });
  const expected = Math.ceil((vsize * Math.round(info.minrelaytxfee * 1e8)) / 1000);
  record(ctx, 'fee-floor', `Lowest fee the node will relay: ${floor} satoshis for a ${vsize}-byte payment`,
    expected, floor,
    `That is ${(floor / vsize).toFixed(2)} satoshis per virtual byte. The node's own setting says ${Math.round(info.minrelaytxfee * 1e8)} per 1,000 bytes, which works out to ${expected} for this payment. One satoshi lower is refused with "${reason}".`,
    { unit: 'satoshis', vsize });
}

async function fixedCase(ctx, c) {
  const address = await wrpc('getnewaddress');
  const txHex = await craft(c.outputs(address), c.spendSats, c.feeSats);
  const r = await test(txHex);
  const observed = r.allowed ? 'relayed' : 'refused';
  let extra = {};
  if (r.allowed) {
    const sent = await rpc('sendrawtransaction', [txHex, 0]);
    const block = await mine();
    const info = await rpc('getrawtransaction', [sent, true]);
    extra = { txid: sent, weight: info.weight, vsize: info.vsize };
    ctx.emit('tx', `${c.txTitle} mined on the test chain`, `Transaction ${sent.slice(0, 16)}…, ${num(info.weight)} weight units, block ${await rpc('getblockcount')}.`,
      { kind: 'policy', txid: sent, weight: info.weight, vsize: info.vsize, block: block.hash, height: await rpc('getblockcount') });
  }
  record(ctx, c.id, `${c.title}: ${observed}`, c.expected, observed,
    c.why + (r.allowed ? '' : ` The node's reason: "${r.reason}".`), extra);
}

const FIXED = [
  { id: 'ordinary', title: 'An ordinary payment', txTitle: 'Ordinary payment', expected: 'relayed', spendSats: 100000, feeSats: 1000,
    outputs: (a) => [{ [a]: btc(100000) }], why: 'The control case: if this ever fails, the lab itself is broken.' },
  { id: 'data-1000', title: 'A payment carrying 1,000 bytes of data', txTitle: '1,000-byte data output', expected: 'relayed', spendSats: 0, feeSats: 3000,
    outputs: () => [{ data: 'aa'.repeat(1000) }], why: 'Bitcoin Core 30 lifted the old 80-byte cap on data outputs, so a node on default settings should pass this along.' },
  { id: 'oversize', title: 'A transaction over 400,000 weight units', txTitle: 'Oversize transaction', expected: 'refused', spendSats: 0, feeSats: 150000,
    outputs: () => [{ data: 'aa'.repeat(100200) }], why: 'Nodes refuse to relay anything above 400,000 weight units, which caps how large a post-quantum transaction could be today.' },
];

const ROUTINE = [
  (ctx) => fixedCase(ctx, FIXED[0]), (ctx) => dustFloor(ctx, DUST_TYPES[0]), (ctx) => feeFloor(ctx),
  (ctx) => fixedCase(ctx, FIXED[1]), (ctx) => dustFloor(ctx, DUST_TYPES[1]), (ctx) => dustFloor(ctx, DUST_TYPES[4]),
  (ctx) => fixedCase(ctx, FIXED[2]), (ctx) => dustFloor(ctx, DUST_TYPES[2]), (ctx) => dustFloor(ctx, DUST_TYPES[3]),
];

async function fundP2mr(ctx, task) {
  const { rt, scheme, address, root } = task.payload;
  let fundTxid;
  try {
    fundTxid = await wrpc('sendtoaddress', [address, btc(FUND_SATS)]);
  } catch (e) {
    record(ctx, 'p2mr-fund', 'Paying into a quantum-safe output: refused', 'relayed', 'refused', `The node's reason: "${e.message}".`, { rt, scheme });
    return;
  }
  await mine();
  const info = await rpc('getrawtransaction', [fundTxid, true]);
  const vout = info.vout.findIndex((o) => o.scriptPubKey.hex === hex(p2mrScript(unhex(root))));
  const height = await rpc('getblockcount');
  ctx.mem.lastP2mrAddress = address;
  record(ctx, 'p2mr-fund', 'Paying into a quantum-safe output: relayed', 'relayed', 'relayed',
    'Today\'s node already relays payments to SegWit version 2 addresses, so wallets could pay into Pay-to-Merkle-Root outputs before any node upgrade.', { rt, scheme, txid: fundTxid });
  ctx.emit('tx', `Funded the quantum-safe output with ${btc(FUND_SATS)} test BTC`, `Transaction ${fundTxid.slice(0, 16)}…, output ${vout}, mined in test block ${height}.`,
    { kind: 'p2mr-fund', rt, scheme, txid: fundTxid, vout, weight: info.weight, vsize: info.vsize, height, address });
  const dest = await wrpc('getaddressinfo', [await wrpc('getnewaddress')]);
  const spend = { ins: [{ txid: fundTxid, vout }], outs: [{ sats: FUND_SATS - SPEND_FEE_SATS, script: unhex(dest.scriptPubKey) }] };
  (ctx.mem.pending ??= {})[rt] = { fundTxid, vout, script: dest.scriptPubKey, sats: FUND_SATS - SPEND_FEE_SATS };
  ctx.post('quantum', 'sign-spend', { rt, spendTxid: txidOf(spend) });
  ctx.emit('task', 'Asked the Quantum Agent to sign the spend', `The spending transaction's id is ${txidOf(spend).slice(0, 16)}….`, { rt, to: 'quantum' });
}

async function spendP2mr(ctx, task) {
  const { rt, scheme, signature, leaf, control } = task.payload;
  const p = ctx.mem.pending?.[rt];
  if (!p) return ctx.log(`Got a signed spend for ${rt}, but I have no funded output on record for it.`);
  const name = SCHEMES[scheme].name;
  const tx = { ins: [{ txid: p.fundTxid, vout: p.vout, witness: [unhex(signature), unhex(leaf), unhex(control)] }], outs: [{ sats: p.sats, script: unhex(p.script) }] };
  const txHex = hex(serializeTx(tx));
  const relay = await test(txHex);
  record(ctx, 'p2mr-spend-relay', `Relaying the ${name} spend: ${relay.allowed ? 'relayed' : 'refused'}`, 'refused', relay.allowed ? 'relayed' : 'refused',
    `Nodes hold back spends of SegWit versions that have no rules yet. The node's reason: "${relay.reason}". This is the relay gap a soft fork such as BIP-360 would close.`, { rt, scheme });
  let mined = null, error = '';
  try { mined = await mine([txHex]); } catch (e) { error = e.message; }
  record(ctx, 'p2mr-spend-block', `Mining the ${name} spend straight into a block: ${mined ? 'accepted' : 'rejected'}`, 'accepted', mined ? 'accepted' : 'rejected',
    mined ? 'The block is valid, but only because today\'s rules treat SegWit version 2 as spendable by anyone: no node checked the signature. That is why the signature rules need a soft fork before real coins can use this output.'
      : `The node's reason: "${error}".`, { rt, scheme });
  if (mined) {
    const id = txidOf(tx);
    const info = await rpc('getrawtransaction', [id, true, mined.hash]);
    ctx.emit('tx', `${name} spend mined on the test chain: ${num(info.weight)} weight units`,
      `Transaction ${id.slice(0, 16)}… carries a ${num(unhex(signature).length)}-byte signature and a ${num(unhex(leaf).length)}-byte leaf in its witness. Measured by the node: ${num(info.vsize)} virtual bytes.`,
      { kind: 'p2mr-spend', rt, scheme, txid: id, weight: info.weight, vsize: info.vsize, block: mined.hash, height: await rpc('getblockcount'), sigBytes: unhex(signature).length });
    ctx.save(`core/p2mr/${rt}.json`, { rt, scheme, fundTxid: p.fundTxid, spendTxid: id, block: mined.hash, weight: info.weight, vsize: info.vsize });
    ctx.commit(`Record ${name} Pay-to-Merkle-Root round trip ${rt}: ${info.weight} weight units`);
  }
  delete ctx.mem.pending[rt];
}

export default {
  id: 'core',
  name: 'Core Agent',
  role: 'Node rules on a private test chain',
  objective: 'Find out exactly what a Bitcoin Core node relays, refuses and mines today, and where post-quantum transactions hit those limits.',
  everyMs: 5 * 60e3,
  async run(ctx) {
    if (!regtestUp()) return ctx.log('The test chain is not running, so there is nothing to test this round.');
    for (const t of ctx.tasks) {
      if (t.kind === 'fund-p2mr') await fundP2mr(ctx, t);
      if (t.kind === 'spend-p2mr') await spendP2mr(ctx, t);
    }
    if (!ctx.tasks.length) { // a hand-off round is enough work for one turn
      const i = ctx.mem.next ?? 0;
      ctx.mem.next = i + 1;
      await ROUTINE[i % ROUTINE.length](ctx);
    }
    await flushChain();
  },
};
