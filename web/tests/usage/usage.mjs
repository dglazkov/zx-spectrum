// Each thing usage.json lists, done as a person does it, and heard on its way to the server.

import { readFileSync } from 'node:fs';
import { group } from '../../../crux/chrome/harness.ts';
import { heard } from '../../../crux/usage/heard.ts';
import { assert, open, openFile, until, wait } from '../harness.mjs';

const test = group('usage', { why: 'what the page sends as a person uses it, and as they leave' });
const list = JSON.parse(readFileSync(new URL('../../../usage.json', import.meta.url), 'utf8'));

/** The page on a game from a link, played: Manic Miner, whose card has it started by hand, so that play has begun once its
 * tape has stopped and it has run a few seconds. What it counts is heard from before it opens; `answers`, what the
 * server said of each post that Chrome tells of. */
async function played(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const usage = await heard(page, list);
  const answers = [];
  page.on('response', (r) => new URL(r.url()).pathname === '/nerd/event' && answers.push(r.status()));
  await open(page, { query: `?game=${GAME}`, storage: { loading: 'accelerated' } });
  assert(await until(page, () => window.zx.app.tally?.playing != null, null, { step: 100, max: 40_000 }), 'the game did not begin');
  return { usage, answers };
}
const GAME = 3012;

const named = (events) => events.map((e) => [e.name, e.kind].filter(Boolean).join(' '));

test('counts each thing usage.json lists, and nothing of who or which: a game from a link, its slots, a rewind, a file refused, the machine stopped, the build log', { reports: [/machine stopped/i] }, async ({ page, base }) => {
  const { usage, answers } = await played(page);
  await page.mouse.click(5, 300);
  await page.keyboard.press('F2');
  assert(await until(page, () => document.querySelectorAll('.slot.filled').length === 1, null, { step: 100, max: 5_000 }), 'the quick slot is not filled');
  await page.keyboard.press('F4');
  await wait(page, 1000);
  await page.evaluate(() => window.zx.app.goBack(0));
  await wait(page, 200);
  // The feedback card hears them too, so that the last few go with what the person sends.
  await page.keyboard.press('F7');
  const listed = await page.evaluate(() => document.querySelector('#nerd-feedback')?.shadowRoot.querySelector('dl')?.textContent ?? '');
  assert(['game.loaded', 'slot.saved', 'slot.restored', 'rewind.used'].every((name) => listed.includes(name)), `the card's events: ${listed}`);
  await page.keyboard.press('Escape');
  // A TZX whose one block is cut short: nothing on it plays.
  await openFile(page, 'broken.tzx', Buffer.from('ZXTape!\x1a\x01\x14\x10\x00\x00\xff\xff', 'latin1'));
  assert(await until(page, () => document.querySelector('.toast-error'), null, { step: 100, max: 5_000 }), 'the broken tape was not refused');
  // The module traps in a frame, as it would out of memory (page/machine.mjs).
  await page.evaluate(() => {
    const e = window.zx.emulator;
    e.x = { ...e.x, zx_run_frame: () => { throw new WebAssembly.RuntimeError('unreachable'); } };
  });
  assert(await until(page, () => window.zx.app.broken, null, { step: 100, max: 5_000 }), 'the machine did not stop');
  await page.goto(new URL('how.html', base).href);
  const lines = await usage.all();
  const want = ['home.opened', 'game.loaded link', 'game.started hand', 'slot.saved quick', 'slot.restored quick', 'rewind.used', 'game.failed refused', 'machine.stopped', 'game.played', 'how.opened'];
  assert(JSON.stringify(named(usage.events)) === JSON.stringify(want), `the events: ${JSON.stringify(named(usage.events))}`);
  // Each is counted and no more: no title, file or entry's number, the fetch's time a whole number.
  for (const event of usage.events) {
    assert(Object.keys(event).every((k) => ['visit', 'name', 'kind', 'n', 'ms'].includes(k)), JSON.stringify(event));
    const { visit, ms, ...said } = event;
    assert(!/manic|miner|3012|broken|\.tzx|\.tap|zip/i.test(JSON.stringify(said)), `an event names the game: ${JSON.stringify(event)}`);
  }
  const loaded = usage.events.find((e) => e.name === 'game.loaded');
  assert(Number.isInteger(loaded.ms) && loaded.ms >= 0, `game.loaded's ms: ${loaded.ms}`);
  assert(answers.length && answers.every((status) => status === 204), `the server's answers: ${answers}`);
  return lines.join('; ');
});

test('a game played and the page left by a link: how long it was played, and not the whole visit', async ({ page }) => {
  const { usage } = await played(page);
  const already = await page.evaluate(() => Date.now() - window.zx.app.tally.playing);
  await wait(page, 42_000);
  assert(!usage.events.some((e) => e.name === 'game.played'), 'game.played before the page was left');
  await page.locator('footer a[href="./how.html"]').click();
  await page.waitForURL('**/how.html');
  await usage.all(['home.opened', 'game.loaded', 'game.started', 'game.played']);
  const ends = usage.events.filter((e) => e.name === 'game.played');
  assert(ends.length === 1 && ends[0].ms === 42_000 + already, `game.played: ${JSON.stringify(ends)}, where it was played ${42_000 + already} ms`);
  assert(ends[0].visit === usage.events[0].visit, 'game.played is of another visit');
  return `played ${ends[0].ms} ms`;
});
