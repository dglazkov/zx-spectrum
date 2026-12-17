// The harness's time and stalls (crux#615): what the machine kept a run from running, how far that stretches a part's
// limit, and when a judgment of real time that failed measured the machine and is inconclusive. harness.ts re-exports
// what a product imports of it, and starts the thread (`watch`) that counts what was kept.
//
//   import { delayed, inTime, Inconclusive } from "../crux/chrome/harness.ts";

import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { MessageChannel, type MessagePort, receiveMessageOnPort, Worker } from "node:worker_threads";

/** A moment that was late, as a frame that took too long: `ms` long, and `at` its end, in ms since the epoch, which in a
 * page is `performance.timeOrigin` and what `performance.now()` or a frame's time says. */
export type Late = { at: number; ms: number };

/** What the machine kept from the run between two looks, in ms, `from` and `to` as `Late` says `at`. */
export type Span = { from: number; to: number; ms: number };

/** A judgment of real time that did not hold: such a part measures the machine as well as the code. Failed while the
 * machine kept the run from running, it is inconclusive; failed on a machine that kept nothing from it, it fails. One
 * that says when it was `late` is judged by what the machine kept from the run near each of those moments, and fails
 * where it names none. */
export class RealTime extends Error {
  readonly late?: Late[];
  constructor(message: string, late?: Late[]) {
    super(message);
    this.late = late;
  }
}

/** `assert`, for a judgment of real time, and where it can say them, each moment that was `late`. */
export function inTime(cond: unknown, message: string, late?: Late[]) {
  if (!cond) throw new RealTime(message, late);
}

/** Thrown by a part whose suite knows that it measured the machine: reported inconclusive, with why. */
export class Inconclusive extends Error {}

/** Thrown by a part that cannot run here, as one whose fixture cannot be had: reported skipped, with why. */
export class Skip extends Error {}

/** How long, in ms, the run may be kept from running before a judgment of real time it fails is inconclusive: synth-exp's
 * tightest margin, an event stamped 30 ms from now. A part on a quiet machine is kept a few ms each second. */
export const STALLED = 30;

/** How long, in ms, what was kept is added up for `STALLED`: a wait here and a wait there make nothing late. */
export const TOGETHER = 1000;

/** How far, in ms, either side of a late moment what the machine kept counts against it: the page's clock is not ours. */
export const NEAR = 50;

/** How far a limit stretches at once on a machine that kept a part from running: with every core busy a chip also runs
 * slower, which no count sees. What the machine kept from it comes on top (`reach`). */
export const STRETCH = 3;

/** How far a limit stretches at its most: a page spinning on a busy machine keeps its own run waiting, so what was kept
 * grows as fast as the clock, and this is the end of it. zx-spectrum's web-page at 18:15 on Oct 31, waiting 76% of its
 * 8m33s, took 11 times what it takes on a quiet machine, which a part within its limit there would have just done. */
export const FURTHEST = 10;

/** How long, in ms, a limit of `seconds` gives a part the machine has kept from running for `waited` ms. */
export function reach(seconds: number, waited: number): number {
  const limit = seconds * 1000;
  return waited < STALLED ? limit : Math.min(limit * STRETCH + waited, limit * FURTHEST);
}

/** Where Linux says what this run has waited for a CPU: the pressure stall information of its cgroup, which holds what
 * nerd's scope holds, its Chrome too. Null where the system does not say. */
const pressure = (() => {
  try {
    const at = `/sys/fs/cgroup${/^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))?.[1]}/cpu.pressure`;
    readFileSync(at);
    return at;
  } catch {
    return null;
  }
})();

/** What this run has waited for a CPU, in ms: null where the system does not say. */
function cpuWaited(): number | null {
  try {
    return Number(/^some .*total=(\d+)/m.exec(readFileSync(pressure!, "utf8"))![1]) / 1000;
  } catch {
    return null;
  }
}

/** By the thread `watch` starts: what this process has overslept, in ms, the turns taken at counting it, and the looks at
 * what it has waited for a CPU. */
export let overslept: Int32Array | null = null;

/** What that thread has seen the machine keep from the run, and what it says it by. */
export const seen: Span[] = [];
let seeing: MessagePort | null = null;

/** Starts a thread that sleeps 10 ms at a time and counts what it overslept. A stall, as `nerd test --stalls` makes one
 * and a frozen machine does, holds a process with nothing waiting for a CPU, so the pressure above never sees it; and a
 * thread of its own is not late for what a part's synchronous code keeps the main thread from. It looks at the pressure
 * every 100 ms too, and says when it saw what the machine kept. */
export function watch() {
  overslept = new Int32Array(new SharedArrayBuffer(12));
  const { port1, port2 } = new MessageChannel();
  seeing = port1;
  const counts = `
    const { workerData: { overslept, port, pressure } } = require("node:worker_threads");
    const { readFileSync } = require("node:fs");
    const idle = new Int32Array(new SharedArrayBuffer(4));
    const wall = (at) => performance.timeOrigin + at;
    const total = () => {
      try {
        return Number(/^some .*total=(\\d+)/m.exec(readFileSync(pressure, "utf8"))[1]) / 1000;
      } catch {
        return 0;
      }
    };
    let [looked, waited] = [performance.now(), total()];
    for (let from = performance.now(); ; ) {
      Atomics.wait(idle, 0, 0, 10);
      const now = performance.now();
      const late = now - from - 10;
      if (late >= 5) {
        Atomics.add(overslept, 0, Math.round(late));
        port.postMessage({ from: wall(from), to: wall(now), ms: late });
      }
      from = now;
      if (now - looked >= 100) {
        const all = total();
        if (all > waited) port.postMessage({ from: wall(looked), to: wall(now), ms: all - waited });
        [looked, waited] = [now, all];
        Atomics.add(overslept, 2, 1);
      }
      Atomics.add(overslept, 1, 1);
    }`;
  new Worker(counts, { eval: true, workerData: { overslept, port: port2, pressure }, transferList: [port2], execArgv: [] }).unref();
}

