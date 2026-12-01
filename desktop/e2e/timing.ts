import { execFileSync } from "node:child_process";

// B-133 (0.20): steadier speed checks on GitHub's shared machines. One slow
// try (the machine busy with something else) no longer fails a test; a real
// slow-down still does, because it is slow every time.

// Times `measure`; if that one try is over the limit, times it twice more
// and gives the middle of the three.
export async function middleOf3(measure: () => Promise<number>, limit: number): Promise<number> {
  const first = await measure();
  if (first < limit) return first;
  const tries = [first, await measure(), await measure()].sort((a, b) => a - b);
  return tries[1];
}

// For a run of timings in the order they happened (for example every click on
// one tab): the worst "middle of three tries in a row". A single slow try
// between two quick ones doesn't count; two slow ones in a row do.
export function worstMiddleOf3(times: number[]): number {
  if (times.length < 3) return Math.min(...times);
  let worst = 0;
  for (let i = 0; i + 2 < times.length; i++) worst = Math.max(worst, [...times.slice(i, i + 3)].sort((a, b) => a - b)[1]);
  return worst;
}

// Waits until a killed app (and on Windows its helper processes) has really
// gone, instead of a fixed pause; at most `timeout` ms.
export async function waitProcessGone(pid: number, timeout = 30_000): Promise<void> {
  const end = Date.now() + timeout;
  const alive = () => {
    if (process.platform === "win32") {
      try {
        return execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8" }).includes(String(pid));
      } catch {
        return false;
      }
    }
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  while (alive() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
}
