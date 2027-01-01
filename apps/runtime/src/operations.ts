import type { Metrics } from "@sendock/core";
import { schemaCheck } from "@sendock/database";
import type { Pool } from "pg";

// Share one in-flight probe, including when a dependency stops responding.
// A stuck socket must not accumulate a new query for every health check.
export function readiness(pool: Pool, queues: { ready(): Promise<boolean> }[] = []) {
  const schema = schemaCheck();
  let pending: Promise<boolean> | undefined;
  async function probe() {
    await schema(pool);
    const result = await pool.query("SHOW transaction_read_only");
    if (result.rows[0].transaction_read_only !== "off") return false;
    for (const queue of queues) if (!(await queue.ready())) return false;
    return true;
  }
  return () => {
    if (pending) return pending;
    let timer: NodeJS.Timeout;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 2000);
    });
    const running = probe()
      .catch(() => false)
      .finally(() => {
        clearTimeout(timer);
        pending = undefined;
      });
    // After timeout keep returning false until the original check settles.
    pending = Promise.race([running, timeout]);
    return pending;
  };
}

// Bounded labels only. Counts are operational observations, not ledger facts.
export function observations() {
  const counts = new Map<string, number>();
  function count(key: string) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const metrics: Metrics = {
    increment: (event, source) => count(`${source}.${event}`),
    webhook: (outcome) => count(`webhook.${outcome}`),
  };
  function flush() {
    if (!counts.size) return;
    console.log(JSON.stringify({ event: "observations", counts: Object.fromEntries(counts) }));
    counts.clear();
  }
  const timer = setInterval(flush, 60000).unref();
  return {
    metrics,
    close() {
      clearInterval(timer);
      flush();
    },
  };
}
