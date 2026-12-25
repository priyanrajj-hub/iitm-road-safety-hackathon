import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { haversineMeters, bearingDeg, isAheadWithinCone } from '../src/engine/geo.js';
import { BreakerWarningEngine, computeWarningDistanceMeters } from '../src/engine/breakerWarning.js';
import { CrashDetector } from '../src/engine/crashDetector.js';
import { buildErss112Payload, buildSmsText, OfflineOutbox } from '../src/engine/sosDispatcher.js';
import { buildFixList, fixListToCsv, fixListToGeoJson } from '../src/engine/fixListAggregator.js';
import { generateScenario } from '../src/engine/scenarios.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const corridor = JSON.parse(fs.readFileSync(path.join(rootDir, 'data', 'corridor_breakers.json'), 'utf8'));
const initialEvents = JSON.parse(fs.readFileSync(path.join(rootDir, 'data', 'initial_events.json'), 'utf8'));

test('geo haversine & heading cone suppress opposite-direction targets', () => {
  const d = haversineMeters(12.91360, 80.11306, 12.91450, 80.11354);
  assert.ok(d > 100 && d < 125, `expected ~112m, got ${d}`);
  const brg = bearingDeg(12.91450, 80.11354, 12.91360, 80.11306);
  assert.equal(isAheadWithinCone(12.91450, 80.11354, brg, 12.91360, 80.11306), true);
  assert.equal(isAheadWithinCone(12.91450, 80.11354, (brg + 180) % 360, 12.91360, 80.11306), false);
});

test('speed-adaptive warning distance increases smoothly with speed', () => {
  const dSlow = computeWarningDistanceMeters(30, 25);
  const dMed = computeWarningDistanceMeters(60, 25);
  const dFast = computeWarningDistanceMeters(100, 25);
  assert.ok(dSlow < dMed && dMed < dFast, `expected monotonic increase: ${dSlow}, ${dMed}, ${dFast}`);
  assert.ok(dFast <= 260);
});

test('breaker warning triggers once ahead of BRK-03 and respects cooldown', () => {
  const engine = new BreakerWarningEngine(corridor.breakers);
  const samples = generateScenario('breaker_crash_rollover', 2027);
  let triggers = 0;
  for (let i = 0; i < samples.length; i += 10) {
    const s = samples[i];
    const r = engine.evaluate({
      lat: s.lat, lon: s.lon, headingDeg: s.headingDeg, speedKmh: s.speedKmh, timestampMs: s.tMs, lang: 'hi',
    });
    if (r.triggered) {
      triggers += 1;
      assert.match(r.warning.prompt, /स्पीड ब्रेकर/);
    }
  }
  assert.equal(triggers, 1);
});

test('crash detector catches Ratlam-style breaker jump + rollover under 30s', () => {
  const d = new CrashDetector();
  const samples = generateScenario('breaker_crash_rollover', 2027);
  let dispatched = null;
  for (const s of samples) {
    const { events } = d.ingest(s);
    for (const ev of events) {
      if (ev.type === 'countdown_started') {
        d.toggleFlag('FIRE');
        d.toggleFlag('TRAPPED');
      }
      if (ev.type === 'sos_dispatched') dispatched = ev.report;
    }
  }
  assert.ok(dispatched, 'expected SOS dispatch');
  assert.equal(dispatched.rollover, true);
  assert.deepEqual(dispatched.flags.sort(), ['FIRE', 'TRAPPED']);
  assert.ok(dispatched.detectionToDispatchSec < 15, `latency ${dispatched.detectionToDispatchSec}s too high`);
});

test('cancel countdown aborts SOS dispatch cleanly', () => {
  const d = new CrashDetector();
  const samples = generateScenario('frontal_collision', 2027);
  let cancelled = false;
  let dispatched = false;
  for (const s of samples) {
    const { events } = d.ingest(s);
    for (const ev of events) {
      if (ev.type === 'countdown_started') cancelled = d.cancelCountdown();
      if (ev.type === 'sos_dispatched') dispatched = true;
    }
  }
  assert.equal(cancelled, true);
  assert.equal(dispatched, false);
});

test('false-positive guards reject pothole, hard brake, and phone drop', () => {
  for (const id of ['deep_pothole', 'hard_brake', 'phone_drop_in_car', 'normal_cruise', 'harsh_breaker_fast_jolt']) {
    const d = new CrashDetector();
    const samples = generateScenario(id, 2027);
    let sos = false;
    for (const s of samples) {
      const { events } = d.ingest(s);
      if (events.some((e) => e.type === 'sos_dispatched')) sos = true;
    }
    assert.equal(sos, false, `scenario ${id} should not dispatch SOS`);
  }
});

test('harsh breaker hit logs non-crash jolt for Authority Fix-List', () => {
  const d = new CrashDetector();
  const samples = generateScenario('harsh_breaker_fast_jolt', 2027);
  let jolts = 0;
  for (const s of samples) {
    const { events } = d.ingest(s);
    jolts += events.filter((e) => e.type === 'harsh_jolt').length;
  }
  assert.ok(jolts >= 1, 'expected at least 1 harsh_jolt logged');
});

test('SMS fallback stays within single GSM-7 segment (<=160 chars) & offline queue flushes', () => {
  const sms = buildSmsText({
    lat: 12.88521,
    lon: 80.09809,
    peakG: 8.42,
    rollover: true,
    tiltDeg: 115,
    speedBeforeKmh: 92,
    flags: ['FIRE', 'TRAPPED', 'MULTIPLE_VICTIMS'],
    crashId: 'CB-5350',
  });
  assert.ok(sms.length <= 160, `SMS too long: ${sms.length}`);
  assert.match(sms, /FIRE,TRAPPED,2\+OCC/);

  const payload = buildErss112Payload({
    crashId: 'CB-5350',
    timestampIso: new Date().toISOString(),
    lat: 12.88521,
    lon: 80.09809,
    peakG: 8.42,
    rollover: true,
    tiltDeg: 115,
    speedBeforeKmh: 92,
    flags: ['FIRE', 'TRAPPED'],
    contacts: [{ name: 'Family', phone: '+919000000001' }],
    networkMode: 'offline',
  });
  const outbox = new OfflineOutbox();
  const queued = outbox.enqueue(payload, false);
  assert.equal(queued.status, 'QUEUED_SMS_PENDING');
  const flushed = outbox.flush({ dataAvailable: false, smsAvailable: true });
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].status, 'DELIVERED_SMS');
});

test('fix-list aggregator clusters nearby events and exports CSV & GeoJSON', () => {
  const list = buildFixList(initialEvents.events, corridor.breakers);
  assert.ok(list.length >= 4);
  assert.equal(list[0].mappedBreakerId, 'BRK-03');
  assert.ok(list[0].priorityScore > list[list.length - 1].priorityScore);
  const csv = fixListToCsv(list);
  assert.ok(csv.startsWith('cluster_id,priority_band'));
  const geo = fixListToGeoJson(list);
  assert.equal(geo.type, 'FeatureCollection');
  assert.equal(geo.features.length, list.length);
});
