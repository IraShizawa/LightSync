import { normalizeProgram, MIN_CUE_MS } from './live-engine.js';
import {
  groups, effects, limits, storageKey, newPlan, newEvent, newSong, exampleCue,
  readPlan, endBeat, beatSeconds, previewColor, blackColor, compileSong, countCues, EditHistory, dragCueTiming, TapTempo
} from './show-plan.js';

const $ = (id) => document.getElementById(id);
const element = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};
let plan;
try {
  const stored = localStorage.getItem(storageKey);
  plan = stored ? readPlan(JSON.parse(stored)) : newPlan();
} catch {
  plan = newPlan();
  report('保存した公演を開けなかったため、サンプルを表示しています。書き出しボタンから現在の公演を保存できます。');
}
const history = new EditHistory(JSON.stringify(plan));
const tempo = new TapTempo();
let selectedCueId = null;
let beat = 0;
let anchor = 0;
let playing = false;
let replay = null; // Local, selected-cue-only playback; never used by the live socket.
let energized = false;
let frame;
let playhead;
const width = 28;
const event = () => plan.events.find((item) => item.id === plan.activeEventId);
const song = () => event().songs.find((item) => item.id === event().activeSongId);
const cue = () => song().cues.find((item) => item.id === selectedCueId);
export const currentSelection = () => ({ eventName: event().name, song: compileSong(song()) });
export function songPosition() {
  const { songs, activeSongId } = event();
  return { index: songs.findIndex(item => item.id === activeSongId), total: songs.length };
}
export function selectRelativeSong(delta) {
  const { songs } = event();
  const { index } = songPosition();
  if (delta !== -1 && delta !== 1) return;
  const item = songs[index + delta];
  if (!item) return;
  event().activeSongId = item.id;
  resetSelection(); report(); save(false); render();
}
function emitSelection() {
  document.dispatchEvent(new CustomEvent('lightsync:selection', { detail: currentSelection() }));
}
function setStatus(text) {
  const status = $('save-status');
  if (status.textContent !== text) status.textContent = text;
}
function historyButtons() {
  $('undo').disabled = !history.past.length;
  $('redo').disabled = !history.future.length;
}
function save(record = true) {
  const snapshot = JSON.stringify(plan);
  if (record) history.record(snapshot); else history.navigate(snapshot);
  historyButtons();
  try { localStorage.setItem(storageKey, snapshot); setStatus('このブラウザに保存済み'); }
  catch { setStatus('保存できません。ファイルに書き出してください'); }
  emitSelection();
}
function report(message = '') {
  $('error').textContent = message;
  $('error').hidden = !message;
}
function resetSelection() {
  selectedCueId = null;
  tempo.reset(); renderTempo();
  blackout();
}
function refocus(selector) {
  document.querySelector(selector)?.focus();
}
function button(text, listener) {
  const btn = element('button', '', text);
  btn.type = 'button'; btn.addEventListener('click', listener);
  return btn;
}
function render() {
  const current = event();
  const currentSong = song();
  const eventSelect = $('event-select');
  eventSelect.replaceChildren(...plan.events.map((ev) => {
    const option = element('option', '', ev.name); option.value = ev.id; return option;
  }));
  eventSelect.value = current.id;
  $('event-name').value = current.name;
  const position = current.songs.indexOf(currentSong);
  $('song-list').replaceChildren(...current.songs.map((item, index) => {
    const li = element('li');
    const btn = button(`${index + 1}. ${item.name}`, () => {
      if (item.id === currentSong.id) return;
      current.activeSongId = item.id;
      resetSelection(); report(); save(false); render();
      refocus(`[data-song="${item.id}"]`);
    });
    btn.dataset.song = item.id;
    btn.setAttribute('aria-pressed', String(item.id === currentSong.id));
    li.append(btn); return li;
  }));
  $('song-name').value = currentSong.name;
  $('bpm').value = currentSong.bpm;
  $('tempo-note').textContent = `1拍 = ${beatSeconds(currentSong.bpm).toFixed(2)}秒。4拍で1小節（4拍子）。`;
  const program = compileSong(currentSong);
  const check = $('plan-check');
  const valid = Boolean(normalizeProgram(program));
  check.dataset.state = valid ? 'ready' : 'edit';
  check.textContent = valid ? '✓ 本番配信の条件を満たしています（編集内容は自動配信されません）' : !program.cues.length ? '最初の演出を追加して、客席プレビューで試そう。' : program.cues.some(item => item.durationMs < MIN_CUE_MS) ? '1.6秒未満の演出があります。長さを伸ばしてください。' : '重なる演出か曲の長さを確認してください。プレビューはできますが、本番配信はできません。';
  $('timeline-summary').textContent = `${currentSong.cues.length} 個の演出 · ${(endBeat(currentSong)*beatSeconds(currentSong.bpm)).toFixed(1)} 秒 · ${currentSong.bpm} BPM`;
  $('remove-event').disabled = plan.events.length < 2;
  $('new-event').disabled = plan.events.length >= limits.events;
  $('remove-song').disabled = current.songs.length < 2;
  $('new-song').disabled = current.songs.length >= limits.songs;
  $('move-up').disabled = position === 0;
  $('move-down').disabled = position >= current.songs.length - 1;
  $('new-cue').disabled = currentSong.cues.length >= limits.cues;
  const canPreview = endBeat(currentSong) > 0;
  $('play').disabled = !canPreview;
  $('stop').disabled = !canPreview;
  $('seek').disabled = !canPreview;
  $('seek').max = endBeat(currentSong);
  renderTrack();
  renderCue();
  updatePreview();
}
function renderTrack() {
  const track = $('track');
  const currentSong = song();
  const lastBeat = Math.max(16, Math.ceil(endBeat(currentSong) / 4) * 4 + 4);
  track.style.setProperty('--beat-width', `${width}px`);
  const scale = element('div', 'scale');
  for (let n = 0; n < lastBeat; n += 4) {
    const tick = element('span', '', `小節 ${n/4+1}\n${n}拍`); tick.style.width = `${width * 4}px`; scale.append(tick);
  }
  scale.addEventListener('click', e => {
    const x = e.clientX - scale.getBoundingClientRect().left - parseFloat(getComputedStyle(scale).paddingLeft);
    setPreviewBeat(Math.max(0, Math.min(endBeat(song()), x / width)));
  });
  const laneNodes = ['all', ...groups].map((target) => {
    const label = target === 'all' ? '全体' : target;
    const lane = element('div', 'lane');
    lane.style.width = `${lastBeat * width}px`;
    lane.append(element('span', 'lane-name', label));
    const ends = [];
    const sorted = currentSong.cues.filter((c) => c.target === target).sort((a, b) => a.beat - b.beat);
    for (const c of sorted) {
      const row = ends.findIndex((end) => end <= c.beat);
      const layer = row < 0 ? ends.length : row;
      ends[layer] = c.beat + c.length;
      const btn = button(effects[c.effect], () => {
        selectedCueId = c.id;
        previewSelection();
        renderCue();
        for (const item of track.querySelectorAll('[data-cue]')) {
          item.setAttribute('aria-pressed', String(item.dataset.cue === c.id));
        }
      });
      btn.className = 'cue';
      btn.dataset.cue = c.id;
      btn.style.setProperty('--cue-tint', c.effect === 'blackout' ? '#77788a' : c.color);
      enableCueDrag(btn, c);
      btn.style.left = `${c.beat * width}px`;
      btn.style.width = `${c.length * width}px`;
      btn.style.top = `${4 + 47 * layer}px`;
      btn.title = `${label} · ${c.beat} 拍から ${c.length} 拍 · ${effects[c.effect]}`;
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-pressed', String(c.id === selectedCueId));
      lane.append(btn);
    }
    lane.style.minHeight = `${Math.max(1, ends.length) * 47 + 2}px`;
    return lane;
  });
  playhead = element('div', 'playhead');
  playhead.setAttribute('aria-hidden', 'true');
  track.replaceChildren(scale, ...laneNodes, playhead);
}
function setPreviewBeat(at) {
  playing = false; replay = null; cancelAnimationFrame(frame);
  beat = at; energized = true; updatePreview();
}
function previewSelection() {
  if (cue()) setPreviewBeat(cue().beat + cue().length / 2);
}
function enableCueDrag(btn, item) {
  let drag;
  btn.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const box = btn.getBoundingClientRect();
    drag = { id:e.pointerId, x:e.clientX, resize:box.right-e.clientX < Math.min(13, box.width/3), moved:false };
    btn.setPointerCapture(e.pointerId);
  });
  btn.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const delta = e.clientX-drag.x;
    if (Math.abs(delta) < 4 && !drag.moved) return;
    drag.moved = true; btn.classList.add('dragging');
    const next = dragCueTiming(item, delta/width, drag.resize);
    btn.style.left = `${next.beat*width}px`; btn.style.width = `${next.length*width}px`;
  });
  function finish(e, canceled = false) {
    if (!drag || drag.id !== e.pointerId) return;
    const old = drag; drag = null;
    if (!old.moved) return;
    if (!canceled) Object.assign(item, dragCueTiming(item, (e.clientX-old.x)/width, old.resize));
    selectedCueId = item.id; previewSelection(); report(); save(!canceled); render();
    refocus(`[data-cue="${item.id}"]`);
  }
  btn.addEventListener('pointerup', e => finish(e));
  btn.addEventListener('pointercancel', e => finish(e, true));
}
const explanations = {
  solid:'同じ色を保つ。色・明るさ・長さの違いを試そう。',
  'fade-in':'暗い状態から少しずつ明るくする。曲の入りに使いやすい。',
  'fade-out':'明るさを少しずつ下げる。曲の終わりに使いやすい。',
  gradient:'始まりの色から終わりの色へ、時間とともに変化する。',
  pulse:'ゆっくり明るさを変えて呼吸するような光にする。',
  wave:'A・B・Cの点灯時刻を少しずらし、光が移動する感覚を作る。',
  blackout:'この時間の対象エリアを消灯する。'
};
function renderCue() {
  const item = cue();
  $('empty-cue').hidden = Boolean(item);
  $('cue-fields').hidden = !item;
  $('remove-cue').disabled = !item;
  $('cue-explanation').hidden = !item;
  $('cue-time').hidden = !item;
  $('replay-cue').disabled = !item;
  $('replay-summary').hidden = !item;
  if (!item) return;
  $('cue-explanation').textContent = explanations[item.effect];
  const seconds = beatSeconds(song().bpm);
  $('replay-summary').textContent = `${effects[item.effect]} · ${item.length}拍 = ${(item.length*seconds).toFixed(2)}秒`;
  $('color-label').textContent = item.effect === 'gradient' ? '始まりの色' : '色';
  $('secondary-field').hidden = item.effect !== 'gradient';
  $('cue-time').textContent = `小節 ${Math.floor(item.beat/4)+1} · ${(item.beat*seconds).toFixed(2)}秒から ${(item.length*seconds).toFixed(2)}秒間`;
  $('effect').value = item.effect;
  $('target').value = item.target;
  $('cue-beat').value = item.beat;
  $('cue-length').value = item.length;
  $('color').value = item.color;
  $('secondary').value = item.secondary;
  $('level').value = item.level;
  $('level-text').value = `${Math.round(item.level * 100)}%`;
  const isBlackout = item.effect === 'blackout';
  $('color').disabled = isBlackout;
  $('secondary').disabled = item.effect !== 'gradient';
  $('level').disabled = isBlackout;
}
function updatePreview() {
  const currentSong = song();
  beat = Math.min(beat, endBeat(currentSong));
  const at = beat * beatSeconds(currentSong.bpm);
  const min = Math.floor(at / 60);
  const seconds = Math.floor((at % 60) * 10) / 10;
  $('position').value = `${beat.toFixed(2)} 拍 · ${min}:${seconds.toFixed(1).padStart(4, '0')}`;
  $('seek').value = beat;
  $('play').textContent = playing && !replay ? '一時停止' : '曲を再生';
  $('replay-cue').textContent = playing && replay ? '選んだ演出を停止' : '選んだ演出を最初から試す';
  const previewSong = replay ? { ...currentSong, cues: [replay] } : currentSong;
  for (const group of groups) {
    const paint = energized ? previewColor(previewSong, beat, group, globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false) : blackColor();
    $('preview-' + group).style.backgroundColor = paint;
  }
  if (playhead) playhead.style.left = `calc(3.5rem + ${beat * width}px)`;
}
function tick(now) {
  if (!playing) return;
  beat = (now - anchor) / (beatSeconds(song().bpm) * 1000);
  const end = replay ? replay.beat + replay.length : endBeat(song());
  if (beat >= end) {
    beat = end; playing = false; replay = null; energized = false; updatePreview(); return;
  }
  updatePreview();
  frame = requestAnimationFrame(tick);
}
function blackout() {
  playing = false; replay = null; energized = false; beat = 0;
  cancelAnimationFrame(frame);
  updatePreview();
}
function renderTempo() {
  const {count, bpm} = tempo.result();
  $('tap-result').textContent = bpm !== null
    ? `測定値 約 ${bpm} BPM · 1拍 ${beatSeconds(bpm).toFixed(2)}秒`
    : count ? `${count}回 · あと${4-count}回` : 'まだ測っていません。';
  $('tap-apply').disabled = bpm === null;
  $('tap-reset').disabled = count === 0;
}
function applyTempo(bpm) {
  blackout();
  song().bpm = bpm;
  tempo.reset(); renderTempo();
  report(); save(); render(); previewSelection();
}
function setCueField(id, field, numeric = false) {
  const input = $(id);
  input.addEventListener('change', () => {
    const selected = cue();
    if (!selected) return;
    const previous = selected[field];
    selected[field] = numeric ? input.valueAsNumber : input.value;
    try {
      if (!input.checkValidity()) throw new Error('入力できる範囲の値を指定してください。');
      readPlan(plan);
    } catch (err) {
      selected[field] = previous; renderCue(); report(err.message); return;
    }
    report(); save(); render(); previewSelection();
  });
}
function addCues(items) {
  const current = song();
  if (current.cues.length + items.length > limits.cues || countCues(plan) + items.length > limits.totalCues || items.some((item) => item.beat + item.length > limits.beats)) {
    report('この曲にはこれ以上、演出を追加できません。拍数か演出数を減らしてください。'); return;
  }
  current.cues.push(...items);
  selectedCueId = items[0].id;
  report(); save(); render(); previewSelection();
  $('effect').focus();
}
function rename(input, item) {
  const value = input.value.trim();
  if (!value || value.length > 80) { input.value = item.name; report('名前を1〜80文字で入力してください。'); return; }
  item.name = value; report(); save(); render();
}
function moveSong(offset) {
  const list = event().songs;
  const index = list.indexOf(song());
  if (index + offset < 0 || index + offset >= list.length) return;
  [list[index], list[index + offset]] = [list[index + offset], list[index]];
  report(); save(); render();
  refocus(`[data-song="${song().id}"]`);
}

