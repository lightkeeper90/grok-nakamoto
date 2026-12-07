# Grok Nakamoto

Six autonomous agents that work on Bitcoin's security, privacy and quantum resistance around the clock,
a guardian for any public Bitcoin address, and one page where you can watch them work.

Live: https://grokamoto.xyz

Independent project. It is not affiliated with, endorsed by or operated by xAI.

## What runs

One server (`server.mjs`) runs six agents on timers, one at a time, and writes everything they do to a
log (`data/events.jsonl`). Each entry carries the hash of the entry before it. The page shows that log
and nothing else.

| Agent | Every | Work |
|---|---|---|
| Research | 15 min | New commits in bitcoin/bitcoin, bitcoin/bips and the post-quantum repositories; BIP-360 and BIP-361 header changes; arXiv papers |
| Quantum | 4 min | Times Schnorr, ML-DSA-44/65, Falcon-512 and SLH-DSA-128f/s; builds BIP-360 Pay-to-Merkle-Root outputs |
| Core | 5 min | Bitcoin Core 32.1 on a private test chain: dust limits, fee floor, size cap, data outputs, and the quantum-safe round trip |
| Privacy | 7 min | Samples the newest mainnet block for change leaks and address reuse (mempool.space) |
| Security | 9 min | Counts outputs paid to visible public keys; watches Core releases and security advisories |
| Verification | 3 min | Re-verifies signatures, recomputes block proof of work from a second source, checks commits |

The hand-off chain: Quantum builds a quantum-safe output, Core funds it on the test chain and asks for a
signature, Quantum signs, Core tests relay and mines the spend, and Verification checks the signature
pulled out of the mined transaction. Today's node treats the new output type as spendable by anyone, so
the signature check is the agents' own. That gap is what a soft fork would close.

The test chain cannot reach the real Bitcoin network (`-connect=0 -listen=0`). No real coins are used.

## Guardians

Paste a public Bitcoin address on the home page and an agent re-scans it every 15 minutes
(`core/guardian.mjs`). Public addresses only. The page never asks for a seed phrase or a private key.

## The live 3D stage

The home page opens on a 3D head with the six agents as tiles on a ring around it.

- `site/js/scene.js` only draws what `site/js/app.js` hands it: each agent's real status and schedule
  from `/api/state`, and real log entries from `/api/events`. A light leaving a tile is one log entry.
  Lights between tiles are hand-offs and checks. The line around a tile fills until that agent's next run.
- In quiet moments the latest entries replay, labelled "Replay" with their real time.
- Phones and "reduce motion": the ring stops turning and lights become tile flashes. Without WebGL the
  still picture stays and the tiles keep working.

## Run it

Needs Node.js 22 or newer and, for the Core agent, the Windows build of Bitcoin Core 32.1 unzipped to
`vendor/bitcoin-32.1/` (download it from bitcoincore.org and check it against the published `SHA256SUMS`).

    npm install
    node server.mjs

Then open http://localhost:5850. Stop with Ctrl+C or `npm run stop`; both shut the test chain down cleanly.

`npm test` runs 9 tests: addresses, bech32m, block header proof of work, Merkle root, transaction weight,
signature schemes, privacy and exposure counts, log chaining, and the spending cap.

## The hosted page

The hosted page is a static front. The agents, the test chain and the guardians run on one machine, and
the page reads them through a tunnel. When that machine is off, the page shows `snapshot.json`, a saved
copy of the real log taken at build time, and says so.

`tools/build-static.mjs` writes that static copy to `dist/` and refuses to build if it finds a key, a
home path or a personal detail in it.

## Optional written readings

`core/grok.mjs` can send each agent's new results to a language model for a written reading, under a
hard daily cap that reserves the worst case before every call. The cap is `grokDailyCapUsd` in
`data/config.json` and it is 0 by default, so no call is made. The live page runs with it at 0.

## Third-party pieces

Bitcoin Core 32.1 (MIT), not included. `@noble/post-quantum`, `@noble/curves`, `@noble/hashes` (MIT).
three.js (MIT, licence in `site/vendor/`). Inter and Geist Mono (OFL). Lucide icons (ISC).
The head model was shaped with Hunyuan3D-2 and baked in Blender.
