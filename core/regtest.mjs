// A private Bitcoin Core test chain (regtest). It cannot reach the real network: no listening, no peers.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, DATA } from './store.mjs';

const BIN = path.join(ROOT, 'vendor', 'bitcoin-32.1', 'bin', 'bitcoind.exe');
const DATADIR = path.join(DATA, 'regtest');
const RPC_PORT = Number(process.env.GROK_CORE_RPC_PORT || 18543);
const WALLET = 'lab';
let child = null;
let ready = false;
let version = '';
let rebuilt = false;

function cookie() {
  return fs.readFileSync(path.join(DATADIR, 'regtest', '.cookie'), 'utf8').trim();
}

export async function rpc(method, params = [], { wallet = false, timeoutMs = 60000 } = {}) {
  const url = `http://127.0.0.1:${RPC_PORT}/` + (wallet ? `wallet/${WALLET}` : '');
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(cookie()).toString('base64'), 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'gc', method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await res.json().catch(() => null);
  if (!j) throw new Error(`node answered ${res.status} to ${method}`);
  if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
  return j.result;
}
export const wrpc = (method, params = []) => rpc(method, params, { wallet: true });

async function alive() {
  try { await rpc('getblockchaininfo', [], { timeoutMs: 3000 }); return true; } catch { return false; }
}

export async function startRegtest() {
  if (!fs.existsSync(BIN)) return false;
  fs.mkdirSync(DATADIR, { recursive: true });
  if (!(await alive())) {
    child = spawn(BIN, [
      '-regtest', `-datadir=${DATADIR}`, `-rpcport=${RPC_PORT}`, '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1',
      '-listen=0', '-connect=0', '-dnsseed=0', '-server=1', '-txindex=1',
      '-acceptnonstdtxn=0', // behave like a mainnet node when deciding what to relay
      '-fallbackfee=0.0002', '-printtoconsole=0',
    ], { stdio: 'ignore', windowsHide: true });
    child.on('exit', () => { ready = false; child = null; });
    for (let i = 0; i < 60 && !(await alive()); i++) await new Promise((r) => setTimeout(r, 500));
  }
  if (!(await alive())) return false;
  const wallets = await rpc('listwallets');
  if (!wallets.includes(WALLET)) {
    try { await rpc('loadwallet', [WALLET]); } catch { await rpc('createwallet', [WALLET]); }
  }
  if ((await rpc('getblockcount')) < 101) {
    rebuilt = true;
    await rpc('generatetoaddress', [101, await wrpc('getnewaddress')], { timeoutMs: 120000 });
    await flushChain();
  }
  version = (await rpc('getnetworkinfo')).subversion.replace(/\//g, '').replace('Satoshi:', '');
  ready = true;
  return true;
}

export async function stopRegtest() {
  if (!ready) return;
  ready = false;
  try { await rpc('stop', [], { timeoutMs: 5000 }); } catch { /* already gone */ }
}

// Bitcoin Core only writes its chain to disk now and then. Asking for the coin set forces a write,
// so a power cut or a killed process does not lose the test chain.
export async function flushChain() {
  try { await rpc('gettxoutsetinfo', ['none'], { timeoutMs: 30000 }); } catch { /* best effort */ }
}
export const chainRebuilt = () => rebuilt;
export const regtestUp = () => ready;
export const coreVersion = () => version;
export async function regtestHeight() {
  try { return ready ? await rpc('getblockcount', [], { timeoutMs: 3000 }) : null; } catch { return null; }
}
