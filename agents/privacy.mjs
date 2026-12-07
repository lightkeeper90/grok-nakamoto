// Privacy Agent: measures how much the newest real block gives away about who paid whom.
import { mempool } from '../core/http.mjs';

const num = (n) => n.toLocaleString('en-US');

export function measure(txs) {
  const m = { sampled: 0, changeToSpent: 0, typeTell: 0, roundTell: 0, multiInput: 0, twoOutput: 0 };
  for (const tx of txs) {
    if (tx.vin.some((i) => i.is_coinbase)) continue;
    m.sampled++;
    const inAddrs = new Set(tx.vin.map((i) => i.prevout?.scriptpubkey_address).filter(Boolean));
    const inTypes = new Set(tx.vin.map((i) => i.prevout?.scriptpubkey_type).filter(Boolean));
    const outs = tx.vout.filter((o) => o.scriptpubkey_type !== 'op_return');
    if (outs.some((o) => inAddrs.has(o.scriptpubkey_address))) m.changeToSpent++;
    if (tx.vin.length > 1) m.multiInput++;
    if (outs.length === 2) {
      m.twoOutput++;
      if (inTypes.size === 1) {
        const t = [...inTypes][0];
        if (outs.filter((o) => o.scriptpubkey_type === t).length === 1) m.typeTell++;
      }
      if (outs.filter((o) => o.value % 100000 === 0).length === 1) m.roundTell++;
    }
  }
  return m;
}

export default {
  id: 'privacy',
  name: 'Privacy Agent',
  role: 'Transaction privacy on the real chain',
  objective: 'Measure, block by block, how often real payments give away their change output or link addresses together.',
  everyMs: 7 * 60e3,
  async run(ctx) {
    const tip = await mempool.tipHash();
    if (ctx.mem.lastBlock === tip) return ctx.log('No new Bitcoin block since my last measurement. Waiting for the next one.');
    const block = await mempool.block(tip);
    const m = measure(await mempool.blockTxs(tip, 4));
    ctx.mem.lastBlock = tip;
    if (!m.sampled) return ctx.log(`Block ${num(block.height)} holds no payments to sample.`);
    const totals = (ctx.mem.totals ??= { blocks: 0, sampled: 0, changeToSpent: 0, typeTell: 0, roundTell: 0, multiInput: 0, twoOutput: 0 });
    totals.blocks++;
    for (const k of Object.keys(m)) totals[k] += m[k];
    ctx.emit('finding', `Block ${num(block.height)}: ${m.changeToSpent} of ${m.sampled} sampled payments send coins back to an address they just spent from`,
      `Of the ${m.twoOutput} payments with two outputs, ${m.typeTell} give the change away by address type and ${m.roundTell} by a round amount. ` +
      `${m.multiInput} of ${m.sampled} spend several coins at once, which links those coins to one owner. Sample: the first ${m.sampled} payments of ${num(block.tx_count)} in the block.`,
      { block: { hash: tip, height: block.height, txCount: block.tx_count }, metrics: m, running: { ...totals } });
    ctx.save('privacy/running-totals.json', { updated: new Date().toISOString(), lastBlock: block.height, ...totals });
    ctx.commit(`Privacy sample for block ${block.height}: ${m.changeToSpent}/${m.sampled} reuse a spent address`);
  },
};
