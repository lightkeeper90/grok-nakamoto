// Builds the copy of the page that goes on Netlify: node tools/build-static.mjs
// Needs the local server on :5850. Writes dist/ and deploy/grok-core-netlify-latest.zip.
// The hosted page reads the live log from this PC through the tunnel address in data/public-host.txt;
// when the PC is off it shows dist/snapshot.json, a saved copy of the real log taken at build time.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const BASE = process.env.BASE || 'http://127.0.0.1:5850';
const VERSION = fs.readFileSync('VERSION', 'utf8').trim();
const DIST = 'dist';
fs.rmSync(DIST, { recursive: true, force: true });
fs.cpSync('site', DIST, { recursive: true });

// 1) the live server's public address (written by tools/start-public.mjs). Empty = saved copy only.
const apiHost = (process.env.GROK_CORE_API ?? (fs.existsSync('data/public-host.txt') ? fs.readFileSync('data/public-host.txt', 'utf8') : '')).trim();
if (apiHost && !/^https:\/\/[a-z0-9.-]+$/.test(apiHost)) throw new Error('bad live address: ' + apiHost);
let html = fs.readFileSync(`${DIST}/index.html`, 'utf8');
const tag = '<script src="js/app.js';
if (!html.includes(tag)) throw new Error('could not find the app script tag in index.html');
html = html.replace(tag, () => `<script>window.GROK_CORE_API = ${JSON.stringify(apiHost)};</script>\n${tag}`);
fs.writeFileSync(`${DIST}/index.html`, html);

// 2) saved copy of the real log: the state and the newest 600 entries, exactly as the server gives them
const get = async (p) => { const r = await fetch(BASE + p); if (!r.ok) throw new Error(`${p} -> ${r.status}`); return r.json(); };
const state = await get('/api/state');
if (state.version !== VERSION) throw new Error(`the running server is ${state.version} but VERSION says ${VERSION}: restart it first`);
let events = await get('/api/events?limit=300');
if (events.length === 300) events = events.concat(await get(`/api/events?limit=300&before=${events[events.length - 1].n}`));
fs.writeFileSync(`${DIST}/snapshot.json`, JSON.stringify({ builtAt: new Date().toISOString(), state, events }));
fs.writeFileSync(`${DIST}/_headers`, '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n'
  + '/models/*\n  Cache-Control: public, max-age=604800\n/vendor/*\n  Cache-Control: public, max-age=604800\n');

// 3) safety scan: no keys, tokens, home paths or personal details in anything we ship
const bad = [/sk-ant-/, /sk-proj-/, /xai-[A-Za-z0-9]{20,}/, /gmail\.com/i, /Users[\\/]+User/i, /[\\/]keys[\\/]/i, /rpcpassword/i, /__cookie__/];
// Personal words to block live outside the repository: one regular expression per line in data/scan-extra.txt.
if (fs.existsSync('data/scan-extra.txt')) for (const line of fs.readFileSync('data/scan-extra.txt', 'utf8').split(/\r?\n/)) if (line.trim()) bad.push(new RegExp(line.trim(), 'i'));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(DIST);
for (const f of files.filter((f) => /\.(html|js|css|json|txt|svg|glb)$/.test(f) || path.basename(f).startsWith('_'))) {
  const t = fs.readFileSync(f, f.endsWith('.glb') ? 'latin1' : 'utf8'); // a model file can carry file paths in its header
  for (const re of bad) if (re.test(t)) throw new Error(`blocked: ${re} found in ${f}`);
}

// 4) single "latest" zip
fs.mkdirSync('deploy', { recursive: true });
execFileSync('python', ['-I', '-c', `import zipfile,os
z=zipfile.ZipFile('deploy/grok-core-netlify-latest.zip','w',zipfile.ZIP_DEFLATED)
for r,_,fs_ in os.walk('dist'):
    for f in fs_:
        p=os.path.join(r,f); z.write(p, os.path.relpath(p,'dist').replace(os.sep,'/'))
z.close()`]);
fs.writeFileSync('deploy/built.json', JSON.stringify({ version: VERSION, apiHost, builtAt: new Date().toISOString() }, null, 2));
const size = files.reduce((n, f) => n + fs.statSync(f).size, 0);
console.log(`live server: ${apiHost || '(none, saved copy only)'}`);
console.log(`built ${DIST}/ v${VERSION}: ${events.length} log entries saved, ${files.length} files, ${(size / 1e6).toFixed(2)} MB; scan clean; zip at deploy/grok-core-netlify-latest.zip`);