/** Once the thread has counted all that has kept this run so far: what wakes a part as a stall ends may wake ahead of
 * it, by as long as a busy machine likes. It counts a turn after it read the clock, so the first turn from here may have
 * read it before now, and the second has not. `which` is 2 for its looks at the pressure, in place of its turns. */
export async function counted(turns = overslept, which = 1) {
  if (!turns) return;
  const from = Atomics.load(turns, which);
  while (Atomics.load(turns, which) - from < 2) await sleep(1); // the thread looked for, not a wait
}

/** How long, in ms, this run has been kept from running, all told. */
export const kept = () => (cpuWaited() ?? 0) + (overslept?.[0] ?? 0);

/** Now, in ms since the epoch, as a page's `performance` says it. */
export const wall = () => performance.timeOrigin + performance.now();

/** All the machine has been seen to keep from the run, once the thread has looked since now. */
export async function sightings(): Promise<Span[]> {
  await counted();
  await counted(overslept, 2);
  for (let said = seeing && receiveMessageOnPort(seeing); said; said = receiveMessageOnPort(seeing!)) seen.push(said.message);
  return seen;
}

/** The most the machine kept from the run in any `TOGETHER` ms between `from` and `to`. */
export function worst(spans: Span[], from: number, to: number): number {
  const during = spans.filter((s) => s.to > from && s.from < to).sort((a, b) => a.from - b.from);
  let [most, sum, first] = [0, 0, 0];
  for (const span of during) {
    sum += span.ms;
    while (span.from - during[first].from >= TOGETHER) sum -= during[first++].ms;
    most = Math.max(most, sum);
  }
  return most;
}

/** Whether the machine delayed a late moment: near it, it kept the run from running for `STALLED` ms, or for half as long
 * as the moment took where that is less. */
export function held({ at, ms }: Late, spans: Span[]): boolean {
  const kept = spans.filter((s) => s.to > at - ms - NEAR && s.from < at + NEAR).reduce((sum, s) => sum + s.ms, 0);
  return kept >= Math.min(STALLED, ms / 2) && kept > 0;
}

/** Those of `late` that the machine delayed, for a suite that allows some late moments and judges the rest. */
export async function delayed<L extends Late>(late: L[]): Promise<L[]> {
  const spans = await sightings();
  return late.filter((moment) => held(moment, spans));
}

/** How long something took, as nerd says it: 1.9s, 24s, 3m05s. */
export function took(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  return `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, "0")}s`;
}

/** What `within` fails with: past its limit. */
export class Overran extends Error {}

/** `work`, or a failure once it has had `seconds`, or as far as `reach` takes that where the machine has kept the run
 * from running since it began. What `work` does after that is left to it. `now` is the clock it judges by, in ms; its
 * timers only say when to look. */
export function within<T>(work: Promise<T>, seconds: number, what: string, waited: () => number = kept, from = waited(), now = () => performance.now()): Promise<T> {
  let timer: NodeJS.Timeout;
  work.catch(() => undefined);
  const t0 = now();
  let looked = false;
  let settled = false;
  const late = new Promise<never>((_, reject) => {
    const look = () => {
      const stalled = waited() - from;
      const ran = now() - t0;
      const left = reach(seconds, stalled) - ran;
      if (left > 0) {
        looked = false;
        timer = setTimeout(look, Math.min(left, 250)); // the limit, looked at again as the machine may stretch it
      } else if (!looked) {
        looked = true;
        void counted().then(() => settled || look()); // a stall that ended just now
      } else if (stalled >= STALLED) reject(new Overran(`${what} after ${took(ran)}: its ${seconds}s limit, stretched as the machine kept it from running ${took(stalled)}`));
      else reject(new Overran(`${what} after ${seconds}s, its limit`));
    };
    timer = setTimeout(look, seconds * 1000); // the limit, not a wait
  });
  return Promise.race([work, late]).finally(() => {
    settled = true;
    clearTimeout(timer);
  });
}

/** What became of a part that threw `failure` (null: nothing), the machine having kept `spans` from the run, and the part
 * gone on between `from` and `to`. */
export function verdict(failure: Error | null, spans: Span[], from: number, to: number): "passed" | "failed" | "inconclusive" | "skipped" {
  if (!failure) return "passed";
  if (failure instanceof Skip) return "skipped";
  if (failure instanceof Inconclusive) return "inconclusive";
  if (!(failure instanceof RealTime)) return "failed";
  const machine = failure.late ? failure.late.length > 0 && failure.late.every((moment) => held(moment, spans)) : worst(spans, from, to) >= STALLED;
  return machine ? "inconclusive" : "failed";
}
