// Refreshes the Horizons guild data from the Battle.net WoW Forever API into KV.
//
// A full refresh is ~700 API calls, far more than one free-plan Worker invocation
// may make, so the work is a queue of one-fetch tasks kept in KV. Each cron run
// takes a few tasks off the front, appends the rows they produce to an
// accumulating JSON-lines string, and the run that empties the queue publishes
// the result under the site:* keys the page reads.
//
// Rows are only ever appended as text. Nothing here re-parses the growing
// dataset, which keeps a run inside the free plan's CPU allowance.

const API = 'https://us.api.blizzard.com';
const GUILD = 'horizons';
const PROFILE_NS = 'profile-forever-us';
const STATIC_NS = 'static-forever-us';
const CLASSES = { 1: 'Warrior', 2: 'Paladin', 3: 'Hunter', 4: 'Rogue', 5: 'Priest', 7: 'Shaman', 8: 'Mage', 9: 'Warlock', 11: 'Druid' };

export const DEFAULTS = {
  tasksPerRun: 25, // one fetch each; the free plan allows 50 subrequests per invocation, and KV calls count too
  passIntervalMs: 4 * 60 * 60 * 1000, // start a new refresh this long after the last one started
  maxAttempts: 3, // then a character counts as "no profile" and a catalog page is skipped
};

// Task shapes (arrays, to keep the stored queue small). The last element is the attempt count.
//   ['p', professionId, professionName, n]
//   ['t', professionId, professionName, tierId, n]
//   ['c', slug, displayName, level, className, rank, n]
const isCatalog = (task) => task[0] !== 'c';

async function accessToken(env, state, now) {
  if (state.tok && state.tokExp > now + 60_000) return state.tok;
  const res = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + btoa(`${env.BNET_CLIENT_ID}:${env.BNET_CLIENT_SECRET}`),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`token request failed: ${res.status}`);
  const body = await res.json();
  state.tok = body.access_token;
  state.tokExp = now + body.expires_in * 1000;
  return state.tok;
}

// Resolves to the parsed body, null for "no such profile" (404/403), or undefined for a retryable failure.
async function get(tok, path, ns) {
  try {
    const res = await fetch(`${API}${path}?namespace=${ns}&locale=en_US`, { headers: { Authorization: `Bearer ${tok}` } });
    if (res.ok) return await res.json();
    if (res.status === 404 || res.status === 403) return null;
  } catch {
    // network error: retry on a later run
  }
  return undefined;
}

const fetchTask = (tok, task) =>
  task[0] === 'p' ? get(tok, `/data/wow/profession/${task[1]}`, STATIC_NS)
  : task[0] === 't' ? get(tok, `/data/wow/profession/${task[1]}/skill-tier/${task[3]}`, STATIC_NS)
  : get(tok, `/profile/wow/character/${task[1]}/professions`, PROFILE_NS);

// The crest is two greyscale images (emblem and border) plus the colours the guild tints them with.
// Returns undefined if any part is unavailable; the page then shows no crest.
async function guildCrest(tok) {
  const crest = (await get(tok, `/data/wow/guild/${GUILD}`, PROFILE_NS))?.crest;
  if (!crest) return undefined;
  const rgb = (c) => [c.rgba.r, c.rgba.g, c.rgba.b];
  const part = async (kind) => {
    const media = await get(tok, `/data/wow/media/guild-crest/${kind}/${crest[kind].id}`, STATIC_NS);
    const image = media?.assets?.find((a) => a.key === 'image')?.value;
    return image && { image, color: rgb(crest[kind].color) };
  };
  const [emblem, border] = await Promise.all([part('emblem'), part('border')]);
  return emblem && border ? { emblem, border, background: rgb(crest.background.color) } : undefined;
}

async function startPass(env, prev, now) {
  const state = { startedAt: now, tok: prev?.tok, tokExp: prev?.tokExp, queue: [], seen: [], members: 0, missing: 0 };
  const tok = await accessToken(env, state, now);
  const [roster, index, crest] = await Promise.all([
    get(tok, `/data/wow/guild/${GUILD}/roster`, PROFILE_NS),
    get(tok, '/data/wow/profession/index', STATIC_NS),
    guildCrest(tok),
  ]);
  if (!roster) throw new Error('guild roster not available');
  state.guild = roster.guild.name;
  state.crest = crest;
  // The catalog goes first so that, by the time characters are read, any recipe
  // they know that the catalog lacks can be recognised and given a row.
  for (const p of index?.professions ?? []) state.queue.push(['p', p.id, p.name, 0]);
  const chars = roster.members.map((m) => {
    const c = m.character;
    return ['c', c.slug, c.surname ? `${c.name} ${c.surname}` : c.name, c.level, CLASSES[c.playable_class?.id] ?? 'Unknown', m.rank, 0];
  });
  chars.sort((a, b) => a[2].localeCompare(b[2]));
  state.queue.push(...chars);
  await Promise.all([env.DATA.put('acc:members', ''), env.DATA.put('acc:recipes', '')]);
  return state;
}

