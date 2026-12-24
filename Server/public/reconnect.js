// Only connection attempts use this backoff; the display's freshness lease must not change.
export class AudienceReconnect {
  failures = 0;
  firstStateAt = null;
  reset() {
    this.failures = 0;
    this.interrupted();
  }
  interrupted() { this.firstStateAt = null; }
  received(at) {
    this.firstStateAt ??= at;
    if (at - this.firstStateAt >= 5000) this.failures = 0;
  }
  nextDelay(random = Math.random()) {
    this.interrupted();
    const base = 800 * 2 ** this.failures;
    this.failures = Math.min(3, this.failures + 1);
    return Math.round(base * (0.75 + 0.5 * Math.max(0, Math.min(1, random))));
  }
}
