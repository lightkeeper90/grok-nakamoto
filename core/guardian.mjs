// Personal guardians: one agent per public address. Needs no key, only the address.
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, readJson, writeJson, facts } from './store.mjs';
import { classifyAddress, typeLabel } from './btc.mjs';
import { mempool } from './http.mjs';

const FILE = path.join(DATA, 'guardians.json');
const MAX_GUARDIANS = 500;
const guardians = new Map(Object.entries(readJson(FILE, {})));
const save = () => writeJson(FILE, Object.fromEntries(guardians));
const btc = (sats) => { const [i, f] = (sats / 1e8).toFixed(8).split('.'); const frac = f.replace(/0+$/, ''); return Number(i).toLocaleString('en-US') + (frac ? '.' + frac : ''); };
const short = (id) => id.slice(0, 10) + '…';

export const guardianCount = () => guardians.size;
export const getGuardian = (id) => guardians.get(id) || null;
export function removeGuardian(id) { const had = guardians.delete(id); if (had) save(); return had; }

export function createGuardian(input) {
  const c = classifyAddress(input);
  if (!c.valid) return { error: 'That does not look like a Bitcoin address. Paste a public address, for example one starting with bc1 or 1 or 3.' };
  if (c.network !== 'mainnet') return { error: 'That is a test network address. Guardians watch real Bitcoin addresses.' };
  if (guardians.size >= MAX_GUARDIANS) return { error: 'This server is watching as many addresses as it can for now.' };
  const id = crypto.randomBytes(12).toString('hex');
  const g = { id, name: 'Guardian ' + id.slice(0, 4).toUpperCase(), address: c.address, type: c.type, createdAt: new Date().toISOString(), lastScanAt: null, scans: 0, report: null, feed: [], seen: [] };
  guardians.set(id, g);
  save();
  return { guardian: g };
}

function note(g, kind, text, extra = {}) {
  g.feed.unshift({ t: new Date().toISOString(), kind, text, ...extra });
  if (g.feed.length > 120) g.feed.length = 120;
}

