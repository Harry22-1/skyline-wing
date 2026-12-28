import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Extract and evaluate the exact shipped pure FlightLogic block from index.html
const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
const startMarker = '/* @FLIGHT_LOGIC_START */';
const endMarker = '/* @FLIGHT_LOGIC_END */';
const sIdx = html.indexOf(startMarker);
const eIdx = html.indexOf(endMarker);
assert.ok(sIdx !== -1 && eIdx > sIdx, 'Flight logic markers must exist in index.html');

const code = `
${html.slice(sIdx + startMarker.length, eIdx)}
module.exports = {
  VEHICLE_SPECS,
  FLIGHT_CONSTANTS,
  getVehicleSpec,
  clamp,
  damp,
  stepFlightKinematics,
  sanitizeNickname,
  updateLeaderboard,
  formatSpeedKmh,
  applyRingPickup,
  applyOrbPickup,
  checkSphereAABB,
  checkRingPass,
  checkHazardCollision,
  applyJoystickDeadzone,
};
`;

const sandbox: Record<string, unknown> = { module: { exports: {} }, Math };
vm.runInNewContext(code, sandbox);
const logic = (sandbox.module as { exports: Record<string, any> }).exports;

const makeFlight = (overrides: Record<string, unknown> = {}) => ({
  x: 0,
  y: 62,
  z: 158,
  yaw: 0,
  pitch: 0,
  bank: 0,
  speed: logic.FLIGHT_CONSTANTS.CRUISE_SPEED,
  boost: logic.FLIGHT_CONSTANTS.BOOST_MAX,
  boosting: false,
  ringSurgeTimer: 0,
  rings: 0,
  boundaryWarn: false,
  ...overrides,
});

test('spawn flight progresses forward down -Z harbor corridor safely with no input', () => {
  let state = makeFlight();
  for (let i = 0; i < 60; i++) {
    state = logic.stepFlightKinematics(state, { turn: 0, pitch: 0, boost: false }, 1 / 60);
  }
  assert.ok(state.z < 105, 'craft should move forward along -Z');
  assert.equal(Math.abs(state.x) < 0.01, true, 'craft should fly straight without steering');
  assert.ok(state.y > 55, 'craft should stay airborne safely');
  assert.equal(state.boundaryWarn, false);
});

test('boosting increases speed, drains boost meter, and regenerating restores it', () => {
  let state = makeFlight({ boost: 80 });
  for (let i = 0; i < 40; i++) {
    state = logic.stepFlightKinematics(state, { turn: 0, pitch: 0, boost: true }, 0.025);
  }
  assert.equal(state.boosting, true);
  assert.ok(state.speed > logic.FLIGHT_CONSTANTS.CRUISE_SPEED + 25, 'speed should rise during boost');
  assert.ok(state.boost < 80, 'boost meter should drain while boosting');

  const drained = state.boost;
  for (let i = 0; i < 20; i++) {
    state = logic.stepFlightKinematics(state, { turn: 0, pitch: 0, boost: false }, 0.025);
  }
  assert.equal(state.boosting, false);
  assert.ok(state.boost > drained, 'boost should trickle regenerate when released');
});

test('turn input banks and steers in the expected direction', () => {
  let right = makeFlight();
  for (let i = 0; i < 15; i++) {
    right = logic.stepFlightKinematics(right, { turn: 1, pitch: 0, boost: false }, 0.03);
  }
  assert.ok(right.x > 0, 'turning right moves toward +X');
  assert.ok(right.bank < 0, 'turning right banks right wing down (negative roll)');

  let left = makeFlight();
  for (let i = 0; i < 15; i++) {
    left = logic.stepFlightKinematics(left, { turn: -1, pitch: 0, boost: false }, 0.03);
  }
  assert.ok(left.x < 0, 'turning left moves toward -X');
  assert.ok(left.bank > 0, 'turning left banks left wing down (positive roll)');
});

test('soft world boundary warns and steers back toward center', () => {
  const outside = makeFlight({ x: 1210, z: 0, yaw: 0 });
  const next = logic.stepFlightKinematics(outside, { turn: 0, pitch: 0, boost: false }, 0.04);
  assert.equal(next.boundaryWarn, true);
  assert.ok(next.yaw > 0, 'craft at +X facing -Z should steer left (+yaw) back toward origin');
});

