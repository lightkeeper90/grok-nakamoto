// Grok Nakamoto server (project folder grok-core): runs the agents on timers, keeps the log, serves the page and its live data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, DATA, events, verified, emit, subscribe, loadEvents, memory, saveMemory, postTask, takeTasks, pendingTasks, onTask, facts, setFact, readJson, config } from './core/store.mjs';
import { startRegtest, stopRegtest, regtestUp, regtestHeight, coreVersion, chainRebuilt } from './core/regtest.mjs';
import { ensureWorkspace, writeFile, commit } from './core/gitws.mjs';
import { grokStatus, think } from './core/grok.mjs';
import { createGuardian, getGuardian, removeGuardian, scanGuardian, staleGuardians, publicGuardian, guardianCount } from './core/guardian.mjs';
import research from './agents/research.mjs';
import quantum from './agents/quantum.mjs';
import core from './agents/core.mjs';
import privacy from './agents/privacy.mjs';
import security from './agents/security.mjs';
import verify from './agents/verify.mjs';

const PORT = Number(process.env.PORT || 5850);
const VERSION = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const AGENTS = [research, quantum, core, privacy, security, verify];
const SITE = path.join(ROOT, 'site');
const startedAt = new Date().toISOString();

// ---- scheduler: one agent works at a time ----
const sched = new Map(AGENTS.map((a, i) => [a.id, { status: 'idle', current: null, lastRunAt: memory('scheduler')[a.id] || null, nextRunAt: Date.now() + 3000 + i * 6000, runs: 0 }]));
let busy = false;
onTask((task) => { const s = sched.get(task.to); if (s) s.nextRunAt = Date.now(); });

async function reflect(agent, produced) {
  if (!grokStatus().enabled || !produced.length) return;
  const results = JSON.stringify(produced.map((e) => ({ type: e.type, title: e.title, body: e.body }))).slice(0, 6000);
  try {
    const r = await think({
      system: `You are the ${agent.name} of Grok Nakamoto, an autonomous Bitcoin research network. Your objective: ${agent.objective} Write plainly for a non-expert. Use only the numbers in the results you are given; never invent a figure. At most three sentences on what the results mean, then one line starting "Next:" with your next objective.`,
      prompt: `Results from the round you just finished:\n${results}`,
    });
    if (r) emit(agent.id, 'grok', r.text.split('\n')[0].slice(0, 160), r.text, { costUsd: Number(r.costUsd.toFixed(5)), model: grokStatus().model });
  } catch (e) {
    emit(agent.id, 'log', `Grok could not be reached this round: ${e.message}`);
  }
}

async function runAgent(agent) {
  const s = sched.get(agent.id);
  busy = true;
  s.status = 'working';
  s.current = 'Starting a round';
  const produced = [];
  const ctx = {
    mem: memory(agent.id),
    tasks: takeTasks(agent.id),
    emit: (type, title, body, data) => { s.current = title; const ev = emit(agent.id, type, title, body, data); if (type !== 'log') produced.push(ev); return ev; },
    log: (text) => { s.current = text; return emit(agent.id, 'log', text); },
    post: (to, kind, payload) => postTask(agent.id, to, kind, payload),
    save: (rel, content) => writeFile(rel, content),
    commit: (message) => {
      const c = commit(agent.name, agent.id, message);
      if (c) emit(agent.id, 'commit', message, c.files.join(', '), { sha: c.sha, files: c.files });
      return c;
    },
  };
  try {
    await agent.run(ctx);
  } catch (e) {
    emit(agent.id, 'log', `This round stopped early: ${e.message}`);
  }
  saveMemory(agent.id);
  await reflect(agent, produced);
  s.status = 'idle';
  s.current = null;
  s.runs++;
  s.lastRunAt = new Date().toISOString();
  s.nextRunAt = pendingTasks(agent.id) ? Date.now() : Date.now() + agent.everyMs;
  memory('scheduler')[agent.id] = s.lastRunAt;
  saveMemory('scheduler');
  busy = false;
}

