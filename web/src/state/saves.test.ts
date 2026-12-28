import { describe, expect, it } from 'vitest';
import { Saves, THUMB_HEIGHT, THUMB_WIDTH, thumbnailOf, type Slot } from './saves';

const slot = (game: string, n: number, byte = n): Slot => ({ id: `${game}:${n}`, game, slot: n, title: game, savedAt: 1, state: new Uint8Array([byte]), snapshot: new Uint8Array(0), picture: new Uint8Array(4) });

// Where there is no IndexedDB (Node here; a private window, blocked site data), the slots last as long as the page.
describe('save slots without storage', () => {
  it('keep each game’s slots apart, by number, and its tape', async () => {
    const saves = new Saves(null);
    expect(await saves.put(slot('zxdb:0004293', 0), { game: 'zxdb:0004293', name: 's.tzx', bytes: new Uint8Array([1, 2]) })).toBe('none');
    await saves.put(slot('zxdb:0004293', 2), null);
    await saves.put(slot('basic', 0, 9), null);
    expect((await saves.list('zxdb:0004293')).map((s) => s?.slot ?? null)).toEqual([0, null, 2, null]);
    expect((await saves.get('basic', 0))?.state[0]).toBe(9);
    expect((await saves.tape('zxdb:0004293'))?.name).toBe('s.tzx');
    expect(await saves.tape('basic')).toBeNull();
    await saves.remove('zxdb:0004293', 0);
    expect(await saves.get('zxdb:0004293', 0)).toBeNull();
  });

  it('survive an IndexedDB that refuses to open', async () => {
    const refusing = { open: () => { throw new Error('SecurityError'); } } as unknown as IDBFactory;
    const saves = new Saves(refusing);
    await saves.put(slot('basic', 1), null);
    expect((await saves.list('basic'))[1]?.slot).toBe(1);
  });
});

describe('save slots when another page holds the store', () => {
  it('go on in memory rather than wait for it (an older page open at an older version)', async () => {
    // The open request is blocked, and never succeeds while the test runs.
    const blocked = {
      open: () => {
        const req = {} as { onblocked?: () => void; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };
        setTimeout(() => req.onblocked?.(), 0);
        return req;
      },
    } as unknown as IDBFactory;
    const saves = new Saves(blocked);
    expect(await saves.put(slot('basic', 3), null)).toBe('none');
    expect((await saves.list('basic'))[3]?.slot).toBe(3);
  });
});

/**
 * A stand-in for IndexedDB, as far as Saves uses it. As in Chrome 156 with its storage full, a write's request succeeds,
 * and its transaction then aborts as it commits, for `why`, with nothing kept: for the stores named in `full`. A
 * store's writes commit no sooner than its promise in `held`.
 */
function standIn(why = 'QuotaExceededError') {
  type Row = Record<string, unknown>;
  const kept: Record<string, Map<string, Row>> = { slots: new Map(), tapes: new Map() };
  const full = new Set<string>();
  const held = new Map<string, Promise<void>>();
  const log: string[] = [];
  const request = (result: unknown, then?: () => void) => {
    const req = { result, onsuccess: null as (() => void) | null };
    setTimeout(() => {
      req.onsuccess?.();
      then?.();
    }, 0);
    return req;
  };
  const transaction = (name: string) => {
    const tx = { error: null as Error | null, oncomplete: null as (() => void) | null, onabort: null as (() => void) | null, objectStore: () => store };
    const write = (what: string, change: () => void) =>
      request(undefined, () => {
        log.push(`${what} succeeded`);
        setTimeout(async () => {
          await held.get(name);
          if (full.has(name)) {
            log.push(`${name} aborted`);
            tx.error = new DOMException('', why);
            tx.onabort?.();
          } else {
            change();
            log.push(`${name} committed`);
            tx.oncomplete?.();
          }
        }, 0);
      });
    const store = {
      transaction: tx,
      put: (row: Row) => write('put', () => kept[name].set(String(name === 'slots' ? row.id : row.game), row)),
      delete: (id: string) => write('delete', () => kept[name].delete(id)),
      get: (id: string) => request(kept[name].get(id)),
      index: () => ({ getAll: (game: string) => request([...kept[name].values()].filter((row) => row.game === game)) }),
    };
    return tx;
  };
  return { factory: { open: () => request({ transaction }) } as unknown as IDBFactory, full, held, log };
}

