// Append-only event log, per-agent memory, shared facts, config. Everything the page shows comes from here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA = process.env.GROK_CORE_DATA || path.join(ROOT, 'data');
export const WORKSPACE = process.env.GROK_CORE_WORKSPACE || path.join(ROOT, 'workspace');
fs.mkdirSync(path.join(DATA, 'memory'), { recursive: true });

const EVENTS_FILE = path.join(DATA, 'events.jsonl');
const MAX_IN_MEMORY = 20000;

export const events = []; // oldest first
export const verified = new Map(); // event id -> { pass, by, method }
let lastHash = '0'.repeat(64);
let seq = 0;
const subscribers = new Set();

function index(ev) {
  events.push(ev);
  if (events.length > MAX_IN_MEMORY) events.shift();
  if (ev.type === 'verification' && ev.data?.target) verified.set(ev.data.target, { pass: !!ev.data.pass, by: ev.id, method: ev.data.method });
}

export function loadEvents() {
  if (!fs.existsSync(EVENTS_FILE)) return;
  for (const line of fs.readFileSync(EVENTS_FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      index(ev);
      lastHash = ev.h;
      seq = Math.max(seq, ev.n);
    } catch { /* a torn last line after a crash is skipped */ }
  }
}

// Each event carries the hash of the one before it, so the log cannot be quietly rewritten.
export function emit(agent, type, title, body = '', data = {}) {
  const core = { n: ++seq, t: new Date().toISOString(), agent, type, title, body, data };
  const h = crypto.createHash('sha256').update(lastHash + JSON.stringify(core)).digest('hex');
  const ev = { id: 'e' + core.n, ...core, prev: lastHash.slice(0, 16), h };
  lastHash = h;
  fs.appendFileSync(EVENTS_FILE, JSON.stringify(ev) + '\n');
  index(ev);
  for (const fn of subscribers) { try { fn(ev); } catch { /* a dead listener must not stop the log */ } }
  return ev;
}
export function subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); }

// ---- JSON files ----
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}

const memCache = new Map();
export function memory(agent) {
  if (!memCache.has(agent)) memCache.set(agent, readJson(path.join(DATA, 'memory', agent + '.json'), {}));
  return memCache.get(agent);
}
export function saveMemory(agent) {
  writeJson(path.join(DATA, 'memory', agent + '.json'), memory(agent));
}

// Facts agents share with each other and with the guardians (for example the live status of BIP-360).
export const facts = readJson(path.join(DATA, 'facts.json'), {});
export function setFact(key, value) {
  facts[key] = value;
  writeJson(path.join(DATA, 'facts.json'), facts);
}

const CONFIG_FILE = path.join(DATA, 'config.json');
const DEFAULT_CONFIG = { grokDailyCapUsd: 0, grokModel: 'grok-4.3' };
export function config() {
  if (!fs.existsSync(CONFIG_FILE)) writeJson(CONFIG_FILE, DEFAULT_CONFIG);
  return { ...DEFAULT_CONFIG, ...readJson(CONFIG_FILE, {}) };
}

// ---- hand-offs between agents ----
const TASKS_FILE = path.join(DATA, 'tasks.json');
let tasks = readJson(TASKS_FILE, []);
const taskListeners = new Set();
export function postTask(from, to, kind, payload) {
  const task = { id: 't' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), from, to, kind, payload, at: new Date().toISOString() };
  tasks.push(task);
  writeJson(TASKS_FILE, tasks);
  for (const fn of taskListeners) fn(task);
  return task;
}
export function takeTasks(agent) {
  const mine = tasks.filter((t) => t.to === agent);
  if (mine.length) { tasks = tasks.filter((t) => t.to !== agent); writeJson(TASKS_FILE, tasks); }
  return mine;
}
export const pendingTasks = (agent) => tasks.filter((t) => t.to === agent).length;
export function onTask(fn) { taskListeners.add(fn); }