let guardianBusy = false;
async function guardianRound() {
  if (guardianBusy) return;
  guardianBusy = true;
  for (const g of staleGuardians(15 * 60e3, 3)) {
    try { await scanGuardian(g); } catch { /* the next round tries again */ }
  }
  guardianBusy = false;
}

function tick() {
  if (busy) return;
  const due = AGENTS.map((a) => [a, sched.get(a.id)]).filter(([, s]) => s.nextRunAt <= Date.now()).sort((x, y) => x[1].nextRunAt - y[1].nextRunAt)[0];
  if (due) runAgent(due[0]);
}

// ---- API ----
const withCheck = (e) => (verified.has(e.id) ? { ...e, check: verified.get(e.id) } : e);
function countBy(agentId) {
  const c = {};
  for (const e of events) if (!agentId || e.agent === agentId) c[e.type] = (c[e.type] || 0) + 1;
  return c;
}
let stateCache = { at: 0, body: null };
async function state() {
  if (Date.now() - stateCache.at < 2000) return stateCache.body; // many visitors, one answer every 2 s
  const body = await buildState();
  stateCache = { at: Date.now(), body };
  return body;
}
async function buildState() {
  const totals = countBy();
  let pass = 0, fail = 0, checksPass = 0, checksFail = 0;
  for (const e of events) {
    if (e.type === 'experiment') e.data.pass ? pass++ : fail++;
    if (e.type === 'verification') e.data.pass ? checksPass++ : checksFail++;
  }
  return {
    version: VERSION, startedAt, now: new Date().toISOString(), firstEventAt: events[0]?.t || null,
    agents: AGENTS.map((a) => {
      const s = sched.get(a.id);
      const last = [...events].reverse().find((e) => e.agent === a.id && e.type !== 'log' && e.type !== 'commit');
      return { id: a.id, name: a.name, role: a.role, objective: a.objective, everyMin: a.everyMs / 60e3, status: s.status, current: s.current,
        lastRunAt: s.lastRunAt, nextRunAt: new Date(s.nextRunAt).toISOString(), runs: s.runs, counts: countBy(a.id), last: last ? { title: last.title, t: last.t, type: last.type } : null };
    }),
    grok: grokStatus(),
    chain: { regtestUp: regtestUp(), regtestHeight: await regtestHeight(), coreVersion: coreVersion() },
    totals: { events: events.length, ...totals, experimentsPass: pass, experimentsFail: fail, checksPass, checksFail, guardians: guardianCount() },
    facts: { bip360: facts.bip360 || null, bip361: facts.bip361 || null, coreRelease: facts.coreRelease || null },
  };
}