$('event-select').addEventListener('change', (e) => {
  plan.activeEventId = e.target.value; resetSelection(); report(); save(false); render();
});
$('event-name').addEventListener('change', (e) => rename(e.target, event()));
$('song-name').addEventListener('change', (e) => rename(e.target, song()));
$('new-event').addEventListener('click', () => {
  if (plan.events.length >= limits.events) return;
  const next = newEvent();
  plan.events.push(next); plan.activeEventId = next.id;
  resetSelection(); report(); save(); render(); $('event-name').focus(); $('event-name').select();
});
$('remove-event').addEventListener('click', () => {
  if (plan.events.length < 2 || !window.confirm(`「${event().name}」を削除しますか？`)) return;
  plan.events.splice(plan.events.indexOf(event()), 1);
  plan.activeEventId = plan.events[0].id;
  resetSelection(); report(); save(); render(); $('event-select').focus();
});
$('new-song').addEventListener('click', () => {
  const current = event();
  if (current.songs.length >= limits.songs) return;
  const next = newSong();
  current.songs.push(next); current.activeSongId = next.id;
  resetSelection(); report(); save(); render(); $('song-name').focus(); $('song-name').select();
});
$('remove-song').addEventListener('click', () => {
  const current = event();
  if (current.songs.length < 2 || !window.confirm(`「${song().name}」を削除しますか？`)) return;
  const index = current.songs.indexOf(song());
  current.songs.splice(index, 1);
  current.activeSongId = current.songs[Math.min(index, current.songs.length - 1)].id;
  resetSelection(); report(); save(); render(); refocus(`[data-song="${song().id}"]`);
});
$('move-up').addEventListener('click', () => moveSong(-1));
$('move-down').addEventListener('click', () => moveSong(1));
$('bpm').addEventListener('change', (e) => {
  if (!e.target.checkValidity()) { report('BPMは40〜240の整数で入力してください。'); e.target.value = song().bpm; return; }
  applyTempo(e.target.valueAsNumber);
});
$('tap-tempo').addEventListener('click', () => { tempo.tap(performance.now()); renderTempo(); });
$('tap-reset').addEventListener('click', () => { tempo.reset(); renderTempo(); });
$('tap-apply').addEventListener('click', () => {
  const bpm = tempo.result().bpm;
  if (bpm !== null) applyTempo(bpm);
});
for (const [value, name] of Object.entries(effects)) {
  const option = element('option', '', name); option.value = value; $('effect').append(option);
}
setCueField('effect', 'effect');
setCueField('target', 'target');
setCueField('cue-beat', 'beat', true);
setCueField('cue-length', 'length', true);
setCueField('color', 'color');
setCueField('secondary', 'secondary');
setCueField('level', 'level', true);
$('level').addEventListener('input', (e) => { $('level-text').value = `${Math.round(e.target.value * 100)}%`; });
$('new-cue').addEventListener('click', () => {
  addCues([exampleCue(endBeat(song()), 'solid')]);
});
$('insert-template').addEventListener('click', () => {
  const at = endBeat(song());
  switch ($('template').value) {
    case 'intro': addCues([exampleCue(at, 'fade-in'), exampleCue(at + 8, 'gradient')]); break;
    case 'chorus': addCues([exampleCue(at, 'wave'), exampleCue(at + 8, 'pulse')]); break;
    case 'outro': addCues([exampleCue(at, 'fade-out'), exampleCue(at + 8, 'blackout')]); break;
  }
});
$('remove-cue').addEventListener('click', () => {
  const selected = cue();
  if (!selected) return;
  const current = song();
  current.cues.splice(current.cues.indexOf(selected), 1);
  selectedCueId = null;
  blackout(); report(); save(); render(); $('new-cue').focus();
});
function restore(direction) {
  const snapshot = history[direction]();
  if (snapshot === null) return;
  const previousId = selectedCueId;
  plan = readPlan(JSON.parse(snapshot)); resetSelection();
  if (song().cues.some(item => item.id === previousId)) selectedCueId = previousId;
  report(); save(false); render(); previewSelection();
}
$('undo').addEventListener('click', () => restore('undo'));
$('redo').addEventListener('click', () => restore('redo'));
document.addEventListener('keydown', e => {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.target.closest('input,textarea,select,[contenteditable]')) return;
  e.preventDefault(); restore(e.shiftKey ? 'redo' : 'undo');
});
$('replay-cue').addEventListener('click', () => {
  const selected = cue();
  if (!selected) return;
  if (playing && replay) { blackout(); return; }
  cancelAnimationFrame(frame);
  replay = { ...selected };
  beat = replay.beat;
  anchor = performance.now() - beat * beatSeconds(song().bpm) * 1000;
  playing = true; energized = true; updatePreview();
  frame = requestAnimationFrame(tick);
});
$('play').addEventListener('click', () => {
  if (playing && !replay) {
    playing = false; cancelAnimationFrame(frame); updatePreview(); return;
  }
  if (!endBeat(song())) return;
  replay = null; cancelAnimationFrame(frame);
  if (beat >= endBeat(song())) beat = 0;
  anchor = performance.now() - beat * beatSeconds(song().bpm) * 1000;
  playing = true; energized = true;
  updatePreview();
  frame = requestAnimationFrame(tick);
});
$('stop').addEventListener('click', blackout);
$('seek').addEventListener('input', (e) => {
  if (replay) { playing = false; replay = null; cancelAnimationFrame(frame); }
  beat = e.target.valueAsNumber;
  energized = true;
  if (playing) anchor = performance.now() - beat * beatSeconds(song().bpm) * 1000;
  updatePreview();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) blackout();
});
$('export').addEventListener('click', () => {
  const file = new Blob([JSON.stringify(plan) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const link = element('a');
  link.href = url; link.download = 'lightsync-studio.json';
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});
$('import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async (e) => {
  const input = e.target;
  const file = input.files[0]; input.value = '';
  if (!file) return;
  try {
    if (file.size > 4_000_000) throw new Error('4 MB以内のLightSyncファイルを指定してください。');
    const imported = readPlan(JSON.parse(await file.text()));
    if (!window.confirm(`ファイル内の ${imported.events.length} 公演を読み込み、現在の公演一覧を置き換えますか？`)) return;
    plan = imported;
    resetSelection(); report(); save(); render();
  } catch (err) { report(err.message || 'ファイルを読み込めませんでした。'); }
});

render();
try {
  setStatus(localStorage.getItem(storageKey) ? 'このブラウザに保存済み' : '編集するとこのブラウザに保存');
} catch {
  setStatus('保存できません。ファイルに書き出してください');
}
emitSelection();
