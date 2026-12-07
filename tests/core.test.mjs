import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Keep test files away from the live data folder.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-core-test-'));
process.env.GROK_CORE_DATA = tmp;
process.env.GROK_CORE_WORKSPACE = path.join(tmp, 'ws');
process.env.KEYS_DIR = tmp; // the Grok client must never read the real key in tests
fs.writeFileSync(path.join(tmp, 'key.txt'), 'test-key-not-real\n');

const btc = await import('../core/btc.mjs');
const { measure } = await import('../agents/privacy.mjs');
const { census } = await import('../agents/security.mjs');
const { spendWeight } = await import('../agents/quantum.mjs');
const store = await import('../core/store.mjs');
const grok = await import('../core/grok.mjs');
const { SCHEMES } = await import('../core/pq.mjs');

test('addresses: every type, both encodings, bad checksums refused', () => {
  const cases = {
    '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa': 'p2pkh', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy': 'p2sh',
    'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq': 'p2wpkh', 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297': 'p2tr',
    'bc1zzmv50jjgxxhww6ve4g5zpewrkjqhr06fyujpm20tuezdlxmfphcqfc80ve': 'p2mr', // the example address in BIP-360
  };
  for (const [a, t] of Object.entries(cases)) assert.deepEqual([btc.classifyAddress(a).valid, btc.classifyAddress(a).type], [true, t]);
  for (const bad of ['bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdx', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb', 'hello', '', 'bc1 q'])
    assert.equal(btc.classifyAddress(bad).valid, false);
  assert.equal(btc.classifyAddress('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx').network, 'testnet');
});

test('bech32m round trip for a SegWit version 2 program', () => {
  const d = btc.segwitDecode('bc1zzmv50jjgxxhww6ve4g5zpewrkjqhr06fyujpm20tuezdlxmfphcqfc80ve');
  assert.equal(d.ver, 2);
  assert.equal(btc.segwitEncode('bc', 2, d.prog), 'bc1zzmv50jjgxxhww6ve4g5zpewrkjqhr06fyujpm20tuezdlxmfphcqfc80ve');
});

test("block header check: Bitcoin's first block passes, a changed nonce fails", () => {
  const h = '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c';
  const ok = btc.checkHeader(h);
  assert.equal(ok.ok, true);
  assert.equal(ok.hash, '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
  assert.equal(btc.checkHeader(h.slice(0, -2) + '7d').ok, false);
});

test('Pay-to-Merkle-Root: the root rebuilt from a leaf and control block matches the tree', () => {
  const a = Buffer.from('51', 'hex'), b = Buffer.from('52', 'hex');
  const root = btc.tapBranchHash(btc.tapLeafHash(a), btc.tapLeafHash(b));
  const control = Buffer.concat([Buffer.from([0xc1]), btc.tapLeafHash(b)]);
  assert.deepEqual(btc.p2mrRootFromSpend(a, control), root);
  assert.notDeepEqual(btc.p2mrRootFromSpend(Buffer.from('53', 'hex'), control), root);
});

test('transaction bytes: weight arithmetic agrees with a serialized spend', () => {
  const sig = Buffer.alloc(2420, 1), pub = Buffer.alloc(1312, 2);
  const leaf = Buffer.concat([btc.pushData(pub), Buffer.from([0xac])]);
  const out = { sats: 1000, script: btc.p2mrScript(Buffer.alloc(32, 3)) };
  const tx = { ins: [{ txid: '00'.repeat(32), vout: 0, witness: [sig, leaf, Buffer.alloc(33, 4)] }], outs: [out, out] };
  assert.equal(btc.txWeight(tx), spendWeight(1312, 2420));
});

test('every signature scheme signs and verifies, and rejects a changed message', () => {
  for (const [id, s] of Object.entries(SCHEMES)) {
    if (id.startsWith('slh')) continue; // slow in plain JavaScript; covered by the live benchmark
    const k = s.keygen(), msg = new Uint8Array(32).fill(7);
    const sig = s.sign(msg, k.secretKey);
    assert.equal(s.verify(sig, msg, k.publicKey), true, id);
    assert.equal(s.verify(sig, new Uint8Array(32).fill(8), k.publicKey), false, id);
  }
});

const tx = (ins, outs) => ({ vin: ins.map(([a, t]) => ({ prevout: { scriptpubkey_address: a, scriptpubkey_type: t, value: 1 } })), vout: outs.map(([a, t, v]) => ({ scriptpubkey_address: a, scriptpubkey_type: t, value: v })) });
test('privacy and key-exposure counts on a hand-made block', () => {
  const txs = [
    { vin: [{ is_coinbase: true }], vout: [{ scriptpubkey_type: 'v1_p2tr', value: 5 }] },
    tx([['A', 'v0_p2wpkh']], [['A', 'v0_p2wpkh', 123456], ['B', 'v1_p2tr', 200000]]), // change back to A, type tell, round tell
    tx([['C', 'v0_p2wpkh'], ['D', 'v0_p2wpkh']], [['E', 'v0_p2wpkh', 111], ['F', 'v0_p2wpkh', 222]]),
  ];
  assert.deepEqual(measure(txs), { sampled: 2, changeToSpent: 1, typeTell: 1, roundTell: 1, multiInput: 1, twoOutput: 2 });
  const c = census(txs);
  assert.deepEqual([c.outputs, c.visibleOutputs, c.visibleSats], [4, 1, 200000]);
});

test('the event log is chained: each entry names the one before it', () => {
  const a = store.emit('test', 'log', 'one'), b = store.emit('test', 'log', 'two');
  assert.equal(b.prev, a.h.slice(0, 16));
  assert.equal(b.n, a.n + 1);
});

test('Grok: no call at a $0 cap; calls stop when the cap would be passed', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { ok: true, json: async () => ({ usage: { prompt_tokens: 1000, completion_tokens: 500 }, choices: [{ message: { content: 'ok' } }] }) }; };
  assert.equal(await grok.think({ system: 's', prompt: 'p' }, fake), null);
  assert.equal(calls, 0);
  store.writeJson(path.join(tmp, 'config.json'), { grokDailyCapUsd: 0.01, grokModel: 'grok-4.3' });
  const r = await grok.think({ system: 's', prompt: 'p' }, fake);
  assert.equal(r.text, 'ok');
  assert.ok(Math.abs(r.costUsd - (1000 / 1e6 * 1.25 + 500 / 1e6 * 2.5)) < 1e-9);
  let made = 1;
  for (let i = 0; i < 20; i++) if (await grok.think({ system: 's', prompt: 'p' }, fake)) made++;
  assert.ok(grok.grokStatus().spentTodayUsd <= 0.01, 'spend stays under the cap');
  assert.ok(made < 21 && made === calls, 'the cap refused some calls before they were sent');
});
