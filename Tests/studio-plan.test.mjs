import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newPlan, newSong, exampleCue, readPlan, endBeat, compileSong, previewColor, blackColor, EditHistory, dragCueTiming, TapTempo
} from '../Server/public/show-plan.js';

test('studio plan round-trips through JSON and strips unknown fields', () => {
  const plan = newPlan();
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(plan))), plan);
  plan.untrustedField = 'not persisted';
  plan.events[0].songs[0].cues[0].untrustedField = 'not persisted';
  assert.equal('untrustedField' in readPlan(plan), false);
  assert.equal('untrustedField' in readPlan(plan).events[0].songs[0].cues[0], false);
  plan.activeEventId = 'unknown';
  plan.events[0].activeSongId = 'unknown';
  assert.equal(readPlan(plan).activeEventId, plan.events[0].id);
  assert.equal(readPlan(plan).events[0].activeSongId, plan.events[0].songs[0].id);
});

test('bad effect, range, BPM, or duplicate ID cannot be imported', () => {
  for (const change of [
    (event) => { event.songs[0].cues[0].effect = 'constructor'; },
    (event) => { event.songs[0].cues[0].target = 'Z'; },
    (event) => { event.songs[0].cues[0].beat = -1; },
    (event) => { event.songs[0].cues[0].length = 0.1; },
    (event) => { event.songs[0].cues[0].color = 'not a color'; },
    (event) => { event.songs[0].cues[0].level = Infinity; },
    (event) => { event.songs[0].bpm = 240.1; },
    (event) => { event.songs[0].cues[1].id = event.songs[0].cues[0].id; },
  ]) {
    const plan = newPlan();
    change(plan.events[0]);
    assert.throws(() => readPlan(plan));
  }
});

test('song compilation sorts cues and keeps adjacent rounded endpoints aligned', () => {
  const song = newSong('イントロ');
  song.bpm = 173;
  song.cues = [exampleCue(4.25, 'gradient'), {...exampleCue(0), length: 4.25}];
  const out = compileSong(song);
  assert.equal(endBeat(song), 12.25);
  assert.equal(out.durationMs, Math.round(12.25 * 60_000 / 173));
  assert.equal(out.cues[0].durationMs, out.cues[1].startMs);
  assert.equal(out.cues[1].startMs + out.cues[1].durationMs, out.durationMs);
  assert.equal(out.cues[1].effect, 'gradient');
});

test('preview gives targeted cues priority on ties and blacks out off-range', () => {
  const song = newSong();
  const all = {...exampleCue(0, 'solid'), color: '#ff0000'};
  const b = {...exampleCue(0, 'solid'), color: '#0000ff', target: 'B'};
  song.cues = [b, all];
  assert.match(previewColor(song, 4, 'A'), /^rgb\(\d+, 0, 0\)$/);
  assert.match(previewColor(song, 4, 'B'), /^rgb\(0, 0, \d+\)$/);
  assert.equal(previewColor(song, 8, 'B'), blackColor());
  song.cues.push(exampleCue(3, 'blackout'));
  assert.equal(previewColor(song, 4, 'B'), blackColor());
});


test('authored edits can be undone and redone with bounded independent history', () => {
  const history = new EditHistory('a', 2, 100);
  assert.equal(history.undo(), null);
  history.record('b'); history.record('c'); history.record('d');
  assert.equal(history.undo(), 'c');
  assert.equal(history.undo(), 'b');
  assert.equal(history.undo(), null);
  assert.equal(history.redo(), 'c');
  history.record('e');
  assert.equal(history.redo(), null);
  history.navigate('e:next song');
  assert.equal(history.undo(), 'c');
});

test('direct manipulation snaps to quarter beats and caps at song boundaries', () => {
  const cue = {...exampleCue(8), length:8};
  assert.deepEqual(dragCueTiming(cue, 2.13, false), {beat:10.25,length:8});
  assert.deepEqual(dragCueTiming(cue, -100, false), {beat:0,length:8});
  assert.deepEqual(dragCueTiming(cue, 9999, false), {beat:2040,length:8});
  assert.deepEqual(dragCueTiming(cue, -100, true), {beat:8,length:1});
  assert.deepEqual(dragCueTiming(cue, 2.13, true), {beat:8,length:10.25});
  assert.deepEqual(dragCueTiming({beat:2045,length:2}, 10, true), {beat:2045,length:3});
});


test('tap tempo requires four actual taps, rejects double taps, and uses recent median', () => {
  const tempo = new TapTempo();
  assert.deepEqual(tempo.tap(100), { count:1, bpm:null });
  tempo.tap(130); // ignored accidental double-click
  tempo.tap(600);
  tempo.tap(1100);
  assert.equal(tempo.result().bpm, null);
  assert.deepEqual(tempo.tap(1670), { count:4, bpm:120 });
  tempo.tap(2170);
  tempo.tap(2670);
  tempo.tap(3170);
  tempo.tap(3670);
  assert.deepEqual(tempo.result(), { count:6, bpm:120 });
  assert.deepEqual(tempo.tap(6000), { count:1, bpm:null });
  tempo.reset();
  assert.deepEqual(tempo.result(), { count:0, bpm:null });
  [0,250,500,750].forEach(t => tempo.tap(t));
  assert.equal(tempo.result().bpm, 240);
  tempo.reset();
  [0,1500,3000,4500].forEach(t => tempo.tap(t));
  assert.equal(tempo.result().bpm, 40);
});

test('shared native playback fixture matches the browser timing and server acceptance', async () => {
  const { readFile } = await import('node:fs/promises');
  const { normalizeProgram } = await import('../Server/public/live-engine.js');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/studio-plan-cross-platform.json', import.meta.url), 'utf8'));
  const songs = readPlan(fixture.plan).events[0].songs;
  assert.deepEqual(songs.map(song => {
    const program = compileSong(song);
    return normalizeProgram(program) ? program : null;
  }), fixture.expected);
  for (const [name, invalid] of Object.entries(fixture.invalidPlans)) {
    assert.throws(() => readPlan(invalid), undefined, name);
  }
});
