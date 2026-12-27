// Use local monotonic milliseconds and a server epoch. Never move the display clock backwards.
// Slew newly observed offsets instead of jumping mid-fade, especially after a jitter spike.
export class ShowClock {
  #samples = [];
  #offset = null;
  #lastLocal = null;
  #lastEstimate = null;

  addSample(sentAt, receivedAt, serverAt) {
    if (![sentAt, receivedAt, serverAt].every(Number.isFinite)) return false;
    const rtt = receivedAt - sentAt;
    if (rtt < 0 || rtt >= 2000 || receivedAt < (this.#samples.at(-1)?.receivedAt ?? -Infinity)) return false;
    this.#samples.push({ receivedAt, rtt, offset: serverAt - (sentAt + receivedAt) / 2 });
    this.#samples = this.#samples.slice(-10);
    return true;
  }

  estimate(localNow, snapshotAt, snapshotReceivedAt) {
    if (![localNow, snapshotAt, snapshotReceivedAt].every(Number.isFinite)) return null;
    if (this.#lastLocal !== null && localNow <= this.#lastLocal) return this.#lastEstimate;
    this.#samples = this.#samples.filter(sample => localNow - sample.receivedAt < 8000);
    const best = this.#samples.reduce((a, b) => !a || b.rtt <= a.rtt ? b : a, null);
    const target = best?.offset ?? snapshotAt - snapshotReceivedAt;
    if (this.#offset === null) {
      this.#offset = target;
    } else {
      const step = 0.08 * (localNow - this.#lastLocal);
      this.#offset += Math.max(-step, Math.min(step, target - this.#offset));
    }
    this.#lastLocal = localNow;
    this.#lastEstimate = Math.max(this.#lastEstimate ?? -Infinity, localNow + (this.#offset));
    return this.#lastEstimate;
  }
}
