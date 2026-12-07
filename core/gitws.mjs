// The agents' shared git repository. Every result file an agent keeps is committed here under its own name.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { WORKSPACE } from './store.mjs';

const git = (args, opts = {}) => execFileSync('git', args, { cwd: WORKSPACE, encoding: 'utf8', windowsHide: true, ...opts }).trim();

export function ensureWorkspace() {
  fs.mkdirSync(WORKSPACE, { recursive: true });
  if (!fs.existsSync(path.join(WORKSPACE, '.git'))) {
    git(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(WORKSPACE, 'README.md'), '# GROK CORE workspace\n\nResult files written and committed by the research agents. Nothing here is pushed anywhere.\n');
    git(['add', '-A']);
    git(['-c', 'user.name=GROK CORE', '-c', 'user.email=core@grok-core.local', 'commit', '-q', '-m', 'Start the workspace']);
  }
  git(['config', 'core.autocrlf', 'false']);
  git(['config', 'core.safecrlf', 'false']);
}

export function writeFile(rel, content) {
  const full = path.join(WORKSPACE, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 1) + '\n');
}
export const readFile = (rel) => fs.readFileSync(path.join(WORKSPACE, rel), 'utf8');

// Commits whatever changed. Returns { sha, files } or null when nothing changed.
export function commit(agentName, agentId, message) {
  git(['add', '-A']);
  const changed = git(['diff', '--cached', '--name-only']);
  if (!changed) return null;
  git(['-c', `user.name=${agentName}`, '-c', `user.email=${agentId}@grok-core.local`, 'commit', '-q', '-m', message]);
  return { sha: git(['rev-parse', '--short', 'HEAD']), files: changed.split('\n') };
}
