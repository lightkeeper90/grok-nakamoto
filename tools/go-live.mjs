// One-click publish of dist/ to Netlify (one production publish = 15 credits).
//   node tools/go-live.mjs [--dry]
// The first run creates the Netlify site and saves its id in deploy/site.json.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const dry = process.argv.includes('--dry');
const sh = (cmd) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const run = (cmd, tries = 2) => {
  for (let i = 1; ; i++) {
    try { return sh(cmd); } catch (e) {
      if (i >= tries) { console.error(`FAILED: ${cmd}\n${String(e.stderr || e.message).split('\n').slice(0, 6).join('\n')}`); process.exit(1); }
    }
  }
};
if (!fs.existsSync('dist/index.html') || !fs.existsSync('dist/snapshot.json')) { console.error('dist/ is missing: run node tools/build-static.mjs first (the server must be running).'); process.exit(1); }
const stateFile = 'deploy/site.json';
let site = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
const NAMES = ['grok-core', 'grokcore-lab', 'grok-core-lab', 'grok-core-agents'];
if (dry) { console.log(site ? `would publish dist/ to ${site.name} (${site.id})` : `would create a site (first free of: ${NAMES.join(', ')}) and publish dist/`); process.exit(0); }
let out;
if (site?.id) out = run(`netlify deploy --prod --dir dist --no-build --site ${site.id} --json`);
else {
  for (const name of NAMES) {
    try { out = sh(`netlify deploy --prod --dir dist --no-build --site-name ${name} --json`); break; } catch (e) { console.log(`"${name}" did not work (${String(e.stderr || e.message).split('\n')[0].slice(0, 120)}), trying the next name`); }
  }
  if (!out) { console.error('No site name worked. Nothing was published.'); process.exit(1); }
}
const j = JSON.parse(out.slice(out.indexOf('{')));
const built = fs.existsSync('deploy/built.json') ? JSON.parse(fs.readFileSync('deploy/built.json', 'utf8')) : {};
site = { ...(site || {}), apiHost: built.apiHost || '', version: built.version, id: j.site_id, name: j.site_name, url: (j.url || j.deploy_url || '').replace(/^http:/, 'https:'), deployId: j.deploy_id, at: new Date().toISOString() };
fs.mkdirSync('deploy', { recursive: true });
fs.writeFileSync(stateFile, JSON.stringify(site, null, 2));
console.log(`LIVE: ${site.url}`);
