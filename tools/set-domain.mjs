// Points a custom domain at the Netlify site and asks for its HTTPS certificate. Safe to run again.
//   node tools/set-domain.mjs grokamoto.xyz
// DNS at the registrar must be: ALIAS @ -> apex-loadbalancer.netlify.com, CNAME www -> <site>.netlify.app
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const file = 'deploy/site.json';
const site = JSON.parse(fs.readFileSync(file, 'utf8'));
const domain = (process.argv[2] || site.domain || '').trim().toLowerCase();
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) { console.error('Give the domain, for example: node tools/set-domain.mjs grokamoto.xyz'); process.exit(1); }
const api = (method, body) => {
  const data = JSON.stringify({ site_id: site.id, ...(body ? { body } : {}) }).replace(/"/g, '\\"');
  return JSON.parse(execSync(`netlify api ${method} --data "${data}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
};
const now = api('updateSite', { custom_domain: domain, domain_aliases: ['www.' + domain] });
console.log(`Netlify site ${now.name}: domain ${now.custom_domain}, also ${(now.domain_aliases || []).join(', ')}`);
fs.writeFileSync(file, JSON.stringify({ ...site, domain, url: site.url }, null, 2));
try {
  const cert = api('provisionSiteTLSCertificate');
  console.log(`HTTPS certificate: ${cert.state || 'requested'}`);
  api('updateSite', { force_ssl: true });
  console.log('HTTPS is forced.');
} catch (e) {
  console.log('HTTPS certificate not ready yet (Netlify issues it once the DNS has spread, usually within the hour). Run this again later to force HTTPS.');
}
console.log(`Open https://${domain}`);
