export type LightColor = "purple" | "mint";
export type Light = LightColor | "off";

export class Show {
  light: Light = "off";
  private lastChange = -Infinity;

  cue(light: LightColor, now: number) {
    if (now - this.lastChange < 1200) return false;
    this.light = light;
    this.lastChange = now;
    return true;
  }

  stop(now: number) {
    this.light = "off";
    this.lastChange = now;
  }
}
