// A fixed schema of per-process aggregates. Never pass client payloads, identifiers,
// credentials, URLs, addresses or error text to the diagnostics.
const counters = [
  "httpHostRejected", "qrRejected", "upgradeRejected", "upgradeCapacityRejected",
  "authRejected", "authTimeouts", "audienceCapacityRejected", "studioBusyRejected",
  "rateRejected", "invalidMessages", "audienceJoins", "studioJoins",
  "abnormalPeerClosures", "studioDisconnects", "studioTimeouts", "blackouts",
] as const;
type Counter = typeof counters[number];
type Gauges = { audienceSockets: number; pendingSockets: number; studioOnline: boolean; mode: string };

export class CloudMetrics {
  private counts = Object.fromEntries(counters.map(name => [name, 0])) as Record<Counter, number>;
  private lastCpu = process.cpuUsage();
  private lastAt = performance.now();

  count(name: Counter) { this.counts[name]++; }

  snapshot(gauges: Gauges) {
    const now = performance.now(), cpu = process.cpuUsage(), memory = process.memoryUsage();
    const elapsedMs = Math.max(1, now - this.lastAt);
    // One fully used logical core = 100%; multithreaded usage can exceed 100%.
    const cpuPercent = (cpu.user - this.lastCpu.user + cpu.system - this.lastCpu.system) / (elapsedMs * 10);
    this.lastCpu = cpu;
    this.lastAt = now;
    return {
      type: "lightsync.cloud.metrics", version: 1, at: new Date().toISOString(),
      intervalMs: Math.round(elapsedMs), cpuPercent: Math.round(cpuPercent * 10) / 10,
      rssBytes: memory.rss, heapUsedBytes: memory.heapUsed,
      audienceSockets: gauges.audienceSockets, pendingSockets: gauges.pendingSockets,
      studioOnline: gauges.studioOnline, mode: gauges.mode,
      // Monotonic within one process lifetime; resetting on restart makes deltas explicit.
      totals: { ...this.counts },
    };
  }
}
