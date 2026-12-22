import { groups, MIN_CUE_MS, normalizeProgram, START_AHEAD_MS } from "./public/live-engine.js";
export type LightColor = "purple" | "mint";
export type Light = LightColor | "off";

export class Show {
  light: Light = "off";
  mode = "idle";
  private lastChange = -Infinity;
  private program: ReturnType<typeof normalizeProgram> = null;
  private beganAt = 0;
  private activeName = "";
  private manualFrame: Record<string, unknown> | null = null;
  private latched = false;

  private accept(now: number, interval = MIN_CUE_MS) {
    return !this.latched && now - this.lastChange >= interval;
  }

  cue(light: LightColor, now: number) {
    if (!this.accept(now, 1200)) return false;
    this.stop(now);
    this.light = light;
    this.mode = "manual";
    return true;
  }

  manual(color: unknown, level: unknown, now: number) {
    if (!this.accept(now)) return false;
    const durationMs = 3600000;
    const normalized = normalizeProgram({ version: 1, durationMs, cues: [
      { startMs: 0, durationMs, effect: "solid", color, secondary: color, level, target: "all" }
    ] });
    if (!normalized) return false;
    this.stop(now);
    this.mode = "manual";
    this.manualFrame = { ...normalized.cues[0], at: now + START_AHEAD_MS };
    return true;
  }

  play(value: unknown, now: number) {
    if (!this.accept(now)) return false;
    const program = normalizeProgram(value);
    if (!program) return false;
    this.stop(now);
    this.mode = "auto";
    this.program = program;
    const name = (value as {name?: unknown}).name;
    this.activeName = typeof name === "string" ? name.trim().slice(0, 80) : "";
    this.beganAt = now + START_AHEAD_MS;
    return true;
  }

  stop(now: number) {
    this.light = "off";
    this.lastChange = now;
    this.program = null;
    this.activeName = "";
    this.manualFrame = null;
    this.mode = this.latched ? "blackout" : "idle";
  }

  emergency(now: number) {
    this.latched = true;
    this.stop(now);
  }

  arm(now: number) {
    if (!this.latched) return;
    this.latched = false;
    this.stop(now);
  }

  settle(now: number) {
    if (this.program && now >= this.beganAt + this.program.durationMs) this.stop(now);
    if (this.manualFrame && now >= Number(this.manualFrame.at) + Number(this.manualFrame.durationMs)) this.stop(now);
  }

  readyAt() { return Number.isFinite(this.lastChange) ? this.lastChange + MIN_CUE_MS : 0; }

  playback() {
    if (!this.program) return null;
    return { name: this.activeName, startsAt: this.beganAt, durationMs: this.program.durationMs };
  }

  frames(group: string, now: number) {
    if (!groups.includes(group)) return [];
    if (this.manualFrame) return [this.manualFrame];
    if (!this.program) return [];
    const offset = now - this.beganAt;
    return this.program.cues.filter((cue: any) => (cue.target === "all" || cue.target === group) &&
      cue.startMs + cue.durationMs > offset && cue.startMs <= offset + 1000)
      .map((cue: any) => ({ ...cue, at: this.beganAt + cue.startMs }));
  }
}
