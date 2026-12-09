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
