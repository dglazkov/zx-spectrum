// The featured shelf: loved games from the ZXDB, Saboteur first, each checked through the ZXInfo API to be listed as
// Available (an entry that is not is left off, and said). Writes src/library/featured.json, which the page shows
// without asking the API, and records the API's own answers for the unit tests in tests/fixtures/zxinfo/.
//
//   node tools/featured.mjs            check every entry and write both
//   node tools/featured.mjs --check    check only: exit 1 if one is no longer Available

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const API = 'https://api.zxinfo.dk/v5';
const AGENT = 'zx-spectrum-emulator (https://zx-spectrum.lab.glazkov.ai)';

/** ZXDB ids, in the shelf's order. */
const SHELF = [
  ['0004293', 'Saboteur!'],
  ['0004295', 'Saboteur II'],
  ['0003012', 'Manic Miner'],
  ['0002589', 'Jet Set Willy'],
  ['0002259', 'Head over Heels'],
  ['0001601', 'Elite'],
  ['0006604', 'The Lords of Midnight'],
  ['0004549', 'Skool Daze'],
  ['0003067', 'Match Day'],
  ['0001551', 'Dynamite Dan'],
  ['0004873', 'Starquake'],
  ['0001712', 'Fairlight'],
  ['0000472', 'Batty'],
  ['0000617', 'Bomb Jack'],
  ['0001686', 'Exolon'],
  ['0001196', 'Cybernoid'],
  ['0004135', 'Rick Dangerous'],
  ['0000438', 'Batman'],
  ['0004087', 'Target: Renegade'],
  ['0000722', 'Bubble Bobble'],
  ['0009333', 'Treasure Island Dizzy'],
  ['0006440', 'The Hobbit'],
  ['0001303', 'Deathchase'],
  ['0000210', 'Ant Attack'],
  ['0002351', 'Horace Goes Skiing'],
  ['0001217', "Daley Thompson's Decathlon"],
  ['0000255', 'Arkanoid'],
];

/** Recorded for the tests: the shelf's first, a 48K/128K game with a 128K tape, a 128K game, a snapshot only, a disk only, one whose distribution is denied. */
const FIXTURES = ['0004293', '0001196', '0002514', '0032310', '0014957', '0009366'];

async function get(path) {
  const res = await fetch(`${API}${path}`, { headers: { 'User-Agent': AGENT, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

// Keep only the fields and entries the page selects in src/library/zxinfo.ts, so the shelf stays small on the wire.
const plain = (path) => !/[()]|_(Spanish|French|German|Italian|historical)\b/i.test(path.split('/').pop() ?? '');
const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));

function pickScreen(screens) {
  return (
    screens.find((x) => x.type === 'Loading screen' && x.url && !/\.scr$/i.test(x.url)) ??
    screens.find((x) => x.type === 'Running screen' && x.url && !/\.scr$/i.test(x.url)) ??
    screens.find((x) => x.url && /\.(png|gif|jpe?g)$/i.test(x.url)) ??
    null
  );
}

function pickAdditional(items) {
  const fronts = items.filter((d) => d.type === 'Inlay - Front' && d.path && /\.(jpe?g|png|gif)$/i.test(d.path));
  const texts = items.filter((d) => d.type === 'Instructions' && d.path && /TXT/.test(d.format ?? '') && (!d.language || /English/.test(d.language)));
  return [fronts.find((d) => plain(d.path)) ?? fronts[0], texts.find((d) => plain(d.path)) ?? texts[0]]
    .filter(Boolean)
    .map((d) => compact({ path: d.path, type: d.type, format: d.format, language: d.language }));
}

function trimReleases(releases) {
  const mapped = releases.map((r) => ({
    files: (r.files ?? []).map((f) => compact({ path: f.path, size: f.size, type: f.type, format: f.format, origin: f.origin, comments: f.comments })),
  }));
  // Keep earlier empty releases so release index 0 stays meaningful in choose.ts.
  while (mapped.length && !mapped[mapped.length - 1].files.length) mapped.pop();
  return mapped;
}

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const check = process.argv.includes('--check');
const shelf = [];
let missing = 0;
for (const [id, name] of SHELF) {
  const hit = await get(`/entries/${id}?mode=compact`);
  const s = hit._source;
  if (s.availability !== 'Available') {
    console.log(`left off: ${name} (${id}) is ${s.availability}`);
    missing++;
    continue;
  }
  const screen = pickScreen((s.screens ?? []).map((x) => ({ url: x.url, type: x.type })));
  shelf.push({
    _id: hit._id,
    _source: {
      title: s.title,
      originalYearOfRelease: s.originalYearOfRelease,
      machineType: s.machineType,
      availability: s.availability,
      genre: s.genre,
      publishers: (s.publishers ?? []).slice(0, 1).map((p) => ({ name: p.name })),
      screens: screen ? [screen] : [],
      releases: trimReleases(s.releases ?? []),
      // For the game's panel: the cassette's inlay, its instructions as text, how it is played.
      controls: (s.controls ?? []).map((c) => ({ control: c.control })),
      additionalDownloads: pickAdditional(s.additionalDownloads ?? []),
    },
  });
  console.log(`ok: ${s.title} (${s.originalYearOfRelease}, ${s.machineType})`);
}
if (check) process.exit(missing ? 1 : 0);

writeFileSync(here('../src/library/featured.json'), `${JSON.stringify({ checked: new Date().toISOString().slice(0, 10), entries: shelf }, null, 1)}\n`);
mkdirSync(here('../tests/fixtures/zxinfo'), { recursive: true });
for (const id of FIXTURES) writeFileSync(here(`../tests/fixtures/zxinfo/game-${id}.json`), `${JSON.stringify(await get(`/entries/${id}?mode=compact`), null, 1)}\n`);
const search = await get('/search/saboteur?mode=compact&size=6&offset=0&sort=rel_desc&contenttype=SOFTWARE&machinetype=ZXSPECTRUM&availability=Available');
writeFileSync(here('../tests/fixtures/zxinfo/search-saboteur.json'), `${JSON.stringify(search, null, 1)}\n`);
console.log(`${shelf.length} on the shelf; fixtures recorded`);
