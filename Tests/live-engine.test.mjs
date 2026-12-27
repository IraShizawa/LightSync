import test from "node:test";
import assert from "node:assert/strict";
import { lightAt, normalizeProgram } from "../Server/public/live-engine.js";
const cue = { startMs:0, durationMs:2000, effect:"solid", level:1, color:"#ffffff", secondary:"#12ffff", target:"A" };
const program = cues => ({version:1, durationMs:4000, cues});

test("safe programs allow parallel sections but reject per-section overlap, rapid cues and invalid input", () => {
  assert.ok(normalizeProgram(program([cue, {...cue, target:"B"}])));
  for (const invalid of [
    [cue, {...cue, target:"all"}], [{...cue, durationMs:1599}], [{...cue, startMs:2500}],
    [{...cue, color:"#fff"}], [{...cue, level:1.01}], [{...cue, effect:"strobe"}],
    [{...cue, startMs:NaN}], [null, cue]
  ]) assert.equal(normalizeProgram(program(invalid)), null);
});

test("effects stay dim, start and end dark, and a wave is delayed by group", () => {
  for (const effect of ["solid","fade-in","fade-out","gradient","pulse","wave","blackout"]) {
    const item = {...cue,effect};
    assert.deepEqual(lightAt(item, 0, "A"), [0,0,0]);
    assert.deepEqual(lightAt(item, 2000, "A"), [0,0,0]);
    assert.ok(lightAt(item, 1000, "A").every(value => value >= 0 && value <= 166));
  }
  assert.ok(lightAt({...cue,effect:"wave"}, 150, "A")[0] > 0);
  assert.deepEqual(lightAt({...cue,effect:"wave"}, 150, "C"), [0,0,0]);
  assert.deepEqual(lightAt({...cue,effect:"wave"}, 150, "A", true), lightAt({...cue,effect:"wave"}, 150, "C", true));
});
