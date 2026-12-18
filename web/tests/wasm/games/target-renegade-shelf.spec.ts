// Target: Renegade's shelf file (src/library/featured.json): the file the shelf chooses for its entry (choose.ts, over
// ZXInfo's answer as zxinfo.ts reads it) is the 128K tape its play card (src/library/games/target-renegade.ts) was
// proved on, and the model it is loaded on is the card's. It is apart from the card's spec, as it needs neither the
// machine nor the tape: a change to the shelf's choosing runs it alone (tests/wasm/cards.mjs).

import { describe, expect, it } from 'vitest';
import { choose } from '../../../src/library/choose';
import featured from '../../../src/library/featured.json';
import { card } from '../../../src/library/games/target-renegade';
import { entryOf, type ZxHit } from '../../../src/library/zxinfo';

describe('Target: Renegade’s shelf file', () => {
  it('is the 128K tape, loaded on the 128K the card was proved on', () => {
    const hit = (featured.entries as ZxHit[]).find((h) => h._id === card.id);
    expect(hit, 'the shelf has the entry').toBeDefined();
    const c = choose(entryOf(hit!));
    expect(c.file.path).toBe('/pub/sinclair/games/t/Target-Renegade128.tap.zip'); // RENGADE2.TAP, fixtures.txt's game-target-renegade.tap
    expect(c.model).toBe(card.model);
  });
});
