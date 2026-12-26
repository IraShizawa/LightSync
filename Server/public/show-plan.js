import { lightAt } from "./live-engine.js";
export const groups = ['A', 'B', 'C'];
export const effects = {
  solid: '単色', 'fade-in': 'フェードイン', 'fade-out': 'フェードアウト',
  gradient: 'グラデーション', pulse: 'ゆるやかなパルス', wave: 'ウェーブ', blackout: '消灯'
};
export const storageKey = 'lightsync.studio.plan.v1';
export const limits = Object.freeze({ events: 20, songs: 50, cues: 300, totalCues: 10_000, beats: 2048 });
export const uid = () => globalThis.crypto?.randomUUID?.() ??
  `item-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
export const exampleCue = (beat = 0, effect = 'fade-in') => ({
  id: uid(), beat, length: 8, effect, color: '#8664df', secondary: '#42caae', level: 0.45, target: 'all'
});
export function newSong(name = '曲名未設定', demo = false) {
  return { id: uid(), name, bpm: 120, cues: demo
    ? [exampleCue(0), exampleCue(8, 'wave'), exampleCue(16, 'fade-out')]
    : [] };
}
export function newEvent(name = '新しい公演', demo = false) {
  const song = newSong(demo ? 'サンプル曲' : undefined, demo);
  return { id: uid(), name, songs: [song], activeSongId: song.id };
}
export function newPlan() {
  const event = newEvent('はじめてのライブ', true);
  return { version: 1, events: [event], activeEventId: event.id };
}
const validId = (x) => typeof x === 'string' && /^[\w-]{1,80}$/.test(x);
const validText = (x) => typeof x === 'string' && x.trim() && x.length <= 80;
export const validColor = (x) => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x);
const within = (x, lo, hi) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const quarter = (value) => Number.isInteger(value * 4);
const unique = (array) => new Set(array.map((item) => item.id)).size === array.length;
const assert = (valid, msg) => { if (!valid) throw new Error(msg); };
function readCue(cue) {
  assert(cue && validId(cue.id) && within(cue.beat, 0, limits.beats - 1) &&
    within(cue.length, 1, 128) && quarter(cue.beat) && quarter(cue.length) && cue.beat + cue.length <= limits.beats &&
    Object.hasOwn(effects, cue.effect) && validColor(cue.color) && validColor(cue.secondary) &&
    within(cue.level, 0, 1) && ['all', ...groups].includes(cue.target), '演出の時刻、色、または対象が不正です。');
  const { id, beat, length, effect, color, secondary, level, target } = cue;
  return { id, beat, length, effect, color, secondary, level, target };
}
function readSong(song) {
  assert(song && validId(song.id) && validText(song.name) && within(song.bpm, 40, 240) && Number.isInteger(song.bpm) &&
    Array.isArray(song.cues) && song.cues.length <= limits.cues, '曲の名前、BPM、または演出数が不正です。');
  const cues = song.cues.map(readCue);
  assert(unique(cues), '演出の識別子が重複しています。');
  return { id: song.id, name: song.name, bpm: song.bpm, cues };
}
function readEvent(event) {
  assert(event && validId(event.id) && validText(event.name) && Array.isArray(event.songs) &&
    event.songs.length >= 1 && event.songs.length <= limits.songs, '公演名または曲数が不正です。');
  const songs = event.songs.map(readSong);
  assert(unique(songs), '曲の識別子が重複しています。');
  return { id: event.id, name: event.name, songs, activeSongId: songs.find(({ id }) => id === event.activeSongId)?.id ?? songs[0].id };
}
export function readPlan(plan) {
  assert(plan?.version === 1 && Array.isArray(plan.events) && plan.events.length >= 1 &&
    plan.events.length <= limits.events, 'LightSync Studio v1 の公演ファイルを指定してください。');
  const events = plan.events.map(readEvent);
  assert(unique(events), '公演の識別子が重複しています。');
  assert(countCues({events}) <= limits.totalCues, '公演全体の演出数が上限を超えています。');
  return { version: 1, events, activeEventId: events.find(({ id }) => id === plan.activeEventId)?.id ?? events[0].id };
}
export const countCues = (plan) => plan.events.reduce((total, event) => total +
  event.songs.reduce((sum, song) => sum + song.cues.length, 0), 0);
export const beatSeconds = (bpm) => 60 / bpm;
export const endBeat = (song) => Math.max(0, ...song.cues.map((cue) => cue.beat + cue.length));
export const blackColor = () => 'rgb(0, 0, 0)';
export function previewColor(song, beat, group, reducedMotion = false) {
  const cue = song.cues.reduce((active, candidate) => {
    if (!(candidate.beat <= beat && candidate.beat + candidate.length > beat &&
      (candidate.target === 'all' || candidate.target === group))) return active;
    if (!active || candidate.beat > active.beat ||
      (candidate.beat === active.beat && !(candidate.target === 'all' && active.target === group))) return candidate;
    return active;
  }, null);
  if (!cue) return blackColor();
  const at = beat * beatSeconds(song.bpm) * 1000;
  const startMs = Math.round(cue.beat * beatSeconds(song.bpm) * 1000);
  const durationMs = Math.round((cue.beat + cue.length) * beatSeconds(song.bpm) * 1000) - startMs;
  return `rgb(${lightAt({ ...cue, durationMs }, at - startMs, group, reducedMotion).join(', ')})`;
}
export function compileSong(input) {
  const song = readSong(input);
  const ms = (beats) => Math.round(beats * beatSeconds(song.bpm) * 1000);
  return {
    version: 1, name: song.name, bpm: song.bpm, durationMs: ms(endBeat(song)),
    cues: song.cues.map(({ beat, length, effect, color, secondary, level, target }) => ({
      startMs: ms(beat), durationMs: ms(beat + length) - ms(beat), effect, color, secondary, level, target
    })).sort((a, b) => a.startMs - b.startMs)
  };
}

// The editor stores bounded snapshots, never a live show's state or credentials.
export class EditHistory {
  constructor(initial, limit = 24, maxChars = 4_000_000) {
    this.current = initial; this.past = []; this.future = [];
    this.limit = limit; this.maxChars = maxChars;
  }
  record(next) {
    if (next === this.current) return false;
    this.past.push(this.current); this.current = next; this.future = [];
    while (this.past.length > this.limit ||
      this.past.reduce((n, entry) => n + entry.length, 0) > this.maxChars) this.past.shift();
    return true;
  }
  // Navigation changes the active song, not its authored contents.
  navigate(next) { this.current = next; }
  undo() {
    if (!this.past.length) return null;
    this.future.push(this.current); this.current = this.past.pop(); return this.current;
  }
  redo() {
    if (!this.future.length) return null;
    this.past.push(this.current); this.current = this.future.pop(); return this.current;
  }
}

export function dragCueTiming(cue, deltaBeats, resize, snap = 0.25) {
  const quantize = n => Math.round(n / snap) * snap;
  if (!Number.isFinite(deltaBeats) || !Number.isFinite(snap) || snap <= 0) return { beat: cue.beat, length: cue.length };
  return resize
    ? { beat: cue.beat, length: Math.max(1, Math.min(128, limits.beats - cue.beat, quantize(cue.length + deltaBeats))) }
    : { beat: Math.max(0, Math.min(limits.beats - cue.length, limits.beats - 1, quantize(cue.beat + deltaBeats))), length: cue.length };
}


// Measure the maker's own beat intervals without silently changing the song.
// Three or more intervals, recent median to limit the influence of one uneven tap.
export class TapTempo {
  constructor() { this.reset(); }
  reset() { this.last = null; this.intervals = []; }
  tap(at) {
    if (!Number.isFinite(at)) return this.result();
    if (this.last === null || at <= this.last || at - this.last > 1500) {
      this.reset(); this.last = at; return this.result();
    }
    const interval = at - this.last;
    if (interval < 250) return this.result(); // Ignore a double click.
    this.last = at;
    this.intervals.push(interval);
    if (this.intervals.length > 5) this.intervals.shift();
    return this.result();
  }
  result() {
    const sorted = [...this.intervals].sort((a,b)=>a-b);
    const n = sorted.length;
    const median = n % 2 ? sorted[(n-1)/2] : (sorted[n/2-1]+sorted[n/2])/2;
    return { count: this.last === null ? 0 : n+1, bpm: n >= 3 ? Math.round(60000/median) : null };
  }
}
