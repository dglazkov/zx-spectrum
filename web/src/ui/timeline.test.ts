import { describe, expect, it } from 'vitest';
import { clock, pickTicks, placeOf, secondsAt } from './timeline';

describe('the rewind strip’s scale', () => {
  it('gives the newest seconds the room: eight seconds back is a tenth of ten minutes’ strip, a minute back nearly half', () => {
    expect(placeOf(0, 600)).toBe(0);
    expect(placeOf(600, 600)).toBeCloseTo(1, 9);
    expect(placeOf(8, 600)).toBeGreaterThan(0.09);
    expect(placeOf(60, 600)).toBeGreaterThan(0.38);
    // On a strip of a minute (or less: it spans a minute at least), eight seconds is a quarter of it.
    expect(placeOf(8, 20)).toBeCloseTo(placeOf(8, 60), 9);
    expect(placeOf(8, 60)).toBeGreaterThan(0.2);
  });

  it('reads back what it places, and runs one way', () => {
    for (const span of [30, 60, 240, 600])
      for (let s = 0; s <= span; s += span / 37) {
        expect(secondsAt(placeOf(s, span), span)).toBeCloseTo(s, 6);
        expect(placeOf(s + 0.5, span)).toBeGreaterThan(placeOf(s, span));
      }
  });

  it('says times as a clock does', () => {
    expect(clock(8.4)).toBe('8 s');
    expect(clock(65)).toBe('1:05');
    expect(clock(600)).toBe('10:00');
  });

  it('skips ticks that collide with now or the last kept tick, enforcing the gap', () => {
    // Wide track: all ticks clear now and each other by at least 6 px.
    expect(
      pickTicks(300, [
        { item: '10 s', left: 220, right: 240 },
        { item: '30 s', left: 120, right: 140 },
        { item: '1 min', left: 0, right: 26 },
      ]),
    ).toEqual(['10 s', '30 s', '1 min']);

    // Exact boundary: 5.9 px gap is dropped, 6 px gap is kept.
    expect(pickTicks(100, [{ item: 'a', left: 70, right: 94.1 }])).toEqual([]);
    expect(pickTicks(100, [{ item: 'a', left: 70, right: 94 }])).toEqual(['a']);

    // Narrow RU 844x390-like geometry: 10 s collides with now, 30 s clears now, 1 min is too close to 30 s.
    expect(
      pickTicks(426.8, [
        { item: '10 с', left: 429.7, right: 449.6 },
        { item: '30 с', left: 400.9, right: 420.7 },
        { item: '1 мин', left: 370.0, right: 398.5 },
      ]),
    ).toEqual(['30 с']);

    // Long span chaining against the last kept tick (not a skipped tick).
    expect(
      pickTicks(200, [
        { item: '10 s', left: 185, right: 205 }, // overlaps now
        { item: '30 s', left: 175, right: 195 }, // gap 5 px to now (< 6) -> skipped
        { item: '1 min', left: 150, right: 176 }, // clears now (176 + 6 <= 200) -> kept
        { item: '2 min', left: 128, right: 154 }, // overlaps 1 min -> skipped
        { item: '5 min', left: 95, right: 121 }, // clears 1 min (121 + 6 <= 150) -> kept
        { item: '10 min', left: 60, right: 92 }, // gap 3 px to 5 min -> skipped
      ]),
    ).toEqual(['1 min', '5 min']);

    // Collapsed or ultra-narrow track drops every candidate.
    expect(pickTicks(0, [{ item: '10 s', left: -10, right: 10 }])).toEqual([]);
  });
});