function listEvents(q) {
  const types = q.get('types') ? new Set(q.get('types').split(',')) : null;
  const agent = q.get('agent');
  const before = Number(q.get('before')) || Infinity;
  const limit = Math.min(Number(q.get('limit')) || 50, 300);
  const out = [];
  for (let i = events.length - 1; i >= 0 && out.length < limit; i--) {
    const e = events[i];
    if (e.n >= before || (agent && e.agent !== agent) || (types && !types.has(e.type))) continue;
    out.push(withCheck(e));
  }
  return out;
}
// Newest event of a type for each distinct value of data[key] (for example the latest benchmark per scheme).
function latestBy(type, key) {
  const seen = new Map();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type !== type || e.data?.[key] === undefined || seen.has(e.data[key])) continue;
    seen.set(e.data[key], withCheck(e));
  }
  return [...seen.values()];
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.webp': 'image/webp', '.glb': 'model/gltf-binary' };
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > 4096) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new Error('bad json')); } });
});
const created = []; // timestamps of recent guardian creations, a simple flood guard
const createdBy = new Map(); // visitor address -> timestamps, so one visitor cannot use up everyone's share
let streams = 0;
// The hosted page (Netlify) calls this server from another address. Only that page and this PC are let in.
let originCache = { at: 0, set: new Set() };
function allowedOrigins() {
  if (Date.now() - originCache.at < 10000) return originCache.set;
  const set = new Set(config().publicOrigins || []);
  const site = readJson(path.join(ROOT, 'deploy', 'site.json'), null);
  if (site?.url) set.add(String(site.url).replace(/^http:/, 'https:').replace(/\/$/, ''));
  originCache = { at: Date.now(), set };
  return set;
}
const lastManualScan = new Map();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const origin = req.headers.origin;
  if (origin && p.startsWith('/api/') && allowedOrigins().has(origin)) { res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'origin'); }
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, DELETE', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' }); return res.end(); }
  try {
    if (p === '/api/state') return json(res, 200, await state());
    if (p === '/api/events') return json(res, 200, listEvents(url.searchParams));
    if (p === '/api/latest') return json(res, 200, latestBy(url.searchParams.get('type'), url.searchParams.get('key')));
    if (p === '/api/stream') {
      if (streams >= 40) return json(res, 503, { error: 'Too many live connections.' });
      streams++;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      const off = subscribe((ev) => res.write(`data: ${JSON.stringify(withCheck(ev))}\n\n`));
      const beat = setInterval(() => res.write(': beat\n\n'), 25000);
      req.on('close', () => { streams--; off(); clearInterval(beat); });
      return;
    }
    if (p === '/api/guardians' && req.method === 'POST') {
      const now = Date.now();
      while (created.length && now - created[0] > 3600e3) created.shift();
      if (created.length >= 60) return json(res, 429, { error: 'Too many new guardians in the last hour. Try again later.' });
      const who = String(req.headers['cf-connecting-ip'] || 'local');
      const mine = (createdBy.get(who) || []).filter((t) => now - t < 3600e3);
      if (who !== 'local' && mine.length >= 5) return json(res, 429, { error: 'You have deployed 5 guardians in the last hour. Try again later.' });
      if (createdBy.size > 5000) createdBy.clear();
      const body = await readBody(req);
      const r = createGuardian(body.address);
      if (r.error) return json(res, 400, { error: r.error });
      created.push(now); mine.push(now); createdBy.set(who, mine);
      try { await scanGuardian(r.guardian); } catch (e) { return json(res, 502, { error: `The guardian was created but the first scan failed (${e.message}). It will try again shortly.`, guardian: publicGuardian(r.guardian) }); }
      return json(res, 200, { guardian: publicGuardian(r.guardian) });
    }
    const gm = p.match(/^\/api\/guardians\/([0-9a-f]{24})(\/scan)?$/);
    if (gm) {
      const g = getGuardian(gm[1]);
      if (!g) return json(res, 404, { error: 'No guardian with that id on this server.' });
      if (req.method === 'DELETE') { removeGuardian(g.id); return json(res, 200, { ok: true }); }
      if (gm[2] && req.method === 'POST') {
        if (Date.now() - (lastManualScan.get(g.id) || 0) < 30000) return json(res, 429, { error: 'Scanned moments ago. Try again in half a minute.' });
        lastManualScan.set(g.id, Date.now());
        await scanGuardian(g);
      }
      return json(res, 200, { guardian: publicGuardian(g) });
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'Unknown endpoint.' });

    // Static files from site/, never outside it.
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p.slice(1));
    const file = path.resolve(SITE, rel);
    if (!file.startsWith(SITE + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: e.message });
  }
});

// ---- start ----
loadEvents();
ensureWorkspace();
server.listen(PORT, '127.0.0.1', () => console.log(`Grok Nakamoto ${VERSION} on http://localhost:${PORT}`));
const chainOk = await startRegtest().catch((e) => { console.log('test chain failed to start:', e.message); return false; });
console.log(chainOk ? `test chain up (Bitcoin Core ${coreVersion()})` : 'test chain not running');
fs.writeFileSync(path.join(DATA, 'server.pid'), String(process.pid));
if (chainOk && chainRebuilt()) {
  const hadTxs = events.some((e) => e.type === 'tx');
  setFact('chainRebuiltAt', new Date().toISOString());
  memory('core').pending = {};
  delete memory('core').lastP2mrAddress;
  delete memory('quantum').inflight;
  saveMemory('core'); saveMemory('quantum');
  if (hadTxs) emit('core', 'log', 'The private test chain was rebuilt from its first block after an unclean stop. Earlier test transactions are no longer on it.');
}
setInterval(tick, 2000);
setInterval(guardianRound, 120000);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await stopRegtest();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