export async function scanGuardian(g) {
  const info = await mempool.address(g.address);
  const txs = await mempool.addressTxs(g.address);
  const cs = info.chain_stats, ms = info.mempool_stats;
  const balance = cs.funded_txo_sum - cs.spent_txo_sum + ms.funded_txo_sum - ms.spent_txo_sum;
  const spends = cs.spent_txo_count + ms.spent_txo_count;
  const receives = cs.funded_txo_count + ms.funded_txo_count;
  const alwaysVisible = g.type === 'p2tr';
  const key = alwaysVisible ? 'visible' : spends > 0 ? 'revealed' : 'hidden';
  const exposedSats = key === 'hidden' ? 0 : balance;
  const isScript = g.type === 'p2sh' || g.type === 'p2wsh';
  const keyWord = isScript ? 'public keys' : 'public key';

  // What the latest transactions show.
  const linked = new Set();
  const dust = [];
  let firstSpendTime = Infinity, receivedAfterSpend = false;
  const moves = [];
  for (const tx of txs) {
    const time = tx.status.confirmed ? tx.status.block_time : Date.now() / 1000;
    const sentSats = tx.vin.filter((i) => i.prevout?.scriptpubkey_address === g.address).reduce((s, i) => s + i.prevout.value, 0);
    const gotSats = tx.vout.filter((o) => o.scriptpubkey_address === g.address).reduce((s, o) => s + o.value, 0);
    if (sentSats > 0) {
      firstSpendTime = Math.min(firstSpendTime, time);
      for (const i of tx.vin) { const a = i.prevout?.scriptpubkey_address; if (a && a !== g.address) linked.add(a); }
    }
    for (const o of tx.vout) if (o.scriptpubkey_address === g.address && o.value < 1000 && sentSats === 0) dust.push({ txid: tx.txid, sats: o.value });
    moves.push({ txid: tx.txid, time, sentSats, gotSats, confirmed: tx.status.confirmed });
  }
  for (const m of moves) if (m.gotSats > 0 && m.sentSats === 0 && m.time > firstSpendTime) receivedAfterSpend = true;

  // New activity since the last scan goes to the feed.
  const first = g.scans === 0;
  const seen = new Set(g.seen);
  for (const m of moves.slice().reverse()) {
    const tag = m.txid + (m.confirmed ? ':c' : ':m');
    if (seen.has(tag)) continue;
    seen.add(tag);
    if (first) continue;
    const state = m.confirmed ? 'confirmed' : 'waiting in the mempool';
    if (m.sentSats > m.gotSats) note(g, 'out', `${btc(m.sentSats - m.gotSats)} BTC left this address (${state}). If you did not send it, act now.`, { txid: m.txid });
    else if (m.gotSats < 1000) note(g, 'alert', `A tiny payment of ${m.gotSats} satoshis arrived (${state}). This is how dust attacks start: do not spend it together with your other coins.`, { txid: m.txid });
    else note(g, 'in', `${btc(m.gotSats - m.sentSats)} BTC arrived (${state}).`, { txid: m.txid });
  }
  g.seen = [...seen].slice(-400);

  // Checks, worst first.
  const checks = [];
  if (key === 'visible') {
    checks.push({ id: 'key', state: balance > 0 ? 'bad' : 'warn', title: 'Public key is visible on the chain',
      detail: `Taproot addresses carry their public key in the open from the first payment. ${balance > 0 ? btc(balance) + ' BTC sits behind that key.' : 'No coins sit behind it right now.'}` });
  } else if (key === 'revealed') {
    checks.push({ id: 'key', state: balance > 0 ? 'bad' : 'warn', title: isScript ? 'Script and public keys have been revealed by a past spend' : 'Public key has been revealed by a past spend',
      detail: `This address has spent ${spends.toLocaleString('en-US')} time${spends === 1 ? '' : 's'}, and every spend publishes ${isScript ? 'the script with its keys' : 'the key'}. ${balance > 0 ? btc(balance) + ` BTC still sits behind the revealed ${keyWord}.` : 'It holds no coins now, so nothing is at risk unless it is paid again.'}` });
  } else {
    checks.push({ id: 'key', state: 'good', title: isScript ? 'Script and public keys are still hidden' : 'Public key is still hidden',
      detail: `${typeLabel(g.type)} addresses show only a hash until the first spend, and this address has never spent, so a quantum computer has nothing to attack here until you do. This holds as long as the same key has not been used under another address.` });
  }
  if (receives > 1) {
    checks.push({ id: 'reuse', state: receivedAfterSpend || receives > 5 ? 'bad' : 'warn', title: `Address reused: paid ${receives.toLocaleString('en-US')} times`,
      detail: 'Each payment to the same address lets anyone add them up and follow your balance.' + (receivedAfterSpend ? ' It also received coins after its key was revealed.' : '') });
  } else {
    checks.push({ id: 'reuse', state: 'good', title: receives === 1 ? 'Used once: no address reuse' : 'Never used', detail: 'One address per payment is the privacy rule Bitcoin was designed around.' });
  }
  if (linked.size) {
    checks.push({ id: 'linked', state: 'warn', title: `Linked to ${linked.size} other address${linked.size === 1 ? '' : 'es'} by spending together`,
      detail: 'Coins spent in one transaction are assumed to share an owner. Seen in the latest ' + txs.length + ' transactions.' });
  }
  if (dust.length) {
    checks.push({ id: 'dust', state: 'warn', title: `${dust.length} tiny incoming payment${dust.length === 1 ? '' : 's'} under 1,000 satoshis`,
      detail: 'Unasked-for dust is often sent to trace wallets. Leave it unspent or spend it on its own.' });
  }

  const steps = [];
  if (exposedSats > 0) steps.push('Move these coins to a brand new address that has never spent. A fresh native SegWit address (starts with bc1q) keeps its key hidden until you spend from it.');
  if (g.type === 'p2tr') steps.push('For coins you plan to hold for years, prefer a bc1q address over Taproot until quantum-safe addresses exist: Taproot shows the key at rest.');
  if (receives > 1) steps.push('Stop reusing this address. Ask your wallet for a new address for every payment you receive.');
  if (dust.length) steps.push('Do not spend the dust together with your other coins. Most wallets let you freeze single coins.');
  const b = facts.bip360;
  steps.push(b
    ? `Quantum-safe addresses are proposed in BIP-360 "${b.title}" (status ${b.status}${b.version ? ', version ' + b.version : ''}, last changed ${b.changed.slice(0, 10)}). They are not live on Bitcoin. This guardian will tell you when that changes.`
    : 'Quantum-safe addresses are proposed in BIP-360 and are not live on Bitcoin yet. This guardian will tell you when that changes.');

  const level = checks.some((c) => c.state === 'bad') ? 'act' : checks.some((c) => c.state === 'warn') ? 'watch' : 'good';
  const headline = exposedSats > 0 ? `${btc(exposedSats)} BTC sits behind ${isScript ? 'public keys' : 'a public key'} anyone can read`
    : key === 'hidden' ? (balance > 0 ? `${btc(balance)} BTC, key still hidden` : 'Key still hidden, no coins here')
    : 'Key is public, but no coins sit behind it';
  const before = g.report;
  g.report = { scannedAt: new Date().toISOString(), typeLabel: typeLabel(g.type), balanceSats: balance, exposedSats, key, receives, spends, txCount: cs.tx_count + ms.tx_count, level, headline, checks, steps, bip360: b || null };
  g.lastScanAt = g.report.scannedAt;
  g.scans++;
  if (first) note(g, 'scan', `First scan done: ${headline}.`);
  else if (before && before.level !== level) note(g, 'alert', `Risk level changed from ${before.level} to ${level}: ${headline}.`);
  else if (before?.bip360 && b && before.bip360.sha !== b.sha) note(g, 'scan', `BIP-360 changed: now ${b.status}${b.version ? ', version ' + b.version : ''}.`);
  save();
  return g;
}

// Guardians that have gone longest without a scan, for the background round.
export function staleGuardians(olderThanMs, limit) {
  const cut = Date.now() - olderThanMs;
  return [...guardians.values()].filter((g) => !g.lastScanAt || Date.parse(g.lastScanAt) < cut)
    .sort((a, b) => (a.lastScanAt || '').localeCompare(b.lastScanAt || '')).slice(0, limit);
}
export const publicGuardian = (g) => ({ id: g.id, name: g.name, address: g.address, type: g.type, createdAt: g.createdAt, lastScanAt: g.lastScanAt, scans: g.scans, report: g.report, feed: g.feed.slice(0, 60) });
