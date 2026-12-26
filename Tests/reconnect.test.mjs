import test from "node:test";
import assert from "node:assert/strict";
import { AudienceReconnect } from "../Server/public/reconnect.js";

test("audience retry spread increases within bounds, resets only after a stable state stream", () => {
  for (const [random, expected] of [[0,[600,1200,2400,4800,4800]],[.5,[800,1600,3200,6400,6400]],[1,[1000,2000,4000,8000,8000]]]) {
    const policy = new AudienceReconnect();
    assert.deepEqual(expected.map(()=>policy.nextDelay(random)),expected);
    policy.received(0); policy.received(4999);
    assert.equal(policy.nextDelay(random),expected.at(-1));
    policy.received(6000); policy.received(11000);
    assert.equal(policy.nextDelay(random),expected[0]);
    policy.nextDelay(random); policy.reset();
    assert.equal(policy.nextDelay(random),expected[0]);
  }
  // A 120-client cohort using different random draws is spread across 400ms on its first retry.
  const delays=Array.from({length:120},(_,i)=>new AudienceReconnect().nextDelay(i/119));
  assert.equal(Math.min(...delays),600); assert.equal(Math.max(...delays),1000);
  assert.equal(new Set(delays).size,120);
});
