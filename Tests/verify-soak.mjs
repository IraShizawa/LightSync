// A partial checkpoint cannot be mistaken for completion. Only inspect the final JSON.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const [path, expectedRevision, seconds="7200", clients="120"] = process.argv.slice(2);
assert.match(expectedRevision ?? "", /^[a-f0-9]{40}$/);
const duration = Number(seconds);
const audience = Number(clients);
assert.ok(Number.isSafeInteger(audience) && audience >= 100 && audience <= 1000);
assert.ok(Number.isSafeInteger(duration) && duration >= 5);
const result = JSON.parse(readFileSync(path, "utf8"));
assert.equal(result.mode, "scheduled");
assert.equal(result.scenario, "local-loopback-websocket-simulation");
assert.equal(result.revision, expectedRevision);
assert.equal(result.dirty, false);
assert.equal(result.audienceCount, audience);
assert.equal(result.studioCount, 1);
assert.equal(result.requestedExerciseSeconds, duration);
assert.ok(result.durations.cueExerciseMs >= duration * 1000);
assert.ok(result.samples.some(sample => sample.label.startsWith("cue-")));
assert.ok(result.samples.every(sample => sample.clientCount === audience &&
  [sample.arrivalSpreadMs,sample.commandToReceiptP95Ms,sample.commandToReceiptMaxMs].every(v => Number.isFinite(v) && v >= 0)));
assert.deepEqual(result.samples.slice(-3).map(sample => sample.label),
  ["manual-blackout", "relight-before-timeout", "blackout-after-disabling-heartbeat"]);
console.log(JSON.stringify({
  revision: result.revision, mode: result.mode, durationMs: result.durations.cueExerciseMs,
  audienceCount: result.audienceCount, cues: result.samples.length - 3,
  worstP95ReceiptMs: result.summary.worstCommandToReceiptP95Ms,
  worstSameCueReceiptSpreadMs: result.summary.worstArrivalSpreadMs,
  heartbeatStopToLastBlackoutReceiptMs: result.samples.at(-1).commandToReceiptMaxMs,
  scope: "Local simulated WebSocket receipt, not physical display timing",
}, null, 2));