test('vehicle specs differentiate Speed Jet, Hoverbike, and Sci-Fi UFO', () => {
  const jet = logic.getVehicleSpec('plane');
  const bike = logic.getVehicleSpec('hoverbike');
  const ufo = logic.getVehicleSpec('ufo');

  assert.ok(jet.cruiseSpeed > bike.cruiseSpeed && jet.cruiseSpeed > ufo.cruiseSpeed, 'Speed Jet should be fastest');
  assert.ok(bike.turnRate > ufo.turnRate && bike.turnRate > jet.turnRate, 'Hoverbike should turn sharpest');
  assert.ok(ufo.boostRegen > bike.boostRegen && ufo.boostRegen > jet.boostRegen, 'UFO should regenerate boost fastest');
  assert.ok(ufo.maxBank < jet.maxBank && ufo.maxBank < bike.maxBank, 'UFO should glide with gentler bank angle');

  const ufoState = makeFlight({ craftType: 'ufo', boost: 50 });
  const stepped = logic.stepFlightKinematics(ufoState, { turn: 1, pitch: 0, boost: false }, 0.04);
  assert.equal(stepped.craftType, 'ufo');
  assert.ok(stepped.boost > 50 + 0.5, 'UFO boost regen uses its higher spec rate');
});

test('sanitizeNickname trims, collapses spaces, caps length, and defaults to Pilot', () => {
  assert.equal(logic.sanitizeNickname('   '), 'Pilot');
  assert.equal(logic.sanitizeNickname('  Ace   Sky   '), 'Ace Sky');
  assert.equal(logic.sanitizeNickname('VeryLongNicknameBeyondLimit').length, 16);
});

test('updateLeaderboard sorts descending, updates matching run id, and caps at Top 5', () => {
  const seed = [
    { id: '1', name: 'A', score: 160, craft: 'Jet' },
    { id: '2', name: 'B', score: 110, craft: 'Bike' },
    { id: '3', name: 'C', score: 70, craft: 'UFO' },
    { id: '4', name: 'D', score: 40, craft: 'Jet' },
    { id: '5', name: 'E', score: 20, craft: 'Jet' },
  ];
  const withNew = logic.updateLeaderboard(seed, { id: 'run-1', name: 'Pilot', score: 130, craft: 'ufo' }, 5);
  assert.equal(withNew.length, 5);
  assert.equal(withNew[0].score, 160);
  assert.equal(withNew[1].score, 130);
  assert.equal(withNew[1].craft, 'UFO');

  const renamed = logic.updateLeaderboard(withNew, { id: 'run-1', name: 'NovaAce', score: 130, craft: 'ufo' }, 5);
  assert.equal(renamed.length, 5);
  assert.equal(renamed[1].name, 'NovaAce');
  assert.equal(renamed.filter((e: any) => e.id === 'run-1').length, 1);
});

test('ring pickup awards +10 points (+5 streak bonus at 3+), refills boost, and activates surge', () => {
  const r1 = logic.applyRingPickup({ score: 0, rings: 0, streak: 0 }, 40);
  assert.equal(r1.score, 10);
  assert.equal(r1.rings, 1);
  assert.equal(r1.boost, 80);
  assert.equal(r1.ringSurgeTimer, logic.FLIGHT_CONSTANTS.RING_SURGE_DURATION);

  const r3 = logic.applyRingPickup({ score: 20, rings: 2, streak: 2 }, 90);
  assert.equal(r3.score, 35, '3rd consecutive ring gives +15 (10 + 5 streak bonus)');
  assert.equal(r3.boost, 100, 'boost caps at 100');
});

test('orb pickup awards +2 points and refills +16 boost energy', () => {
  const res = logic.applyOrbPickup({ score: 10, orbs: 0 }, 50);
  assert.equal(res.score, 12);
  assert.equal(res.orbs, 1);
  assert.equal(res.boost, 66);
});

test('collision detection detects water plunge and skyscraper hit accurately', () => {
  const boxes = [{ minX: -10, maxX: 10, minY: 0, maxY: 60, minZ: -10, maxZ: 10, reason: 'You clipped a skyscraper' }];
  assert.equal(logic.checkHazardCollision(0, 0.5, 50, 2.1, boxes, 0).hit, true);
  assert.equal(logic.checkHazardCollision(0, 30, 0, 2.1, boxes, 0).hit, true);
  assert.equal(logic.checkHazardCollision(0, 80, 0, 2.1, boxes, 0).hit, false);
});

test('ring pass detection catches fast-moving craft via midpoint check', () => {
  const ring = { x: 0, y: 60, z: 0, radius: 10.5 };
  assert.equal(logic.checkRingPass(0, 60, 8, 0, 60, -8, ring), true);
  assert.equal(logic.checkRingPass(30, 60, 8, 30, 60, -8, ring), false);
});

test('joystick deadzone zeroes tiny jitter and preserves smooth full-range magnitude', () => {
  const dz = logic.applyJoystickDeadzone(0.05, 0.05, 0.14);
  assert.equal(dz.x, 0);
  assert.equal(dz.y, 0);
  const full = logic.applyJoystickDeadzone(1, 0, 0.14);
  assert.ok(Math.abs(full.x - 1) < 0.001 && Math.abs(full.y) < 0.001);
});

test('speed formatting converts m/s to integer km/h', () => {
  assert.equal(logic.formatSpeedKmh(58), 209);
  assert.equal(logic.formatSpeedKmh(100), 360);
});
