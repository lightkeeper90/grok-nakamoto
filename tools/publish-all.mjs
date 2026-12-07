// Build, publish to Netlify (15 credits) and point the domain, in one go.
// Everything it prints is also saved to data/publish.log so a closed window loses nothing.
//   node tools/publish-all.mjs [domain] [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const dry = process.argv.includes('--dry');
const domain = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'grokamoto.xyz';
fs.mkdirSync('data', { recursive: true });
const log = fs.createWriteStream('data/publish.log', { flags: 'w' });
const say = (s) => { process.stdout.write(s); log.write(s); };

const step = (label, args) => new Promise((done) => {
  say(`\n== ${label} (${new Date().toISOString()})\n`);
  const p = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => say(String(d)));
  p.stderr.on('data', (d) => say(String(d)));
  p.on('error', (e) => { say(`could not start: ${e.message}\n`); done(1); });
  p.on('close', (code) => done(code ?? 1));
});

const steps = [
  ['Build the page', ['tools/build-static.mjs']],
  ['Publish to Netlify', dry ? ['tools/go-live.mjs', '--dry'] : ['tools/go-live.mjs']],
  ...(dry ? [] : [[`Point ${domain} at it`, ['tools/set-domain.mjs', domain]]]),
];
let failed = '';
for (const [label, args] of steps) {
  const code = await step(label, args);
  if (code) { failed = label; break; }
}
say(failed ? `\nSTOPPED at "${failed}". Nothing after it ran.\n` : '\nALL DONE.\n');
await new Promise((r) => log.end(r));
process.exit(failed ? 1 : 0);
