// Small Bitcoin helpers: hashes, address decoding, transaction bytes. No dependencies.
import crypto from 'node:crypto';

export const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
export const dsha256 = (b) => sha256(sha256(b));
export const hex = (b) => Buffer.from(b).toString('hex');
export const unhex = (s) => Buffer.from(s, 'hex');
export const rev = (b) => Buffer.from(b).reverse();

export function taggedHash(tag, msg) {
  const t = sha256(Buffer.from(tag, 'utf8'));
  return sha256(Buffer.concat([t, t, msg]));
}

export function compactSize(n) {
  if (n < 0xfd) return Buffer.from([n]);
  if (n <= 0xffff) { const b = Buffer.alloc(3); b[0] = 0xfd; b.writeUInt16LE(n, 1); return b; }
  const b = Buffer.alloc(5); b[0] = 0xfe; b.writeUInt32LE(n, 1); return b;
}

// Script push of arbitrary data (minimal push opcodes).
export function pushData(data) {
  const n = data.length;
  if (n < 0x4c) return Buffer.concat([Buffer.from([n]), data]);
  if (n <= 0xff) return Buffer.concat([Buffer.from([0x4c, n]), data]);
  if (n <= 0xffff) { const h = Buffer.alloc(3); h[0] = 0x4d; h.writeUInt16LE(n, 1); return Buffer.concat([h, data]); }
  const h = Buffer.alloc(5); h[0] = 0x4e; h.writeUInt32LE(n, 1); return Buffer.concat([h, data]);
}

