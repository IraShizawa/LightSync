import test from "node:test";
import assert from "node:assert/strict";
import { Show } from "../Server/session.ts";
test("stop blacks out immediately and limits rapid relighting", () => {
  const show = new Show();
  assert.ok(show.cue("purple", 100));
  show.stop(200);
  assert.equal(show.cue("mint", 210), false);
  assert.equal(show.light, "off");
  assert.ok(show.cue("mint", 1400));
});

test("Studio's scheduled start availability matches the enforced safety interval", () => {
  const show = new Show();
  assert.equal(show.readyAt(), 0);
  assert.ok(show.manual("#ffffff", 0.25, 100));
  assert.equal(show.readyAt(), 1700);
  show.emergency(200);
  assert.equal(show.mode, "blackout");
  assert.equal(show.manual("#ffffff", 0.25, 1900), false);
  show.arm(2000);
  assert.equal(show.readyAt(), 3600);
  assert.equal(show.manual("#abcdef", 0.25, 3599), false);
  assert.ok(show.manual("#abcdef", 0.25, 3600));
});
