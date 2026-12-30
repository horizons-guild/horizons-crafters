// Runs the refresh logic end to end against the real API with an in-memory KV,
// reporting what each cron run would cost, then writes the published files to out/.
// Usage: npm run test:local
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { step } from '../refresher/src/refresh.js';

const HERE = dirname(fileURLToPath(import.meta.url));
// Credentials: BNET_CLIENT_ID / BNET_CLIENT_SECRET from the environment, else from a bnet.txt
// (KEY=value lines) kept one level above the repo.
const env = { BNET_CLIENT_ID: process.env.BNET_CLIENT_ID, BNET_CLIENT_SECRET: process.env.BNET_CLIENT_SECRET };
if (!env.BNET_CLIENT_ID || !env.BNET_CLIENT_SECRET) {
  for (const l of readFileSync(join(HERE, '../../bnet.txt'), 'utf8').split(/\r?\n/)) {
    const i = l.indexOf('=');
    if (i > 0) env[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
}

const store = new Map();
let reads = 0, writes = 0, fetches = 0;
env.DATA = {
  async get(key, type) { reads++; const v = store.get(key) ?? null; return v !== null && type === 'json' ? JSON.parse(v) : v; },
  async put(key, value) { writes++; store.set(key, value); },
};
const realFetch = globalThis.fetch;
// Parse time is the bulk of what a Worker would be billed as CPU, so time it apart from the network.
let parseMs = 0, bytes = 0;
globalThis.fetch = async (...a) => {
  fetches++;
  const res = await realFetch(...a);
  const text = await res.text();
  return { ok: res.ok, status: res.status, json: async () => { const t = performance.now(); const v = JSON.parse(text); parseMs += performance.now() - t; bytes += text.length; return v; } };
};

let runs = 0, maxCpu = 0, maxFetches = 0, totalWrites = 0, maxKb = 0;
for (;;) {
  reads = writes = fetches = 0; parseMs = bytes = 0;
  await new Promise((r) => setTimeout(r, 400)); // stay under the API's per-second rate limit
  const status = await step(env);
  const ms = parseMs;
  if (status === 'idle') break;
  runs++; maxKb = Math.max(maxKb, bytes / 1024); maxCpu = Math.max(maxCpu, ms); maxFetches = Math.max(maxFetches, fetches); totalWrites += writes;
  console.log(`run ${String(runs).padStart(2)}: fetches ${fetches}, kv r/w ${reads}/${writes}, parsed ${(bytes / 1024).toFixed(0)}KB in ${ms.toFixed(1)}ms - ${status}`);
}
console.log(`\n${runs} runs, max fetches per run ${maxFetches}, max parse ${maxCpu.toFixed(1)}ms of ${maxKb.toFixed(0)}KB, kv writes per pass ${totalWrites}, state ${store.get('state').length} bytes`);

mkdirSync(join(HERE, 'out'), { recursive: true });
for (const f of ['members', 'recipes', 'meta']) writeFileSync(join(HERE, 'out', `${f}.json`), store.get(`site:${f}`));
