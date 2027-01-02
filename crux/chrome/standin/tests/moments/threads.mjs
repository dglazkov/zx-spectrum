// A thread of the run's kept waiting for a CPU while its others ran (crux#753), made on purpose: two threads share one CPU,
// so that each waits for half of the time, and more run on CPUs of their own. The run's pressure is averaged over them all,
// and says a fraction of what either waited.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { group, inTime, STALLED } from "../../../harness.ts";
import { sightings } from "../../../time.ts";

const test = group("threads", { why: "a machine that keeps one thread waiting" });

/** The CPUs this process may run on. */
const cpus = () =>
  /^Cpus_allowed_list:\s*(.*)$/m.exec(readFileSync("/proc/self/status", "utf8"))[1].split(",").flatMap((range) => {
    const [from, to = from] = range.split("-").map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });

/** What thread `id` has waited for a CPU so far, in ms. */
const waitedMs = (id) => Number(readFileSync(`/proc/${id}/schedstat`, "utf8").split(" ")[1]) / 1e6;

/** Whether thread `id` is blocked sleeping (in `read _`), no longer runnable. */
const sleeping = (id) => {
  try {
    const stat = readFileSync(`/proc/${id}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(") ") + 2).startsWith("S ");
  } catch {
    return true;
  }
};

/** Starts a spinner pinned to `cpu`. It prints its id once its TERM trap is set, and on TERM prints "stopped" and blocks
 * on stdin (a shell builtin, with no timer or child process) until the test closes it, so it stays in /proc until the test
 * finishes reading it, even if `sightings()` runs slow on a busy machine (crux#901). */
async function spin(cpu) {
  const spun = 'trap "echo stopped; read _; exit 0" TERM; echo $$; while :; do :; done';
  const child = spawn("taskset", ["-c", String(cpu), "sh", "-c", spun], { stdio: ["pipe", "pipe", "ignore"] });
  const killOnExit = () => child.kill("SIGKILL");
  process.once("exit", killOnExit);
  let text = "";
  const waiters = [];
  const lines = [];
  let closed = false;
  const exited = new Promise((resolve) =>
    child.once("close", (code) => {
      closed = true;
      process.removeListener("exit", killOnExit);
      for (const next of waiters.splice(0)) next(null);
      resolve(code);
    }),
  );
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    text += chunk;
    for (let nl; (nl = text.indexOf("\n")) >= 0; ) {
      const value = text.slice(0, nl);
      text = text.slice(nl + 1);
      const next = waiters.shift();
      if (next) next(value);
      else lines.push(value);
    }
  });
  const nextLine = () => {
    if (lines.length) return Promise.resolve(lines.shift());
    if (closed) return Promise.resolve(null);
    return new Promise((resolve) => waiters.push(resolve));
  };
  const id = Number(await nextLine());
  if (!Number.isInteger(id) || id <= 0) {
    child.stdin.end();
    child.kill("SIGKILL");
    await exited;
    throw new Error(`spinner on CPU ${cpu} exited before reporting its pid`);
  }
  let stopped = false;
  return {
    id,
    async stop() {
      if (!stopped) {
        child.kill("SIGTERM");
        const ack = await nextLine();
        if (ack !== "stopped") throw new Error(`spinner ${id} exited before stopping`);
        stopped = true;
      }
      while (!closed && !sleeping(id)) await sleep(1);
    },
    async release() {
      child.stdin.end();
      if (!stopped) child.kill("SIGTERM");
      await exited;
    },
  };
}

test("late as one thread waited for a CPU and others ran", async () => {
  const [shared, ...others] = cpus().reverse();
  const started = [];
  try {
    const spinStart = performance.now();
    const spinners = await Promise.all(
      [shared, shared, ...others.slice(0, 6)].map(async (cpu) => {
        const s = await spin(cpu);
        started.push(s);
        return s;
      }),
    );
    const [{ id }] = spinners;
    while (waitedMs(id) < STALLED * 2) await sleep(10);
    await Promise.all(spinners.map((s) => s.stop()));
    const at = performance.timeOrigin + performance.now();
    const spunMs = Math.max(120, Math.ceil(performance.now() - spinStart));
    const spans = await sightings();
    if (!spans.filter((span) => span.threads?.length).every((span) => span.by === "pressure")) throw new Error("expected thread spans to be marked pressure");
    const saw = spans.flatMap((span) => span.threads ?? []).reduce((sum, [of, ms]) => sum + (of === id ? ms : 0), 0);
    const waited = waitedMs(id);
    inTime(false, `a late buffer: its thread waited ${waited.toFixed(1)} ms, and was seen to wait ${saw.toFixed(1)}`, [{ at, ms: spunMs }]);
  } finally {
    await Promise.all(started.map((s) => s.release()));
  }
});
