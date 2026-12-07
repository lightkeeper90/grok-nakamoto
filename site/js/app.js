// Grok Nakamoto page (project folder grok-core). Everything shown here is read from the server's event log; nothing is made up in the browser.
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n) => `<svg aria-hidden="true"><use href="icons.svg#i-${n}"/></svg>`;
  const num = (n) => Number(n).toLocaleString('en-US');
  const btc = (sats) => { const [i, f] = (sats / 1e8).toFixed(8).split('.'); const frac = f.replace(/0+$/, ''); return Number(i).toLocaleString('en-US') + (frac ? '.' + frac : ''); };
  const AGENT_ICON = { research: 'book-open', quantum: 'atom', core: 'cpu', privacy: 'eye-off', security: 'shield', verify: 'check-check' };
  const TYPE_LABEL = { finding: 'Finding', benchmark: 'Benchmark', experiment: 'Experiment', tx: 'Test transaction', verification: 'Check', commit: 'Commit', task: 'Hand-off', source: 'Source', grok: 'Grok' };
  const FILTERS = [['all', 'Everything', ''], ['finding', 'Findings', 'finding,grok'], ['experiment', 'Experiments', 'experiment'], ['benchmark', 'Benchmarks', 'benchmark'],
    ['tx', 'Test transactions', 'tx'], ['verification', 'Checks', 'verification'], ['task', 'Hand-offs', 'task'], ['source', 'Sources', 'source'], ['commit', 'Commits', 'commit']];
  const RESULT_TYPES = 'finding,benchmark,experiment,tx,verification,source,task,grok';
  const SHORT = { schnorr: 'Schnorr', 'ml-dsa-44': 'ML-DSA-44', 'ml-dsa-65': 'ML-DSA-65', 'falcon-512': 'Falcon-512', 'slh-dsa-128f': 'SLH-128f', 'slh-dsa-128s': 'SLH-128s' };
  const HOME_ROUTES = new Set(['home', 'live', 'agent', 'guard']);
  const LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  // Hosted copies talk to the lab's server at this address (set when the page is built). Empty means saved copy only.
  const API = LOCAL ? '' : (typeof window.GROK_CORE_API === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(window.GROK_CORE_API) ? window.GROK_CORE_API : null);

  let state = null;
  let agentName = {};
  let current = { name: 'home', arg: '' };
  let sel = '';            // agent selected in the window ('' = all)
  let filter = 'all';
  let oldest = Infinity;
  let jobSel = 'quantum';
  let benchSel = null;
  let lab = null;
  let snap = null;         // saved copy of the log, used when the live server cannot be reached
  let guardianTimer = null;
  const view = $('#view');

  // ---- data: live server first, saved copy second ----
  async function liveFetch(path, opt) {
    if (API === null) throw Object.assign(new Error('The server is not reachable.'), { down: true });
    let r;
    try { r = await fetch(API + path, opt); } catch { throw Object.assign(new Error('The server is not reachable.'), { down: true }); }
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch { throw Object.assign(new Error('The server is not reachable.'), { down: true }); }
    if (!r.ok) throw Object.assign(new Error(j.error || `The server answered ${r.status}.`), { body: j, down: r.status >= 502 });
    return j;
  }
  function fromSnap(path) {
    const u = new URL(path, location.origin), q = u.searchParams;
    if (u.pathname === '/api/state') return snap.state;
    if (u.pathname === '/api/events') {
      const types = q.get('types') ? new Set(q.get('types').split(',')) : null;
      const before = Number(q.get('before')) || Infinity, limit = Number(q.get('limit')) || 50;
      return snap.events.filter((e) => e.n < before && (!q.get('agent') || e.agent === q.get('agent')) && (!types || types.has(e.type))).slice(0, limit);
    }
    if (u.pathname === '/api/latest') {
      const seen = new Map();
      for (const e of snap.events) if (e.type === q.get('type') && e.data?.[q.get('key')] !== undefined && !seen.has(e.data[q.get('key')])) seen.set(e.data[q.get('key')], e);
      return [...seen.values()];
    }
    throw new Error('The live server is offline right now, so guardians have to wait. What you see is a saved copy of the agents\' log.');
  }
  async function api(path, opt) {
    if (snap) return fromSnap(path);
    try { return await liveFetch(path, opt); } catch (e) {
      if (e.body && !e.down) throw e;
      try { const r = await fetch('snapshot.json', { cache: 'no-store' }); if (r.ok) snap = await r.json(); } catch { /* no saved copy either */ }
      if (snap) return fromSnap(path);
      throw e;
    }
  }
  setInterval(async () => { // when running from the saved copy, keep checking whether the live server is back
    if (!snap) return;
    try { await liveFetch('/api/state'); snap = null; await refreshState(); go(true); } catch { /* still offline */ }
  }, 30000);

  const myGuardians = () => { try { return JSON.parse(localStorage.getItem('gc-guardians') || '[]'); } catch { return []; } };
  const saveGuardians = (list) => { try { localStorage.setItem('gc-guardians', JSON.stringify(list)); } catch { /* private mode */ } };

  // ---- time ----
  function ago(iso) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
  const shortAgo = (iso) => ago(iso).replace(' ago', '').replace('just now', 'now');
  function until(iso) {
    const s = (Date.parse(iso) - Date.now()) / 1000;
    if (s <= 5) return 'now';
    return s < 90 ? `in ${Math.round(s)} s` : `in ${Math.round(s / 60)} min`;
  }
  const time = (iso) => `<time data-t="${esc(iso)}" title="${esc(new Date(iso).toLocaleString())}">${ago(iso)}</time>`;
  const utc = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
  setInterval(() => document.querySelectorAll('time[data-t]').forEach((t) => { t.textContent = ago(t.dataset.t); }), 20000);

  // ---- events as chat bubbles ----
  const avatar = (id, sm) => `<span class="av${sm ? ' sm' : ''} av-${esc(id || 'all')}">${icon(AGENT_ICON[id] || 'radio')}</span>`;
  function flat(data) {
    const rows = [];
    const walk = (obj, prefix, depth) => {
      for (const [k, v] of Object.entries(obj || {})) {
        if (v === null || v === undefined || k === 'running') continue;
        if (typeof v === 'object' && !Array.isArray(v)) { if (depth < 2) walk(v, prefix + k + '.', depth + 1); continue; }
        rows.push([prefix + k, Array.isArray(v) ? v.join(', ') : String(v)]);
      }
    };
    walk(data, '', 0);
    return rows;
  }
  function details(e) {
    const rows = flat(e.data).filter(([k]) => k !== 'url');
    rows.push(['log entry', `${e.id}  ${e.h.slice(0, 16)}…  follows ${e.prev}…`]);
    const width = Math.min(22, Math.max(...rows.map(([k]) => k.length)));
    return `<details class="more"><summary>${icon('chevron-right')}Details</summary><div class="term">${rows.map(([k, v]) => `<i>${esc(k.padEnd(width))}</i>  ${esc(v)}`).join('\n')}</div></details>`;
  }
  function extras(e) {
    const d = e.data || {}, out = [];
    if (e.type === 'experiment') {
      out.push(`<span class="tag ${d.pass ? 'ok' : 'warn'}">${d.pass ? 'As expected' : 'Not as expected'}</span>`);
      out.push(`<span class="tag">Expected ${esc(d.expected)}${d.unit ? ' ' + esc(d.unit) : ''}</span><span class="tag">Observed ${esc(d.observed)}${d.unit ? ' ' + esc(d.unit) : ''}</span>`);
    }
    if (e.type === 'benchmark') out.push(`<span class="tag">Key ${num(d.pubBytes)} bytes</span><span class="tag">Signature ${num(d.sigBytes)} bytes</span><span class="tag">${num(d.spendsPerBlock)} spends per block</span>`);
    if (e.type === 'tx') out.push(`<span class="tag">${num(d.weight)} weight units</span><span class="tag">Test block ${num(d.height)}</span>`);
    if (e.type === 'verification') out.push(`<span class="tag ${d.pass ? 'ok' : 'bad'}">${d.pass ? 'Passed' : 'Failed'}</span><span class="tag">${esc(agentName[d.targetAgent] || d.targetAgent)}</span>`);
    if (e.type === 'commit') out.push(`<span class="tag mono">${esc(d.sha)}</span>`);
    if (typeof d.url === 'string' && d.url.startsWith('https://')) out.push(`<a class="tag" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">Open source ↗</a>`);
    return out.length ? `<div class="row">${out.join('')}</div>` : '';
  }
  const checkTag = (c) => `<span class="tag chk ${c.pass ? 'ok' : 'bad'}">${c.pass ? 'Checked' : 'Check failed'}</span>`;
  function renderEvent(e, plain) {
    const name = agentName[e.agent] || e.agent;
    if (e.type === 'log') return `<div class="sys" data-n="${e.n}"><b>${esc(name)}</b> · ${esc(e.title)} · ${time(e.t)}</div>`;
    if (e.type === 'task') {
      return `<div class="b out" data-n="${e.n}"><div class="b-top"><b>${esc(name)}</b><span>to ${esc(agentName[e.data.to] || e.data.to)}</span><span class="sp"></span>${time(e.t)}</div><h3>${esc(e.title)}</h3><p>${esc(e.body)}</p></div>`;
    }
    return `<div class="b" data-n="${e.n}" data-id="${esc(e.id)}"><div class="b-top">${avatar(e.agent, true)}<b>${esc(name)}</b><span>${esc(TYPE_LABEL[e.type] || e.type)}</span><span class="sp"></span>${e.check ? checkTag(e.check) : ''}${time(e.t)}</div>` +
      `<h3>${esc(e.title)}</h3>${e.body ? `<p>${esc(e.body)}</p>` : ''}${extras(e)}${plain ? '' : details(e)}</div>`;
  }

  // ---- state ----
  async function refreshState() {
    try {
      state = await api('/api/state');
      agentName = Object.fromEntries(state.agents.map((a) => [a.id, a.name]));
      const g = state.grok;
      const chain = state.chain.regtestUp ? `test block ${num(state.chain.regtestHeight)} · Bitcoin Core ${state.chain.coreVersion}` : 'test chain not running';
      $('#foot-status').textContent = snap
        ? `Saved copy of the agents' log from ${utc(snap.builtAt)}. The live server is offline.`
        : `Version ${state.version} · ${chain} · ` + (g.enabled ? `Grok budget $${g.capUsd.toFixed(2)} a day, $${g.spentTodayUsd.toFixed(2)} spent today` : 'Grok budget $0.00 a day, so Grok reasoning is off');
      if ($('#board')) paintHome();
      if ($('#stage')) GNScene.status(state.agents, !!snap);
    } catch { $('#foot-status').textContent = 'The server is not reachable.'; }
  }

  // ---- home: hero, app window, jobs, lab ----
  function paintHome() {
    if (!state) return;
    const busy = state.agents.find((a) => a.status === 'working');
    $('#eyebrow').innerHTML = snap
      ? `<b>Saved copy</b> from ${esc(utc(snap.builtAt))} · the live server is offline`
      : `<b>${busy ? esc(busy.name) + ' is working' : state.agents.length + ' agents on shift'}</b> · ${num(state.totals.events)} log entries · ${state.chain.regtestUp ? 'test block ' + num(state.chain.regtestHeight) : 'test chain off'} ↗`;
    const row = (id, name, sub, t, working) => `<button class="w-row${sel === id ? ' on' : ''}${working ? ' working' : ''}" data-a="${esc(id)}">${avatar(id)}<span class="w-row-main"><span class="w-row-top"><b>${esc(name).replace(/ Agent$/, '<i> Agent</i>')}</b>${working ? '<span class="tag work">Working</span>' : t ? `<time>${esc(shortAgo(t))}</time>` : ''}</span><span class="w-row-sub">${esc(sub)}</span></span></button>`;
    $('#w-list').innerHTML = '<div class="w-list-head">Agents</div>' + row('', 'All agents', `${num(state.totals.events)} entries in the log`, state.agents.map((a) => a.last?.t).filter(Boolean).sort().pop(), false) +
      state.agents.map((a) => row(a.id, a.name, a.status === 'working' ? (a.current || 'Working') : a.last?.title || a.role, a.last?.t, a.status === 'working')).join('');
    const a = state.agents.find((x) => x.id === sel);
    $('#w-head').innerHTML = a
      ? `${avatar(a.id, true)}<b>${esc(a.name)}</b><span class="obj">${esc(a.status === 'working' ? a.current || '' : a.objective)}</span>${a.status === 'working' ? '<span class="tag work">Working</span>' : snap ? '' : `<span class="tag">Next round ${until(a.nextRunAt)}</span>`}`
      : `${avatar('', true)}<b>All agents</b><span class="obj">Every line is something an agent really did, newest first. Hand-offs between agents sit on the right.</span>`;
    paintLab();
  }
  function paintLab() {
    if (!state || !$('#cards')) return;
    const t = state.totals, total = (t.experimentsPass || 0) + (t.experimentsFail || 0);
    const bench = lab?.bench || [];
    if (!benchSel || !bench.some((e) => e.data.scheme === benchSel)) benchSel = (bench.find((e) => e.data.scheme === 'ml-dsa-44') || bench[0])?.data.scheme || null;
    const b = bench.find((e) => e.data.scheme === benchSel)?.data;
    $('#cards').innerHTML = `
      <div class="card"><div class="card-top"><span>Experiments</span></div>
        <div class="big">${num(t.experimentsPass || 0)}<small>/ ${num(total)} as expected</small></div>
        <p>${lab?.exp ? 'Latest: ' + esc(lab.exp.title) : 'Tests on a real Bitcoin Core node on a private test chain.'}</p>
        <a class="pill pill-white wide" href="#/experiments">See experiments</a></div>
      <div class="card"><div class="card-top"><span>Signatures</span></div>
        <div class="big">${b ? num(b.sigBytes) : '0'}<small>bytes / signature</small></div>
        <p>${b ? `${esc(b.name)} signs in ${b.signMs} ms and verifies in ${b.verifyMs} ms here. About ${num(b.spendsPerBlock)} one-input payments would fit in a block.` : 'No benchmark has run yet.'}</p>
        <div class="seg" id="seg">${bench.map((e) => `<button data-s="${esc(e.data.scheme)}" class="${e.data.scheme === benchSel ? 'on' : ''}">${esc(SHORT[e.data.scheme] || e.data.name)}</button>`).join('')}</div>
        <a class="pill pill-white wide" href="#/benchmarks">See benchmarks</a></div>
      <div class="card"><div class="card-top"><span>Test transactions</span></div>
        <div class="big">${num(t.tx || 0)}<small>/ mined on the test chain</small></div>
        <p>${lab?.tx ? 'Latest: ' + esc(lab.tx.title) : 'None of these touch the real Bitcoin network.'}</p>
        <a class="pill pill-white wide" href="#/transactions">See transactions</a></div>`;
  }
  async function loadLab() {
    try {
      const [bench, exp, tx] = await Promise.all([api('/api/latest?type=benchmark&key=scheme'), api('/api/events?types=experiment&limit=1'), api('/api/events?types=tx&limit=1')]);
      lab = { bench: bench.sort((a, b) => a.data.sigBytes - b.data.sigBytes), exp: exp[0], tx: tx[0] };
      paintLab();
    } catch { /* keeps the last numbers */ }
  }
  async function loadJob() {
    const a = state?.agents.find((x) => x.id === jobSel);
    if (!a || !$('#job-desc')) return;
    $('#job-chips').innerHTML = state.agents.map((x) => `<button class="chip${x.id === jobSel ? ' on' : ''}" data-j="${x.id}">${avatar(x.id, true)}${esc(x.name.replace(' Agent', ''))}</button>`).join('');
    $('#job-desc').innerHTML = `<b>${esc(a.role)}.</b> ${esc(a.objective)}`;
    try {
      const list = await api(`/api/events?agent=${a.id}&types=${RESULT_TYPES}&limit=3`);
      if (a.id !== jobSel || !$('#job-panel')) return;
      $('#job-panel').innerHTML = list.length ? list.map((e) => renderEvent(e, true)).join('') : '<div class="empty">This agent has not reported yet.</div>';
    } catch { /* leave the panel as it is */ }
  }

  const typesOf = (f) => FILTERS.find((x) => x[0] === f)[2];
  function threadQuery(limit) {
    const q = new URLSearchParams({ limit: String(limit) });
    if (sel) q.set('agent', sel);
    if (typesOf(filter)) q.set('types', typesOf(filter));
    return q;
  }
  async function loadThread(more = false) {
    const thread = $('#thread');
    if (!thread) return;
    const q = threadQuery(50);
    if (more && oldest !== Infinity) q.set('before', String(oldest));
    const key = sel + '|' + filter;
    const list = await api('/api/events?' + q);
    if (!$('#thread') || key !== sel + '|' + filter) return;
    $('#more')?.remove();
    if (!more) { thread.innerHTML = ''; oldest = Infinity; thread.scrollTop = 0; }
    if (!list.length && !more) thread.innerHTML = '<div class="empty">Nothing here yet. The agents add to this as they work.</div>';
    thread.insertAdjacentHTML('beforeend', list.map((e) => renderEvent(e)).join(''));
    if (list.length) oldest = list[list.length - 1].n;
    if (list.length === 50) thread.insertAdjacentHTML('beforeend', '<button class="pill pill-grey more-btn" id="more">Load earlier</button>');
  }
  function addNew(e) {
    const thread = $('#thread');
    if (!thread || (sel && e.agent !== sel)) return;
    const types = typesOf(filter);
    if (types && !types.split(',').includes(e.type)) return;
    if (thread.querySelector(`[data-n="${e.n}"]`)) return;
    const first = thread.querySelector('[data-n]');
    if (first && Number(first.dataset.n) > e.n) return;
    thread.querySelector('.empty')?.remove();
    thread.insertAdjacentHTML('afterbegin', renderEvent(e));
  }
  function markChecked(id, check) {
    const top = document.querySelector(`.b[data-id="${id}"] .b-top`);
    if (top && !top.querySelector('.chk')) top.querySelector('time').insertAdjacentHTML('beforebegin', checkTag(check));
  }
  async function pullNew() {
    if (!$('#thread') || snap) return;
    try {
      const list = await api('/api/events?' + threadQuery(30));
      for (const e of list.slice().reverse()) { addNew(e); if (e.check) markChecked(e.id, e.check); }
    } catch { /* next round */ }
  }
  setInterval(pullNew, LOCAL ? 7000 : 10000);
  setInterval(() => { if ($('#board')) { loadLab(); loadJob(); } }, 30000);

  // ---- the stage's feed: real log entries only. New ones play as they arrive; in quiet moments it replays the latest ones, labelled as a replay ----
  let feedTop = 0, feedQueue = [], recent = [], replayAt = 0, lastPlay = 0, primed = false;
  function showNow(e, live) {
    const el = $('#now');
    if (!el) return;
    const to = e.type === 'task' ? e.data?.to : e.type === 'verification' ? e.data?.targetAgent : null;
    el.href = '#/agent/' + e.agent;
    el.innerHTML = `<span class="tag${live ? ' live' : ''}">${live ? 'Live' : snap ? 'Saved copy' : 'Replay'}</span>${avatar(e.agent, true)}<b>${esc((agentName[e.agent] || e.agent).replace(' Agent', ''))}${to ? ' → ' + esc((agentName[to] || to).replace(' Agent', '')) : ''}</b><span class="now-t">${esc(e.title)}</span>${time(e.t)}`;
  }
  function feedLive(e) {
    if (!primed || e.n <= feedTop) return;
    feedTop = e.n;
    recent.push(e); if (recent.length > 24) recent.shift();
    feedQueue.push(e);
    if (feedQueue.length > 14) feedQueue = feedQueue.filter((x) => x.type !== 'log' && x.type !== 'commit').slice(-14);
  }
  async function primeFeed() {
    try {
      const list = await api('/api/events?limit=24');
      if (!primed) { recent = list.slice().reverse(); feedTop = list[0]?.n || 0; replayAt = Math.max(0, recent.length - 6); primed = true; }
    } catch { /* the stage stays quiet until the log can be read */ }
  }
  async function pullFeed() {
    if (!$('#stage') || snap || !primed) return;
    try { for (const e of (await api('/api/events?limit=30')).reverse()) feedLive(e); } catch { /* next round */ }
  }
  setInterval(pullFeed, LOCAL ? 15000 : 10000);
  setInterval(() => {
    if (!$('#stage') || document.hidden || !primed) return;
    const now = Date.now();
    if (feedQueue.length) { const e = feedQueue.shift(); lastPlay = now; GNScene.play(e); showNow(e, !snap); return; }
    if (now - lastPlay < 3200 || !recent.length) return;
    const e = recent[replayAt % recent.length]; replayAt++;
    lastPlay = now; GNScene.play(e); showNow(e, false);
  }, 850);

  function selectAgent(id) {
    sel = id;
    paintHome();
    loadThread();
  }
  function mountHome() {
    view.innerHTML = `
      <section class="hero">
        <a class="eyebrow" id="eyebrow" href="#/live">Agents on shift ↗</a>
        <h1>Grok Nakamoto</h1>
        <p class="tagline">Six agents. One job: Bitcoin.</p>
        <div class="stage" id="stage"></div>
        <a class="now" id="now" href="#/live"></a>
        <p class="lede">Autonomous agents that test Bitcoin's security, privacy and quantum resistance around the clock. Every light above is a real entry in their log. Paste a public address and one of them guards yours.</p>
        <form class="composer" id="composer" autocomplete="off">
          <input id="addr" type="text" spellcheck="false" autocapitalize="off" autocorrect="off" placeholder="Public Bitcoin address" aria-label="Public Bitcoin address">
          <button class="pill pill-white" id="send">Deploy guardian</button>
        </form>
        <div class="composer-note" id="composer-note">Public addresses only. Never paste a seed phrase or a private key.</div>
        <div class="mine" id="mine"></div>
      </section>
      <section class="window" id="board">
        <aside class="w-list" id="w-list"></aside>
        <div class="w-main">
          <div class="w-head" id="w-head"></div>
          <div class="w-filter"><div class="chips" id="chips">${FILTERS.map(([id, label]) => `<button class="chip${filter === id ? ' on' : ''}" data-f="${id}">${label}</button>`).join('')}</div></div>
          <div class="thread" id="thread"></div>
        </div>
      </section>
      <section class="section jobs">
        <div><h2>Give each agent a job</h2><div class="chips" id="job-chips"></div><p class="job-desc" id="job-desc"></p></div>
        <div class="job-panel" id="job-panel"></div>
      </section>
      <section class="section">
        <div class="lab-head"><h2>The lab</h2><a class="pill pill-grey" href="#/about">How it works</a></div>
        <div class="cards" id="cards"></div>
      </section>`;
    const mine = myGuardians();
    $('#mine').innerHTML = mine.map((g) => `<a class="chip" href="#/guardian/${esc(g.id)}">${esc(g.address.slice(0, 8))}…${esc(g.address.slice(-5))}</a>`).join('');
    const form = $('#composer'), input = $('#addr'), note = $('#composer-note');
    const baseNote = note.textContent;
    input.addEventListener('input', () => { note.className = 'composer-note'; note.textContent = baseNote; });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const address = input.value.trim();
      if (!address || form.classList.contains('busy')) return;
      form.classList.add('busy');
      $('#send').innerHTML = icon('refresh-cw') + 'Deploying';
      note.className = 'composer-note';
      note.textContent = 'Deploying your guardian and running its first scan…';
      const keep = (g) => saveGuardians([{ id: g.id, name: g.name, address: g.address }, ...myGuardians().filter((x) => x.id !== g.id)]);
      try {
        const { guardian } = await api('/api/guardians', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) });
        keep(guardian);
        location.hash = `#/guardian/${guardian.id}`;
      } catch (e) {
        if (e.body?.guardian) { keep(e.body.guardian); location.hash = `#/guardian/${e.body.guardian.id}`; return; }
        form.classList.remove('busy');
        $('#send').textContent = 'Deploy guardian';
        note.className = 'composer-note err';
        note.textContent = e.message;
      }
    });
    $('#w-list').addEventListener('click', (ev) => { const b = ev.target.closest('.w-row'); if (b) selectAgent(b.dataset.a); });
    $('#chips').addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      filter = b.dataset.f;
      $('#chips').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      loadThread();
    });
    $('#thread').addEventListener('click', (ev) => { if (ev.target.closest('#more')) loadThread(true); });
    $('#job-chips').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) { jobSel = b.dataset.j; loadJob(); } });
    $('#cards').addEventListener('click', (ev) => { const b = ev.target.closest('#seg button'); if (b) { benchSel = b.dataset.s; paintLab(); } });
    if (state) {
      GNScene.attach($('#stage'), state.agents, (id) => { location.hash = '#/agent/' + id; });
      GNScene.status(state.agents, !!snap);
      primeFeed();
    }
    paintHome();
    loadThread();
    loadLab();
    loadJob();
  }
  function home(arg) {
    const fresh = !$('#board');
    if (fresh) mountHome();
    if (current.name === 'agent' && state?.agents.some((a) => a.id === arg) && sel !== arg) selectAgent(arg);
    if (current.name === 'live' || current.name === 'agent') $('#board').scrollIntoView({ block: 'start' });
    else if (current.name === 'guard') { $('#composer').scrollIntoView({ block: 'center' }); $('#addr').focus({ preventScroll: true }); }
    else scrollTo(0, 0);
  }

  // ---- sub-pages ----
  const wrap = (html) => `<div class="wrap">${html}</div>`;
  const head = (title, sub = '', extra = '') => `<div class="head"><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}${extra}</div>`;

  async function experiments() {
    view.innerHTML = wrap(head('Experiments', 'Each test asks a real Bitcoin Core node on a private test chain what it will do, then compares the answer with what the rules say should happen.') + '<div id="body"></div>');
    const list = (await api('/api/latest?type=experiment&key=experiment')).sort((a, b) => b.n - a.n);
    if (current.name !== 'experiments') return;
    const t = state?.totals || {};
    $('#body').innerHTML = !list.length ? '<div class="empty">No experiment has run yet.</div>' :
      `<div class="facts"><span class="chip"><b>${num(t.experimentsPass || 0)}</b> runs as expected</span><span class="chip"><b>${num(t.experimentsFail || 0)}</b> not as expected</span><span class="chip"><b>${list.length}</b> different tests</span></div>
      <div class="scroll-x"><table class="table"><thead><tr><th>Latest result of each test</th><th class="hide-phone">Expected</th><th class="hide-phone">Observed</th><th class="num">Result</th></tr></thead><tbody>${list.map((e) => `
        <tr><td>${esc(e.title)}<small>${esc(e.body)}</small><small>${time(e.t)}</small></td>
        <td class="hide-phone">${esc(e.data.expected)}</td><td class="hide-phone">${esc(e.data.observed)}</td>
        <td class="num"><span class="tag ${e.data.pass ? 'ok' : 'warn'}">${e.data.pass ? 'As expected' : 'Not as expected'}</span></td></tr>`).join('')}</tbody></table></div>`;
  }

  async function benchmarks() {
    view.innerHTML = wrap(head('Benchmarks', "Post-quantum signatures against today's Schnorr, timed on this machine. Bigger signatures mean fewer payments fit in a block.") + '<div id="body"></div>');
    const list = (await api('/api/latest?type=benchmark&key=scheme')).sort((a, b) => a.data.sigBytes - b.data.sigBytes);
    if (current.name !== 'benchmarks') return;
    const max = Math.max(1, ...list.map((e) => e.data.sigBytes));
    $('#body').innerHTML = !list.length ? '<div class="empty">No benchmark has run yet.</div>' :
      `<div class="scroll-x"><table class="table"><thead><tr><th>Scheme</th><th class="num">Signature</th><th class="num hide-phone">Public key</th><th class="num">Sign</th><th class="num">Verify</th><th class="num hide-phone">Spends per block</th></tr></thead><tbody>${list.map((e) => { const d = e.data; return `
        <tr><td>${esc(d.name)} ${e.check ? checkTag(e.check) : ''}<small>${esc(d.family)}${d.quantumSafe ? '' : ' · not quantum-safe'}</small><div class="bar-s"><i style="width:${Math.max(1, (d.sigBytes / max) * 100)}%"></i></div></td>
        <td class="num">${num(d.sigBytes)} B</td><td class="num hide-phone">${num(d.pubBytes)} B</td><td class="num">${d.signMs} ms</td><td class="num">${d.verifyMs} ms</td><td class="num hide-phone">${num(d.spendsPerBlock)}</td></tr>`; }).join('')}</tbody></table></div>
      <p class="note">Times are the median of a few runs in plain JavaScript on one machine, so compare the schemes with each other rather than with tuned native code. "Spends per block" is arithmetic: a one-input, two-output payment from a Pay-to-Merkle-Root output, divided into a block's 4,000,000 weight units.</p>`;
  }

  async function transactions() {
    view.innerHTML = wrap(head('Test transactions', 'Mined on the private test chain. None of these touch the real Bitcoin network or real coins.') + '<div id="body"></div>');
    const list = await api('/api/events?types=tx&limit=150');
    if (current.name !== 'transactions') return;
    $('#body').innerHTML = !list.length ? '<div class="empty">No test transaction has been mined yet.</div>' :
      `<div class="scroll-x"><table class="table"><thead><tr><th>Transaction</th><th class="num">Weight</th><th class="num hide-phone">Test block</th></tr></thead><tbody>${list.map((e) => `
        <tr><td>${esc(e.title)} ${e.check ? checkTag(e.check) : ''}<small class="mono">${esc(e.data.txid.slice(0, 24))}…</small><small>${time(e.t)}</small></td>
        <td class="num">${num(e.data.weight)}</td><td class="num hide-phone">${num(e.data.height)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  async function commits() {
    view.innerHTML = wrap(head('Commits', "Result files the agents saved to their shared git repository on the server. Nothing is pushed anywhere.") + '<div id="body"></div>');
    const list = await api('/api/events?types=commit&limit=150');
    if (current.name !== 'commits') return;
    $('#body').innerHTML = !list.length ? '<div class="empty">No commit yet.</div>' :
      `<div class="scroll-x"><table class="table"><thead><tr><th>Commit</th><th class="num">By</th></tr></thead><tbody>${list.map((e) => `
        <tr><td><span class="mono">${esc(e.data.sha)}</span> ${esc(e.title)}<small>${esc(e.body)}</small><small>${time(e.t)}</small></td>
        <td class="num"><a href="#/agent/${esc(e.agent)}">${esc(agentName[e.agent] || e.agent)}</a></td></tr>`).join('')}</tbody></table></div>`;
  }

  function paintGuardian(g) {
    const r = g.report;
    const stateIcon = { bad: 'circle-x', warn: 'info', good: 'circle-check' };
    const levelTag = { act: '<span class="tag bad">Needs action</span>', watch: '<span class="tag warn">Worth fixing</span>', good: '<span class="tag ok">In good shape</span>' };
    let h = `<div class="g-top"><span class="av sm av-security">${icon('shield-check')}</span><b>${esc(g.name)}</b><span>${esc(r?.typeLabel || '')}</span>${r ? levelTag[r.level] : ''}</div><div class="g-addr">${esc(g.address)}</div>`;
    if (!r) {
      h += `<div class="g-headline">The first scan has not finished yet.</div><div class="actions"><button class="pill pill-white" id="g-scan">Scan now</button></div>`;
    } else {
      h += `<div class="g-headline">${esc(r.headline)}</div>
        <div class="facts"><span class="chip">Balance <b>${btc(r.balanceSats)} BTC</b></span><span class="chip">Paid <b>${num(r.receives)}</b> time${r.receives === 1 ? '' : 's'}</span><span class="chip">Spent <b>${num(r.spends)}</b> time${r.spends === 1 ? '' : 's'}</span><span class="chip">Scanned ${time(r.scannedAt)}</span></div>
        <div class="sec">What I found</div>${r.checks.map((c) => `<div class="g-card ${c.state}"><h3>${icon(stateIcon[c.state])}<span>${esc(c.title)}</span></h3><p>${esc(c.detail)}</p></div>`).join('')}
        <div class="sec">What to do</div><ol class="steps">${r.steps.map((s) => `<li><span>${esc(s)}</span></li>`).join('')}</ol>
        <div class="sec">Activity</div><div class="feed">${g.feed.map((f) => `<div><span>${esc(f.text)}</span>${time(f.t)}</div>`).join('') || '<div><span>No activity yet.</span></div>'}</div>
        <div class="actions"><button class="pill pill-white" id="g-scan">Scan again</button><button class="pill pill-grey" id="g-remove">Remove guardian</button></div>
        <p class="note">This guardian reads public chain data from mempool.space every 15 minutes. The address is kept on the server until you remove the guardian. It never asks for a key and cannot move coins. It gives security information, not financial advice.</p>`;
    }
    $('#gbody').innerHTML = h;
    $('#g-scan')?.addEventListener('click', async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try { paintGuardian((await api(`/api/guardians/${g.id}/scan`, { method: 'POST' })).guardian); }
      catch (e) { b.disabled = false; $('.actions').insertAdjacentHTML('afterend', `<p class="note">${esc(e.message)}</p>`); }
    });
    $('#g-remove')?.addEventListener('click', async () => {
      if (!confirm('Remove this guardian? Its reports and activity are deleted from the server.')) return;
      await api(`/api/guardians/${g.id}`, { method: 'DELETE' }).catch(() => {});
      saveGuardians(myGuardians().filter((x) => x.id !== g.id));
      location.hash = '#/';
    });
  }
  async function guardian(id) {
    view.innerHTML = wrap('<div id="gbody"><div class="empty">Loading the guardian…</div></div>');
    const load = async () => {
      try { const { guardian: g } = await api('/api/guardians/' + id); if (current.name === 'guardian' && current.arg === id) paintGuardian(g); }
      catch (e) { if ($('#gbody') && !$('#gbody .g-headline')) $('#gbody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
    };
    await load();
    guardianTimer = setInterval(load, 60000);
  }

  function about() {
    const f = state?.facts || {};
    const bip = (b) => (b ? `${esc(b.status)}${b.version ? ', version ' + esc(b.version) : ''}, last changed ${esc(b.changed.slice(0, 10))}` : 'not read yet');
    view.innerHTML = wrap(`${head('How it works', 'An autonomous network of agents working on Bitcoin\'s security, privacy and quantum resistance, and a personal guardian for every holder.')}
      <div class="prose">
      <h2>Six research agents</h2>
      <ul>
        <li><b>Quantum Agent</b> times post-quantum signatures and builds quantum-safe outputs the way BIP-360 describes them.</li>
        <li><b>Core Agent</b> runs a private Bitcoin Core test chain and records what the node relays, refuses and mines.</li>
        <li><b>Privacy Agent</b> measures how much each new real block gives away about who paid whom.</li>
        <li><b>Security Agent</b> counts coins sitting behind visible public keys and watches Bitcoin Core releases and advisories.</li>
        <li><b>Research Agent</b> watches Bitcoin Core, the BIPs, the post-quantum repositories and new papers.</li>
        <li><b>Verification Agent</b> re-checks the others with different code or a second source before a result counts.</li>
      </ul>
      <p>The head on the home page is Grok Nakamoto, the face of the network. The six tiles circling it are the agents. A light leaves a tile each time that agent writes a real result to the log, lights between tiles are hand-offs and checks, and the line round each tile fills up until that agent's next round.</p>
      <p>They hand work to each other. The Quantum Agent builds an output, the Core Agent funds and spends it on the test chain, and the Verification Agent pulls the signature back out of the mined transaction and checks it. You can follow each hand-off in the <a href="#/live">agents window</a>.</p>
      <h2>Your personal guardian</h2>
      <p>Paste a public address and you get an agent of your own. It reports whether your public key is visible, whether the address has been reused, how much sits behind an exposed key, tiny "dust" payments that try to trace you, and what to do about each. It works from the address alone: no keys, no seed phrase, no wallet connection. The address is looked up on mempool.space, a public block explorer, and kept on the server until you remove the guardian.</p>
      <h2>What "real" means here</h2>
      <p>Every agent writes what it did to one log, and each entry carries the fingerprint of the entry before it, so the log cannot be quietly rewritten. This page shows that log and nothing else. Open "Details" under any line to see its numbers and its place in the chain.</p>
      <h2>Where the proposals stand</h2>
      <ul>
        <li><b>BIP-360</b>, ${esc(f.bip360?.title || 'Pay-to-Merkle-Root')}: ${bip(f.bip360)}.</li>
        <li><b>BIP-361</b>, ${esc(f.bip361?.title || 'Post Quantum Migration and Legacy Signature Sunset')}: ${bip(f.bip361)}.</li>
      </ul>
      <p>Neither is live on Bitcoin. All experiments here run on a private test chain that cannot connect to the real network, and anything the agents propose is reviewed by a person before it goes further.</p>
      <h2>Powered by Grok</h2>
      <p>The agents are built to send their results to Grok for a written reading and a next objective, under a hard daily spending cap. ${state?.grok.enabled ? `The cap is $${state.grok.capUsd.toFixed(2)} a day on ${esc(state.grok.model)}.` : 'The cap is set to $0.00 today, so that step is switched off and the agents run their tests and measurements without it.'}</p>
      <h2>Funding</h2>
      <p>Creator fees are meant to pay for Grok inference, compute for cryptographic experiments, hosting and Bitcoin node infrastructure, and continuous open-source development. More resources mean more agents.</p>
      </div>`);
  }

  // ---- router ----
  const PAGES = { experiments, benchmarks, transactions, commits, guardian, about };
  function go(force) {
    const [, name = '', arg = ''] = location.hash.split('/');
    clearInterval(guardianTimer);
    current = { name: name || 'home', arg };
    $('#sheet').classList.remove('open');
    document.querySelectorAll('#links a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === '#/' + current.name || (a.getAttribute('href') === '#/live' && current.name === 'agent')));
    if (HOME_ROUTES.has(current.name) || !PAGES[current.name]) {
      if (force) view.innerHTML = '';
      return home(arg);
    }
    scrollTo(0, 0);
    Promise.resolve(PAGES[current.name](arg)).catch((e) => { view.innerHTML = wrap(`<div class="empty">${esc(e.message)}</div>`); });
  }

  // ---- live stream (on the same machine only; hosted copies poll instead) ----
  function connect() {
    const es = new EventSource('/api/stream');
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      addNew(e);
      feedLive(e);
      if (e.type === 'verification') markChecked(e.data.target, { pass: e.data.pass });
    };
    es.onerror = () => { es.close(); setTimeout(connect, 5000); };
  }

  // ---- start ----
  $('#menu').addEventListener('click', () => $('#sheet').classList.toggle('open'));
  addEventListener('hashchange', () => go());
  refreshState().then(() => go());
  setInterval(refreshState, LOCAL ? 5000 : 10000);
  if (LOCAL) connect();
})();
