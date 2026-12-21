// Shared wire validation and rendering for the live show. Preview is a separate, offline path.
const effects = new Set(["solid", "fade-in", "fade-out", "gradient", "pulse", "wave", "blackout"]);
export const groups = ["A", "B", "C"];
export const MIN_CUE_MS = 1600;
export const MAX_CUES = 384;
export const MAX_SHOW_MS = 60 * 60 * 1000;
export const START_AHEAD_MS = 750;
const allowedColor = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const int = value => Number.isSafeInteger(value);

export function normalizeProgram(value) {
  if (value?.version !== 1 || !Array.isArray(value.cues) || value.cues.length < 1 ||
      value.cues.length > MAX_CUES || !int(value.durationMs) ||
      value.durationMs < MIN_CUE_MS || value.durationMs > MAX_SHOW_MS) return null;
  const cues = [];
  const end = { A: 0, B: 0, C: 0 };
  for (const item of [...value.cues].sort((a, b) => a?.startMs - b?.startMs)) {
    if (!item || !int(item.startMs) || item.startMs < 0 || !int(item.durationMs) || item.durationMs < MIN_CUE_MS ||
        item.startMs + item.durationMs > value.durationMs || !effects.has(item.effect) ||
        !allowedColor(item.color) || !allowedColor(item.secondary) || !Number.isFinite(item.level) ||
        item.level < 0 || item.level > 1 || !["all", ...groups].includes(item.target)) return null;
    const targets = item.target === "all" ? groups : [item.target];
    if (targets.some(group => item.startMs < end[group])) return null;
    for (const group of targets) end[group] = item.startMs + item.durationMs;
    const { startMs, durationMs, effect, color, secondary, level, target } = item;
    cues.push({ startMs, durationMs, effect, color, secondary, level, target });
  }
  return { durationMs: value.durationMs, cues };
}

const clamp = n => Math.max(0, Math.min(1, n));
const ease = n => { n = clamp(n); return n * n * (3 - 2 * n); };
const rgb = color => [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16));
const black = [0, 0, 0];
// Interpolate and cap intensity, even if an author specifies full white.
export function lightAt(cue, elapsed, group, reducedMotion = false) {
  if (!cue || cue.effect === "blackout" || !groups.includes(group)) return black;
  const x = elapsed - (cue.effect === "wave" && !reducedMotion ? groups.indexOf(group) * 180 : 0);
  if (x < 0 || elapsed >= cue.durationMs) return black;
  const phase = clamp(x / cue.durationMs);
  let level = clamp(cue.level) * .65;
  const edge = Math.min(500, cue.durationMs / 2);
  level *= Math.min(ease(x / edge), ease((cue.durationMs - elapsed) / edge));
  if (!reducedMotion) {
    if (cue.effect === "fade-in") level *= ease(phase);
    if (cue.effect === "fade-out") level *= ease(1 - phase);
    // A slow breath, never a strobe; period is 2.4 seconds (max ~0.42 Hz).
    if (cue.effect === "pulse") level *= .65 + .35 * Math.cos(Math.PI * 2 * x / 2400);
  }
  const from = rgb(cue.color);
  const to = cue.effect === "gradient" ? rgb(cue.secondary) : from;
  const mix = reducedMotion ? 0 : ease(phase);
  return from.map((v, i) => Math.round((v + (to[i] - v) * mix) * level));
}