function memberRow(task, prof, seen, recipeRows) {
  const professions = [];
  for (const p of [...(prof?.primaries ?? []), ...(prof?.secondaries ?? [])]) {
    // Forever nests skill under tiers; tolerate a flat shape too.
    const tiers = p.tiers ?? [p];
    const skill = Math.max(0, ...tiers.map((t) => t.skill_points ?? 0));
    const max = Math.max(0, ...tiers.map((t) => t.max_skill_points ?? 0));
    const recipes = [];
    for (const t of tiers) for (const r of t.known_recipes ?? []) {
      recipes.push(r.id);
      if (!seen.has(r.id)) { seen.add(r.id); recipeRows.push({ id: r.id, name: r.name, prof: p.profession.name, cat: 'Other' }); }
    }
    professions.push({ name: p.profession.name, skill, max, recipes });
  }
  return { name: task[2], level: task[3], cls: task[4], rank: task[5], professions };
}

async function append(kv, key, rows) {
  if (!rows.length) return;
  const text = rows.map((r) => JSON.stringify(r)).join(',\n');
  const acc = (await kv.get(key)) ?? '';
  await kv.put(key, acc ? `${acc},\n${text}` : text);
}

// One cron run. Returns a short status string for the log.
export async function step(env, now = Date.now(), opts = DEFAULTS) {
  const kv = env.DATA;
  let state = await kv.get('state', 'json');
  let budget = opts.tasksPerRun;

  if (!state?.queue) {
    if (state && now - state.startedAt < opts.passIntervalMs) return 'idle';
    state = await startPass(env, state, now);
    budget -= 5; // roster, profession index, guild, and the crest's two media lookups
  }

  // A run stays within one phase so that every catalog page is in before any character is read.
  const catalog = isCatalog(state.queue[0] ?? ['c']);
  let n = 0;
  while (n < budget && n < state.queue.length && isCatalog(state.queue[n]) === catalog) n++;
  const batch = state.queue.splice(0, n);

  const tok = await accessToken(env, state, now);
  const results = await Promise.all(batch.map((task) => fetchTask(tok, task)));

  const seen = new Set(state.seen);
  const memberRows = [], recipeRows = [], retry = [], found = [];
  batch.forEach((task, i) => {
    const data = results[i];
    const attempts = task[task.length - 1] + 1;
    if (data === undefined && attempts < opts.maxAttempts) {
      retry.push([...task.slice(0, -1), attempts]);
    } else if (task[0] === 'p') {
      for (const t of data?.skill_tiers ?? []) found.push(['t', task[1], task[2], t.id, 0]);
    } else if (task[0] === 't') {
      for (const c of data?.categories ?? []) for (const r of c.recipes ?? [])
        if (!seen.has(r.id)) { seen.add(r.id); recipeRows.push({ id: r.id, name: r.name, prof: task[2], cat: c.name }); }
    } else {
      if (!data) state.missing++;
      state.members++;
      memberRows.push(memberRow(task, data, seen, recipeRows));
    }
  });
  state.queue.unshift(...found, ...retry);
  state.seen = [...seen];

  await append(kv, 'acc:members', memberRows);
  await append(kv, 'acc:recipes', recipeRows);

  if (state.queue.length) {
    await kv.put('state', JSON.stringify(state));
    return `${catalog ? 'catalog' : 'characters'}: ${batch.length} done, ${retry.length} to retry, ${state.queue.length} left`;
  }

  const [members, recipes] = await Promise.all([kv.get('acc:members'), kv.get('acc:recipes')]);
  await Promise.all([
    kv.put('site:members', `[\n${members ?? ''}\n]\n`),
    kv.put('site:recipes', `[\n${recipes ?? ''}\n]\n`),
    kv.put('site:meta', JSON.stringify({ guild: state.guild, fetchedAt: new Date(now).toISOString(), members: state.members, noProfile: state.missing, crest: state.crest })),
  ]);
  await kv.put('state', JSON.stringify({ startedAt: state.startedAt, doneAt: now, tok: state.tok, tokExp: state.tokExp }));
  return `published: ${state.members} members, ${state.missing} without a profile, ${state.seen.length} recipes`;
}
