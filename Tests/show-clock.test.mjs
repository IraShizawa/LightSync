import test from 'node:test';
import assert from 'node:assert/strict';
import { ShowClock } from '../Server/public/show-clock.js';
const epoch = 1700000000000;

test('aligns independent browser clocks under balanced LAN delays; high-delay samples do not replace the good sample', () => {
  for (const offset of [-9000, 0, 70000]) {
    const c = new ShowClock();
    c.addSample(12000 + offset, 12016 + offset, epoch + 12008);
    c.addSample(12100 + offset, 12600 + offset, epoch + 12110);
    assert.equal(c.estimate(13000 + offset, epoch + 12925, 13000 + offset), epoch + 13000);
  }
});

test('holds phase when a large correction would otherwise jump and eventually converges', () => {
  const c = new ShowClock();
  c.addSample(100, 120, epoch + 110);
  assert.equal(c.estimate(150, epoch + 140, 150), epoch + 150);
  c.addSample(160, 162, epoch + 81);
  assert.equal(c.estimate(170, epoch + 80, 170), epoch + 168.4);
  assert.equal(c.estimate(170, epoch + 80, 170), epoch + 168.4);
  assert.equal(c.estimate(1170, epoch + 1080, 1170), epoch + 1090);
});

test('supports late join before calibration and drops invalid samples', () => {
  const c = new ShowClock();
  assert.equal(c.addSample(130, 120, epoch), false);
  assert.equal(c.addSample(130, 5000, epoch), false);
  assert.equal(c.addSample(130, 140, NaN), false);
  assert.equal(c.estimate(200, epoch, 170), epoch + 30);
  assert.equal(c.estimate(250, epoch + 1, 240), epoch + 76);
});
