// Rick Dangerous's play card (src/library/games/rick-dangerous.ts), held to the game on the WebAssembly machine: its tape loaded as
// the page loads it, played to its end, and the card's steps followed by hand; then every key the card puts the page's
// arrows and fire on moves Rick. Frames are counted; nothing reads a clock.

import { describe, expect, it } from 'vitest';
import type { WasmEmulator } from '../../../src/emulator/wasm';
import type { Pad } from '../../../src/library/card';
import { card } from '../../../src/library/games/rick-dangerous';
import { chord, fixture, loadGame, responds, run, runUntil } from './helpers';

const tape = fixture('game-rick-dangerous.tzx');

/** The game loaded, its tape played to the end (the deck stopped, nearly all of it behind the head), and a moment more. */
async function loaded(): Promise<WasmEmulator> {
  const e = await loadGame(tape!, card.model, () => true, 10);
  const played = () => {
    const s = e.tape.state();
    return !s.playing && s.position > s.length * 0.9;
  };
  expect(runUntil(e, played, 40_000)).toBe(true);
  run(e, 300);
  return e;
}

describe.skipIf(!tape)('Rick Dangerous’s card', () => {
  it('1 for the keyboard, ENTER to start and to go on from the story: left, right, up, down, and fire with up each move Rick by the card’s key map', async () => {
    const e = await loaded();
    const [menu, go] = card.start.steps.map((s) => s.keys);
    chord(e, menu, 6, 40);
    chord(e, go, 6, 300);
    chord(e, go, 6, 600);
    const moves = (...pad: Pad[]) => responds(e, { keys: pad.map((p) => card.keymap![p]!) });
    for (const pad of ['LEFT', 'RIGHT', 'UP', 'DOWN'] as const) expect(moves(pad), pad).toBeGreaterThan(10);
    expect(moves('FIRE', 'UP'), 'FIRE and UP').toBeGreaterThan(10);
    // Fire with up shoots, where up alone jumps: the fire key is read too.
    expect(moves('FIRE', 'UP'), 'FIRE and UP, against UP alone').not.toBe(moves('UP'));
  });
});
