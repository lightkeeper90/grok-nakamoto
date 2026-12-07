// Research Agent: watches the repositories from the brief, the two quantum BIPs and new papers.
import { get } from '../core/http.mjs';
import { setFact } from '../core/store.mjs';

const REPOS = ['bitcoin/bitcoin', 'bitcoin/bips', 'EspressoSystems/PQSB', 'fireblocks-labs/pqb', 'xai-org/grok-build'];
const BIPS = [360, 361];
const GH = 'https://api.github.com';
const ARXIV = 'https://export.arxiv.org/api/query?search_query=all:%22post-quantum%22+AND+all:bitcoin&sortBy=submittedDate&sortOrder=descending&max_results=8';
const firstLine = (s) => String(s || '').split('\n')[0].slice(0, 140);

function parseBipHeader(text) {
  const pre = text.match(/<pre>([\s\S]*?)<\/pre>/);
  const out = {};
  if (!pre) return out;
  for (const line of pre[1].split('\n')) {
    const m = line.match(/^\s{2}([A-Za-z-]+):\s*(.+)$/);
    if (m) out[m[1].toLowerCase()] = m[2].trim();
  }
  return out;
}

async function watchRepo(ctx, repo) {
  const mem = (ctx.mem.repos ??= {});
  const state = (mem[repo] ??= {});
  const res = await get(`${GH}/repos/${repo}/commits?per_page=10`, { etag: state.etag, headers: { accept: 'application/vnd.github+json' } });
  if (res.status === 304) return 0;
  state.etag = res.etag;
  const commits = res.data;
  if (!commits.length) return 0;
  const head = commits[0];
  if (!state.head) {
    ctx.emit('source', `Now watching ${repo}`, `Newest commit ${head.sha.slice(0, 7)}: ${firstLine(head.commit.message)}`,
      { repo, head: head.sha, date: head.commit.author.date, url: head.html_url });
  } else if (state.head !== head.sha) {
    const fresh = [];
    for (const c of commits) { if (c.sha === state.head) break; fresh.push(c); }
    for (const c of fresh.slice(0, 4).reverse()) {
      ctx.emit('source', `${repo}: ${firstLine(c.commit.message)}`, `Commit ${c.sha.slice(0, 7)} on ${c.commit.author.date.slice(0, 10)}.`,
        { repo, head: c.sha, date: c.commit.author.date, url: c.html_url });
    }
    if (fresh.length > 4) ctx.log(`${repo}: ${fresh.length - 4} more new commits not listed one by one.`);
  }
  const changed = state.head !== head.sha;
  state.head = head.sha;
  state.headDate = head.commit.author.date;
  state.headMessage = firstLine(head.commit.message);
  return changed ? 1 : 0;
}

async function watchBip(ctx, n) {
  const mem = (ctx.mem.bips ??= {});
  const state = (mem[n] ??= {});
  const file = `bip-0${n}.mediawiki`;
  const res = await get(`${GH}/repos/bitcoin/bips/commits?path=${file}&per_page=1`, { etag: state.etag, headers: { accept: 'application/vnd.github+json' } });
  if (res.status === 304 || !res.data.length) return 0;
  state.etag = res.etag;
  const c = res.data[0];
  if (state.sha === c.sha) return 0;
  const text = (await get(`https://raw.githubusercontent.com/bitcoin/bips/${c.sha}/${file}`, { as: 'text' })).data;
  const h = parseBipHeader(text);
  const before = state.header;
  const fact = { number: n, title: h.title, status: h.status, version: h.version || null, changed: c.commit.author.date, sha: c.sha, url: `https://github.com/bitcoin/bips/blob/master/${file}` };
  const versionText = h.version ? `, version ${h.version}` : '';
  if (!before) {
    ctx.emit('finding', `BIP-${n} "${h.title}" is ${h.status}${versionText}`,
      `Last changed ${c.commit.author.date.slice(0, 10)} in commit ${c.sha.slice(0, 7)}: ${firstLine(c.commit.message)}. Layer: ${h.layer || 'not stated'}.`, { bip: fact, repo: 'bitcoin/bips', head: c.sha });
  } else {
    const moves = [];
    if (before.status !== h.status) moves.push(`status ${before.status} to ${h.status}`);
    if (before.version !== h.version) moves.push(`version ${before.version} to ${h.version}`);
    ctx.emit('finding', `BIP-${n} changed${moves.length ? ': ' + moves.join(', ') : ''}`,
      `Commit ${c.sha.slice(0, 7)} on ${c.commit.author.date.slice(0, 10)}: ${firstLine(c.commit.message)}.`, { bip: fact, repo: 'bitcoin/bips', head: c.sha });
  }
  state.sha = c.sha;
  state.header = h;
  setFact('bip' + n, fact);
  ctx.save(`research/bips/bip-${n}.json`, fact);
  return 1;
}

async function watchPapers(ctx) {
  if (ctx.mem.papersAt && Date.now() - ctx.mem.papersAt < 6 * 3600e3) return 0;
  const xml = (await get(ARXIV, { as: 'text', timeoutMs: 30000 })).data;
  ctx.mem.papersAt = Date.now();
  const seen = (ctx.mem.papers ??= []);
  let added = 0;
  for (const entry of xml.split('<entry>').slice(1)) {
    const id = entry.match(/<id>http:\/\/arxiv\.org\/abs\/([^<]+)<\/id>/)?.[1];
    const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1].replace(/\s+/g, ' ').trim();
    const published = entry.match(/<published>([^<]+)<\/published>/)?.[1];
    if (!id || !title || seen.includes(id)) continue;
    seen.push(id);
    added++;
    ctx.emit('source', `Paper: ${title}`, `arXiv ${id}, published ${published?.slice(0, 10)}.`, { paper: id, published, url: `https://arxiv.org/abs/${id}` });
  }
  if (seen.length > 200) seen.splice(0, seen.length - 200);
  return added;
}

export default {
  id: 'research',
  name: 'Research Agent',
  role: 'Repositories, proposals and papers',
  objective: 'Watch Bitcoin Core, the BIPs, the post-quantum repositories and new papers, and tell the other agents the moment something changes.',
  everyMs: 15 * 60e3,
  async run(ctx) {
    let changes = 0;
    for (const repo of REPOS) {
      try { changes += await watchRepo(ctx, repo); } catch (e) { ctx.log(`Could not read ${repo}: ${e.message}`); }
    }
    for (const n of BIPS) {
      try { changes += await watchBip(ctx, n); } catch (e) { ctx.log(`Could not read BIP-${n}: ${e.message}`); }
    }
    try { changes += await watchPapers(ctx); } catch (e) { ctx.log(`Could not read arXiv: ${e.message}`); }
    const heads = Object.fromEntries(Object.entries(ctx.mem.repos || {}).map(([r, s]) => [r, { head: s.head, date: s.headDate, message: s.headMessage }]));
    ctx.save('research/heads.json', heads);
    if (changes) ctx.commit(`Record ${changes} change${changes === 1 ? '' : 's'} across the watched sources`);
    else ctx.log('Checked five repositories, two BIPs and the paper feed: nothing new since the last round.');
  },
};
