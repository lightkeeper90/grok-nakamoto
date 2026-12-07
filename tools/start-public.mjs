// Puts the lab's live server on the web from this PC and points the Netlify page at it.
//   double-click grok-core\start-public.cmd   (or: node tools/start-public.mjs)
// Keep the window open: closing it takes the tunnel down and the Netlify page falls back to its saved copy.
// A new tunnel address means one Netlify republish (15 credits); the same address costs nothing.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const LOCAL = 'http://127.0.0.1:5850';
const CLOUDFLARED = process.env.CLOUDFLARED || 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
const NO_PUBLISH = process.argv.includes('--no-publish');
fs.mkdirSync('data', { recursive: true });
const up = async (url) => { try { return (await fetch(url, { signal: AbortSignal.timeout(6000) })).ok; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!(await up(LOCAL + '/api/state'))) {
  console.log('Starting Grok Nakamoto…');
  const log = fs.openSync('data/server.log', 'a');
  spawn(process.execPath, ['server.mjs'], { cwd: ROOT, stdio: ['ignore', log, log], detached: true }).unref();
  for (let i = 0; i < 60 && !(await up(LOCAL + '/api/state')); i++) await sleep(1000);
  if (!(await up(LOCAL + '/api/state'))) { console.error('Grok Nakamoto did not start. See data/server.log'); process.exit(1); }
} else console.log('Grok Nakamoto already running.');

console.log('Opening the public tunnel…');
const tlog = fs.createWriteStream('data/tunnel.log', { flags: 'a' });
const cf = spawn(CLOUDFLARED, ['tunnel', '--url', LOCAL, '--no-autoupdate'], { stdio: ['ignore', 'pipe', 'pipe'] });
let done = false;
const onData = async (buf) => {
  const text = String(buf); tlog.write(text);
  const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (!m || done) return;
  done = true;
  const host = m[0];
  console.log('Tunnel address: ' + host);
  let ok = false;
  for (let i = 0; i < 40 && !(ok = await up(host + '/api/state')); i++) await sleep(3000);
  if (!ok) console.log('Warning: the tunnel is not answering yet.');
  fs.writeFileSync('data/public-host.txt', host + '\n');
  const site = fs.existsSync('deploy/site.json') ? JSON.parse(fs.readFileSync('deploy/site.json', 'utf8')) : {};
  if (site.apiHost === host) { console.log(`READY. ${site.url} is live (same address as last time, no republish).`); return; }
  const steps = [['Building', 'tools/build-static.mjs']];
  if (!NO_PUBLISH) steps.push(['Publishing to Netlify (15 credits)', 'tools/go-live.mjs']);
  for (const [label, script] of steps) {
    console.log(label + '…');
    const r = spawnSync(process.execPath, [script], { cwd: ROOT, encoding: 'utf8' });
    process.stdout.write((r.stdout || '') + (r.stderr || ''));
    if (r.status !== 0) { console.error(label + ' failed. The tunnel stays up; run node tools/go-live.mjs to retry.'); return; }
  }
  if (NO_PUBLISH) { console.log('BUILT. dist/ points at the tunnel. Publish with: node tools/go-live.mjs'); return; }
  const now = JSON.parse(fs.readFileSync('deploy/site.json', 'utf8'));
  console.log(`READY. ${now.url} is live. Leave this window open.`);
};
cf.stdout.on('data', onData); cf.stderr.on('data', onData);
cf.on('exit', (code) => { console.log(`The tunnel stopped (code ${code}). The page shows its saved copy until you run this again.`); process.exit(1); });
