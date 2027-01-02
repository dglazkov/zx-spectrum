// A thread of the run's kept waiting for a CPU while its others ran (crux#753), made on purpose: two threads share one CPU,
// so that each waits for half of the time, and more run on CPUs of their own. The run's pressure is averaged over them all,
// and says a fraction of what either waited.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { group, inTime } from "../../../harness.ts";
import { sightings } from "../../../time.ts";

const test = group("threads", { why: "a machine that keeps one thread waiting" });

/** The CPUs this process may run on. */
const cpus = () =>
  /^Cpus_allowed_list:\s*(.*)$/m.exec(readFileSync("/proc/self/status", "utf8"))[1].split(",").flatMap((range) => {
    const [from, to = from] = range.split("-").map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });

/** Spins on `cpu` for `ms`, and gives its id. It stays a while after, as a page's threads do: what it waited is read of it
 * while it is there. */
async function spin(cpu, ms) {
  const spun = 'trap "echo $$; sleep 1; exit" TERM; while :; do :; done';
  const spinner = spawn("taskset", ["-c", String(cpu), "timeout", String(ms / 1000), "sh", "-c", spun], { stdio: ["ignore", "pipe", "ignore"] });
  return Number((await once(spinner.stdout, "data"))[0]);
}

test("late as one thread waited for a CPU and others ran", async () => {
  const [shared, ...others] = cpus().reverse();
  const [id] = await Promise.all([shared, shared, ...others.slice(0, 6)].map((cpu) => spin(cpu, 120)));
  const at = performance.timeOrigin + performance.now();
  const spans = await sightings();
  if (!spans.filter((span) => span.threads?.length).every((span) => span.by === "pressure")) throw new Error("expected thread spans to be marked pressure");
  const saw = spans.flatMap((span) => span.threads ?? []).reduce((sum, [of, ms]) => sum + (of === id ? ms : 0), 0);
  const waited = Number(readFileSync(`/proc/${id}/schedstat`, "utf8").split(" ")[1]) / 1e6;
  inTime(false, `a late buffer: its thread waited ${waited.toFixed(1)} ms, and was seen to wait ${saw.toFixed(1)}`, [{ at, ms: 120 }]);
});
