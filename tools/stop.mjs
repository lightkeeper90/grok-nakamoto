// Clean stop: asks Bitcoin Core to shut down and save its chain, then ends the server.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from '../core/store.mjs';
import { rpc } from '../core/regtest.mjs';

try { await rpc('stop', [], { timeoutMs: 5000 }); console.log('test chain: asked to stop'); } catch { console.log('test chain: not running'); }
await new Promise((r) => setTimeout(r, 2500));
try {
  const pid = Number(fs.readFileSync(path.join(DATA, 'server.pid'), 'utf8'));
  process.kill(pid);
  console.log('server stopped (pid ' + pid + ')');
} catch { console.log('server: not running'); }