describe('save slots when storage is full', () => {
  const tape = { game: 'basic', name: 's.tzx', bytes: new Uint8Array([1, 2]) };

  it('go to storage while there is room, for the next page to find', async () => {
    const { factory } = standIn();
    const saves = new Saves(factory);
    expect(await saves.put(slot('basic', 1), tape)).toBe('stored');
    const next = new Saves(factory);
    expect((await next.get('basic', 1))?.slot).toBe(1);
    expect((await next.tape('basic'))?.name).toBe('s.tzx');
    expect(await next.remove('basic', 1)).toBe(true);
    expect(await saves.get('basic', 1)).toBeNull();
  });

  it('stay in memory, and say so, when the transaction aborts after its request succeeded', async () => {
    const { factory, full, log } = standIn();
    const saves = new Saves(factory);
    full.add('slots');
    expect(await saves.put(slot('basic', 1, 7), tape)).toBe('full');
    expect(log).toEqual(['put succeeded', 'slots aborted']);
    expect((await saves.get('basic', 1))?.state[0]).toBe(7);
    expect((await saves.list('basic'))[1]?.state[0]).toBe(7);
    expect((await saves.tape('basic'))?.name).toBe('s.tzx');
  });

  it('give the newer save, not the one storage still has', async () => {
    const { factory, full } = standIn();
    const saves = new Saves(factory);
    expect(await saves.put(slot('basic', 1, 7), null)).toBe('stored');
    full.add('slots');
    expect(await saves.put({ ...slot('basic', 1, 8), savedAt: 2 }, null)).toBe('full');
    expect((await saves.get('basic', 1))?.state[0]).toBe(8);
    expect((await saves.list('basic'))[1]?.state[0]).toBe(8);
    // With room again, the next save goes to storage, and is the one given.
    full.clear();
    expect(await saves.put({ ...slot('basic', 1, 9), savedAt: 3 }, null)).toBe('stored');
    expect((await saves.get('basic', 1))?.state[0]).toBe(9);
  });

  it('keep the tape in memory, and say so, when only the tape does not fit', async () => {
    const { factory, full } = standIn();
    const saves = new Saves(factory);
    full.add('tapes');
    expect(await saves.put(slot('basic', 1, 7), tape)).toBe('full');
    expect((await saves.get('basic', 1))?.state[0]).toBe(7);
    expect((await saves.tape('basic'))?.name).toBe('s.tzx');
  });

  it('keep a later save that did not fit, when an earlier one’s tape is still being written', async () => {
    const { factory, full, held, log } = standIn();
    const saves = new Saves(factory);
    let letGo = () => {};
    held.set('tapes', new Promise((resolve) => (letGo = resolve)));
    const earlier = saves.put(slot('basic', 1, 7), tape);
    while (log.filter((l) => l === 'put succeeded').length < 2) await new Promise((r) => setTimeout(r, 0));
    full.add('slots');
    expect(await saves.put({ ...slot('basic', 1, 8), savedAt: 2 }, null)).toBe('full');
    letGo();
    expect(await earlier).toBe('stored');
    expect((await saves.get('basic', 1))?.state[0]).toBe(8);
  });

  it('say so too where the store cannot even be opened for want of room', async () => {
    const noRoom = {
      open: () => {
        const req = { error: new DOMException('', 'QuotaExceededError'), onerror: null as (() => void) | null };
        setTimeout(() => req.onerror?.(), 0);
        return req;
      },
    } as unknown as IDBFactory;
    const saves = new Saves(noRoom);
    expect(await saves.put(slot('basic', 1, 7), tape)).toBe('full');
    expect((await saves.get('basic', 1))?.state[0]).toBe(7);
  });

  it('do not call storage full when a write aborts for another reason', async () => {
    const { factory, full } = standIn('UnknownError');
    const saves = new Saves(factory);
    full.add('slots');
    expect(await saves.put(slot('basic', 1, 7), tape)).toBe('none');
    expect((await saves.get('basic', 1))?.state[0]).toBe(7);
  });

  it('are as they were when a removal aborts', async () => {
    const { factory, full } = standIn();
    const saves = new Saves(factory);
    await saves.put(slot('basic', 1, 7), null);
    full.add('slots');
    await saves.put({ ...slot('basic', 1, 8), savedAt: 2 }, null);
    expect(await saves.remove('basic', 1)).toBe(false);
    expect((await saves.get('basic', 1))?.state[0]).toBe(8);
  });
});

describe('a slot’s picture', () => {
  it('is the paper and a little border, small', () => {
    const frame = new Uint8Array(352 * 296).fill(7);
    frame[(32 + 1) * 352 + 32 + 1] = 2; // the first sample: red
    const t = thumbnailOf(frame);
    expect(t.length).toBe(THUMB_WIDTH * THUMB_HEIGHT);
    expect(t[0]).toBe(2);
    expect(t[1]).toBe(7);
  });
});