// ---- bech32 / bech32m (BIP 173, BIP 350) ----
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M = 0x2bc830a3;
function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= G[i];
  }
  return chk >>> 0;
}
function hrpExpand(hrp) {
  const r = [];
  for (const c of hrp) r.push(c.charCodeAt(0) >>> 5);
  r.push(0);
  for (const c of hrp) r.push(c.charCodeAt(0) & 31);
  return r;
}
function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0;
  const out = [], maxv = (1 << to) - 1, maxAcc = (1 << (from + to - 1)) - 1;
  for (const v of data) {
    if (v < 0 || v >>> from) return null;
    acc = ((acc << from) | v) & maxAcc;
    bits += from;
    while (bits >= to) { bits -= to; out.push((acc >>> bits) & maxv); }
  }
  if (pad) { if (bits) out.push((acc << (to - bits)) & maxv); }
  else if (bits >= from || ((acc << (to - bits)) & maxv)) return null;
  return out;
}
export function segwitEncode(hrp, ver, prog) {
  const data = [ver, ...convertBits([...prog], 8, 5, true)];
  const c = ver === 0 ? 1 : BECH32M;
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ c;
  const chk = [];
  for (let i = 0; i < 6; i++) chk.push((mod >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...chk].map((v) => CHARSET[v]).join('');
}
export function segwitDecode(addr) {
  const lower = addr.toLowerCase();
  if (addr !== lower && addr !== addr.toUpperCase()) return null;
  const pos = lower.lastIndexOf('1');
  if (pos < 1 || pos + 7 > lower.length || lower.length > 90) return null;
  const hrp = lower.slice(0, pos);
  const data = [];
  for (const ch of lower.slice(pos + 1)) {
    const d = CHARSET.indexOf(ch);
    if (d < 0) return null;
    data.push(d);
  }
  const pm = polymod([...hrpExpand(hrp), ...data]);
  const ver = data[0];
  if (ver > 16) return null;
  const prog = convertBits(data.slice(1, -6), 5, 8, false);
  if (!prog || prog.length < 2 || prog.length > 40) return null;
  if (ver === 0 ? pm !== 1 : pm !== BECH32M) return null;
  if (ver === 0 && prog.length !== 20 && prog.length !== 32) return null;
  return { hrp, ver, prog: Buffer.from(prog) };
}

// ---- base58check ----
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58checkDecode(s) {
  let n = 0n;
  for (const ch of s) {
    const d = B58.indexOf(ch);
    if (d < 0) return null;
    n = n * 58n + BigInt(d);
  }
  let h = n.toString(16);
  if (h.length % 2) h = '0' + h;
  let body = n === 0n ? Buffer.alloc(0) : Buffer.from(h, 'hex');
  let zeros = 0;
  for (const ch of s) { if (ch === '1') zeros++; else break; }
  body = Buffer.concat([Buffer.alloc(zeros), body]);
  if (body.length !== 25) return null;
  const payload = body.subarray(0, 21), check = body.subarray(21);
  if (!dsha256(payload).subarray(0, 4).equals(check)) return null;
  return { version: payload[0], hash: payload.subarray(1) };
}

const TYPE_LABEL = {
  p2pkh: 'Legacy (P2PKH)', p2sh: 'Script hash (P2SH)', p2wpkh: 'Native SegWit (P2WPKH)',
  p2wsh: 'SegWit script (P2WSH)', p2tr: 'Taproot (P2TR)', p2mr: 'Pay-to-Merkle-Root (BIP-360, proposed)',
  witness_unknown: 'Future SegWit version',
};
export const typeLabel = (t) => TYPE_LABEL[t] || t;

// Returns { valid, network, type } for a Bitcoin address string.
export function classifyAddress(input) {
  const addr = String(input || '').trim();
  if (!addr || addr.length > 90 || /\s/.test(addr)) return { valid: false };
  const sw = segwitDecode(addr);
  if (sw) {
    const network = { bc: 'mainnet', tb: 'testnet', bcrt: 'regtest' }[sw.hrp];
    if (!network) return { valid: false };
    let type = 'witness_unknown';
    if (sw.ver === 0) type = sw.prog.length === 20 ? 'p2wpkh' : 'p2wsh';
    else if (sw.ver === 1 && sw.prog.length === 32) type = 'p2tr';
    else if (sw.ver === 2 && sw.prog.length === 32) type = 'p2mr';
    return { valid: true, network, type, address: addr.toLowerCase() };
  }
  const b = base58checkDecode(addr);
  if (b) {
    const map = { 0x00: ['mainnet', 'p2pkh'], 0x05: ['mainnet', 'p2sh'], 0x6f: ['testnet', 'p2pkh'], 0xc4: ['testnet', 'p2sh'] };
    const m = map[b.version];
    if (m) return { valid: true, network: m[0], type: m[1], address: addr };
  }
  return { valid: false };
}

// ---- transactions ----
// ins: [{ txid (hex, display order), vout, scriptSig?, sequence?, witness?: [Buffer] }]
// outs: [{ sats (number|bigint), script (Buffer) }]
export function serializeTx({ version = 2, ins, outs, locktime = 0 }, withWitness = true) {
  const parts = [];
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const hasWitness = withWitness && ins.some((i) => i.witness && i.witness.length);
  parts.push(u32(version));
  if (hasWitness) parts.push(Buffer.from([0x00, 0x01]));
  parts.push(compactSize(ins.length));
  for (const i of ins) {
    const ss = i.scriptSig || Buffer.alloc(0);
    parts.push(rev(unhex(i.txid)), u32(i.vout), compactSize(ss.length), ss, u32(i.sequence ?? 0xfffffffd));
  }
  parts.push(compactSize(outs.length));
  for (const o of outs) parts.push(u64(o.sats), compactSize(o.script.length), o.script);
  if (hasWitness) {
    for (const i of ins) {
      const w = i.witness || [];
      parts.push(compactSize(w.length));
      for (const el of w) parts.push(compactSize(el.length), el);
    }
  }
  parts.push(u32(locktime));
  return Buffer.concat(parts);
}
export const txid = (tx) => hex(rev(dsha256(serializeTx(tx, false))));
export function txWeight(tx) {
  const base = serializeTx(tx, false).length, total = serializeTx(tx, true).length;
  return base * 3 + total;
}

// ---- BIP-360 Pay-to-Merkle-Root (same tree as BIP-341, no internal key) ----
export const tapLeafHash = (script, leafVersion = 0xc0) =>
  taggedHash('TapLeaf', Buffer.concat([Buffer.from([leafVersion]), compactSize(script.length), script]));
export function tapBranchHash(a, b) {
  return Buffer.compare(a, b) < 0 ? taggedHash('TapBranch', Buffer.concat([a, b])) : taggedHash('TapBranch', Buffer.concat([b, a]));
}
// Root from a leaf script plus its control block [control byte, 32-byte path steps...].
export function p2mrRootFromSpend(script, control) {
  let k = tapLeafHash(script, control[0] & 0xfe);
  for (let i = 1; i + 32 <= control.length; i += 32) k = tapBranchHash(k, control.subarray(i, i + 32));
  return k;
}
export const p2mrScript = (root) => Buffer.concat([Buffer.from([0x52, 0x20]), root]); // OP_2 PUSH32 <root>

// Block header checks used by the Verification agent.
export function checkHeader(headerHex) {
  const h = unhex(headerHex);
  if (h.length !== 80) return { ok: false, reason: 'header is not 80 bytes' };
  const hash = rev(dsha256(h));
  const bits = h.readUInt32LE(72);
  const exp = bits >>> 24, mant = BigInt(bits & 0x7fffff);
  const target = exp <= 3 ? mant >> BigInt(8 * (3 - exp)) : mant << BigInt(8 * (exp - 3));
  const value = BigInt('0x' + hex(hash));
  return { ok: value <= target, hash: hex(hash), merkleRoot: hex(rev(h.subarray(36, 68))), time: h.readUInt32LE(68), bits };
}
