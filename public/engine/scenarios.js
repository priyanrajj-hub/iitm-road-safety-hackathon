// Deterministic 50 Hz physics-modeled IMU + GPS scenario corpus.
// Used identically by the browser Evaluator Deck and `eval/benchmark.js`.
//
// HONESTY NOTE: These are physics-modeled synthetic traces (gravity + road
// vibration + braking/impact/rollover kinematics + Gaussian sensor noise),
// NOT recorded physical vehicle crash tests.

import { G0 } from './crashDetector.js';
import { offsetLatLon } from './geo.js';

export const SAMPLE_RATE_HZ = 50;
export const DT_MS = 1000 / SAMPLE_RATE_HZ;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand, std = 1) {
  const u1 = Math.max(1e-7, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * std;
}

function makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, noiseG = 0.06) {
  const pos = offsetLatLon(startLat, startLon, headingDeg, distM);
  return {
    tMs,
    ax: gaussian(rand, noiseG * G0),
    ay: gaussian(rand, noiseG * G0),
    az: G0 + gaussian(rand, noiseG * G0),
    gx: gaussian(rand, 1.2),
    gy: gaussian(rand, 1.2),
    gz: gaussian(rand, 1.0),
    speedKmh: Math.max(0, speedKmh),
    lat: pos.lat,
    lon: pos.lon,
    headingDeg,
  };
}

function rotateGravityForRoll(rollRad, pitchRad) {
  // Body-frame gravity vector for roll around forward (y) and pitch around lateral (x)
  const gx = G0 * Math.sin(rollRad) * Math.cos(pitchRad);
  const gy = -G0 * Math.sin(pitchRad);
  const gz = G0 * Math.cos(rollRad) * Math.cos(pitchRad);
  return { gx, gy, gz };
}

/**
 * Generates a full 50 Hz labeled scenario trace.
 * Each scenario includes `expectCrash`, `expectWarning`, `category`,
 * `networkAvailable`, `recommendedFlags`, and honest `description`.
 */
export const SCENARIO_CATALOG = [
  {
    id: 'breaker_crash_rollover',
    title: 'Breaker Jump → Divider Impact → Rollover (Ratlam-like)',
    category: 'true_crash',
    expectCrash: true,
    expectWarning: true,
    networkAvailable: true,
    defaultFlags: ['FIRE', 'TRAPPED'],
    description: 'Car at 92 km/h approaches unmarked harsh breaker (BRK-03), jolts airborne, hits divider at ~8.4 g, rolls 115°, stops.',
  },
  {
    id: 'highway_pole_fire',
    title: 'Overbridge Divider & Pole Crash (Muzaffarnagar-like)',
    category: 'true_crash',
    expectCrash: true,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: ['FIRE', 'TRAPPED', 'MULTIPLE_VICTIMS'],
    description: 'High-speed car at 104 km/h slams divider + pole (~11.2 g), overturns 165° onto opposite lane, comes to rest.',
  },
  {
    id: 'frontal_collision',
    title: 'High-Speed Frontal Collision (No Rollover)',
    category: 'true_crash',
    expectCrash: true,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: ['MEDICAL'],
    description: 'Vehicle at 78 km/h stops violently in ~240 ms (~7.8 g longitudinal pulse), stays upright at rest.',
  },
  {
    id: 'tbone_side_impact',
    title: 'Rural Junction T-Bone Side Impact',
    category: 'true_crash',
    expectCrash: true,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: ['TRAPPED'],
    description: 'Car at 56 km/h hit laterally (~6.1 g lateral spike + 22° yaw spin), decelerates abruptly to 4 km/h.',
  },
  {
    id: 'low_speed_rollover',
    title: 'Embankment Slide & Rollover (No Big Peak G)',
    category: 'true_crash',
    expectCrash: true,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: ['TRAPPED'],
    description: 'Car at 46 km/h slides off shoulder (~2.8 g) and rolls 95° onto side; gyro+tilt catches it.',
  },
  {
    id: 'crash_zero_data_tunnel',
    title: 'Severe Crash With Zero Mobile Data (SMS Queue Test)',
    category: 'true_crash',
    expectCrash: true,
    expectWarning: false,
    networkAvailable: false,
    defaultFlags: ['FIRE'],
    description: 'Crash occurs in weak-coverage rural zone. Engine detects crash and queues compact 1-segment GSM-7 SMS in offline outbox.',
  },
  {
    id: 'harsh_breaker_warn_slow',
    title: 'Unmarked Breaker + Driver Slows Safely (No Crash)',
    category: 'non_crash',
    expectCrash: false,
    expectWarning: true,
    networkAvailable: true,
    defaultFlags: [],
    description: 'Car at 68 km/h receives spoken warning ahead of BRK-01, slows to 24 km/h, rolls over cleanly.',
  },
  {
    id: 'harsh_breaker_fast_jolt',
    title: 'Unmarked Breaker Hit Fast (2.9 g Jolt, Drives On)',
    category: 'non_crash',
    expectCrash: false,
    expectWarning: true,
    networkAvailable: true,
    defaultFlags: [],
    description: 'Driver misses warning and hits hump at 64 km/h: 2.9 g vertical spike, no rollover, keeps driving. Logged to Fix-List!',
  },
  {
    id: 'deep_pothole',
    title: 'Deep Monsoon Pothole at 55 km/h',
    category: 'non_crash',
    expectCrash: false,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: [],
    description: 'Sharp 3.4 g vertical-dominant impact lasting 80 ms, vehicle stays upright and continues at 51 km/h.',
  },
  {
    id: 'hard_brake',
    title: 'Emergency Hard Braking (ABS Stop, No Impact)',
    category: 'non_crash',
    expectCrash: false,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: [],
    description: 'Full 0.92 g longitudinal deceleration from 85 km/h to 0 km/h with no impact spike.',
  },
  {
    id: 'phone_drop_in_car',
    title: 'Phone Drops Off Mount While Driving',
    category: 'non_crash',
    expectCrash: false,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: [],
    description: '240 ms free-fall (<0.2 g) followed by sharp 7.5 g floor-mat spike while car keeps cruising at 58 km/h.',
  },
  {
    id: 'normal_cruise',
    title: 'Normal Highway Cruise (Rough Tar Patches)',
    category: 'non_crash',
    expectCrash: false,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: [],
    description: 'Smooth highway run at 72 km/h with mild tar-joint vibration (~0.35 g max). Zero warnings or alarms.',
  },
  {
    id: 'known_limitation_low_speed_scrape',
    title: 'LIMITATION: Low-Speed Bumper Fender-Bender (2.6 g)',
    category: 'boundary_miss',
    expectCrash: true,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: [],
    description: 'Intentional boundary test: 22 km/h scrape produces only 2.6 g and zero rollover — deliberately below threshold to avoid false alarms.',
  },
  {
    id: 'known_limitation_phone_drop_at_stop',
    title: 'LIMITATION: Hard Phone Drop Onto Concrete at Red Light',
    category: 'boundary_false',
    expectCrash: false,
    expectWarning: false,
    networkAvailable: true,
    defaultFlags: [],
    description: 'Edge-case stress test: phone tumbles sideways (70° rest tilt) onto hard floor right as car slows to stop — tests free-fall guard limits.',
  },
];

export function generateScenario(scenarioId, seed = 2027) {
  const rand = mulberry32(seed);
  const headingDeg = 208;
  // Align scenario coordinates accurately to corridor geometry:
  // - breaker_crash_rollover starts 245m northeast of BRK-03 so warning fires ~165m out, impact happens right at BRK-03
  // - harsh_breaker_* start 315m northeast of BRK-01
  // - non-breaker scenarios run on an open clear stretch starting 1.2km past BRK-03 (avoiding accidental breaker warnings)
  let startLat = 12.90950;
  let startLon = 80.11090;
  if (scenarioId === 'breaker_crash_rollover') {
    // 185m NE of BRK-03 (12.88520, 80.09808): warning fires immediately at ~162m out (t~0.9s),
    // hits hump right at BRK-03 (t~5.6s = ~143m, impact/rollover lands ~25m past BRK-03 inside 45m cluster!)
    startLat = 12.88665;
    startLon = 80.09885;
  } else if (scenarioId === 'harsh_breaker_warn_slow' || scenarioId === 'harsh_breaker_fast_jolt') {
    startLat = 12.91605;
    startLon = 80.11438;
  }

  const samples = [];
  const totalSec = 20;
  const totalSteps = totalSec * SAMPLE_RATE_HZ;
  let distM = 0;

  for (let i = 0; i < totalSteps; i++) {
    const tMs = i * DT_MS;
    const tSec = tMs / 1000;
    let speedKmh = 60;
    let s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.05);

    if (scenarioId === 'breaker_crash_rollover') {
      // Starts ~245m ahead of BRK-03 at 92 km/h (25.55 m/s): warning fires around t=3.0s (~162m out),
      // hits BRK-03 at ~9.6s (if driver doesn't slow), Wait — let's compress approach to 6.5s so demo stays crisp:
      // Place breaker impact at t=4.95s -> adjust startLat/startLon above to ~135m out? Wait: at 92km/h 4.95s = 126m!
      // Instead keep 245m start and place breaker impact at t=6.2s? Let's just use startLat ~245m and time jump at t=6.0s
      // Wait: warning fires at t=0.0..3.2s when 245m out (warnDist=162m -> hits 162m at t=3.2s), hits hump at t=6.2s (we'll tune!).
      if (tSec < 5.6) speedKmh = 92;
      else if (tSec < 6.25) speedKmh = 92 - (tSec - 5.6) * 14;
      else if (tSec < 6.9) speedKmh = Math.max(0, 82.9 * (1 - (tSec - 6.25) / 0.65));
      else speedKmh = 0;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, speedKmh > 0 ? 0.07 : 0.02);

      if (tSec >= 5.60 && tSec < 5.82) {
        // Breaker jump vertical spike
        s.az += Math.sin(((tSec - 5.60) / 0.22) * Math.PI) * 3.1 * G0;
        s.gx += 45;
      } else if (tSec >= 6.25 && tSec < 6.55) {
        // Divider impact pulse (~8.4g resultant)
        const p = Math.sin(((tSec - 6.25) / 0.30) * Math.PI);
        s.ay -= p * 7.8 * G0;
        s.ax += p * 3.5 * G0;
        s.az += p * 1.4 * G0;
        s.gy += p * 220;
        s.gz += p * 140;
      }
      if (tSec >= 6.45 && tSec < 7.35) {
        const f = (tSec - 6.45) / 0.90;
        const rollRad = f * (115 * Math.PI / 180);
        const g = rotateGravityForRoll(rollRad, 0.1);
        s.ax = (s.ax) + g.gx;
        s.ay = (s.ay) + g.gy;
        s.az = (s.az - G0) + g.gz;
        s.gy += 128;
      } else if (tSec >= 7.35) {
        const g = rotateGravityForRoll(115 * Math.PI / 180, 0.1);
        s.ax = g.gx + gaussian(rand, 0.015 * G0);
        s.ay = g.gy + gaussian(rand, 0.015 * G0);
        s.az = g.gz + gaussian(rand, 0.015 * G0);
      }
    } else if (scenarioId === 'highway_pole_fire') {
      if (tSec < 4.0) speedKmh = 104;
      else if (tSec < 4.35) speedKmh = Math.max(0, 104 * (1 - (tSec - 4.0) / 0.35));
      else speedKmh = 0;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, speedKmh > 0 ? 0.06 : 0.018);
      if (tSec >= 4.0 && tSec < 4.32) {
        const p = Math.sin(((tSec - 4.0) / 0.32) * Math.PI);
        s.ay -= p * 10.6 * G0;
        s.ax -= p * 4.1 * G0;
        s.gy -= p * 260;
      }
      if (tSec >= 4.2 && tSec < 5.1) {
        const f = (tSec - 4.2) / 0.9;
        const g = rotateGravityForRoll(-f * (165 * Math.PI / 180), -0.05);
        s.ax = (s.ax) + g.gx;
        s.ay = (s.ay) + g.gy;
        s.az = (s.az - G0) + g.gz;
        s.gy -= 183;
      } else if (tSec >= 5.1) {
        const g = rotateGravityForRoll(-165 * Math.PI / 180, -0.05);
        s.ax = g.gx + gaussian(rand, 0.012 * G0);
        s.ay = g.gy + gaussian(rand, 0.012 * G0);
        s.az = g.gz + gaussian(rand, 0.012 * G0);
      }
    } else if (scenarioId === 'frontal_collision' || scenarioId === 'crash_zero_data_tunnel') {
      if (tSec < 4.5) speedKmh = 78;
      else if (tSec < 4.78) speedKmh = Math.max(0, 78 * (1 - (tSec - 4.5) / 0.28));
      else speedKmh = 0;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, speedKmh > 0 ? 0.06 : 0.018);
      if (tSec >= 4.5 && tSec < 4.78) {
        const p = Math.sin(((tSec - 4.5) / 0.28) * Math.PI);
        s.ay -= p * 7.8 * G0;
        s.az += p * 1.1 * G0;
        s.gx += p * 85;
      }
    } else if (scenarioId === 'tbone_side_impact') {
      if (tSec < 4.5) speedKmh = 56;
      else if (tSec < 4.9) speedKmh = 56 - ((tSec - 4.5) / 0.4) * 52;
      else speedKmh = 2;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, speedKmh > 5 ? 0.06 : 0.02);
      if (tSec >= 4.5 && tSec < 4.82) {
        const p = Math.sin(((tSec - 4.5) / 0.32) * Math.PI);
        s.ax += p * 6.1 * G0;
        s.ay -= p * 2.4 * G0;
        s.gz += p * 150;
      }
    } else if (scenarioId === 'low_speed_rollover') {
      if (tSec < 4.5) speedKmh = 46;
      else if (tSec < 5.6) speedKmh = Math.max(0, 46 * (1 - (tSec - 4.5) / 1.1));
      else speedKmh = 0;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, speedKmh > 0 ? 0.06 : 0.015);
      if (tSec >= 4.5 && tSec < 4.8) {
        s.ax += Math.sin(((tSec - 4.5) / 0.3) * Math.PI) * 2.8 * G0;
      }
      if (tSec >= 4.65 && tSec < 5.55) {
        const f = (tSec - 4.65) / 0.90;
        const g = rotateGravityForRoll(f * (95 * Math.PI / 180), 0);
        s.ax = (s.ax) + g.gx;
        s.ay = (s.ay) + g.gy;
        s.az = (s.az - G0) + g.gz;
        s.gy += 105;
      } else if (tSec >= 5.55) {
        const g = rotateGravityForRoll(95 * Math.PI / 180, 0);
        s.ax = g.gx + gaussian(rand, 0.012 * G0);
        s.ay = g.gy + gaussian(rand, 0.012 * G0);
        s.az = g.gz + gaussian(rand, 0.012 * G0);
      }
    } else if (scenarioId === 'harsh_breaker_warn_slow') {
      // Starts ~315m ahead of BRK-01 (warning fires around ~115m out), brakes smoothly down to 24 km/h
      if (tSec < 8.5) speedKmh = 68;
      else if (tSec < 12.2) speedKmh = 68 - ((tSec - 8.5) / 3.7) * 44;
      else if (tSec < 16.5) speedKmh = 24;
      else speedKmh = 24 + (tSec - 16.5) * 6;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.05);
      if (tSec >= 8.5 && tSec < 12.2) s.ay -= 0.34 * G0;
      if (distM >= 310 && distM <= 318) {
        s.az += 0.95 * G0 * Math.sin(((distM - 310) / 8) * Math.PI);
      }
    } else if (scenarioId === 'harsh_breaker_fast_jolt') {
      speedKmh = 64;
      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.06);
      if (tSec >= 10.5 && tSec < 10.72) {
        // Unslowed harsh hump produces ~2.9g vertical spike, vehicle drives right on
        s.az += Math.sin(((tSec - 10.5) / 0.22) * Math.PI) * 2.9 * G0;
        s.ay -= 0.6 * G0;
        s.gx += 55;
      }
    } else if (scenarioId === 'deep_pothole') {
      speedKmh = tSec > 5.0 ? 51 : 55;
      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.06);
      if (tSec >= 4.95 && tSec < 5.05) {
        s.az += Math.sin(((tSec - 4.95) / 0.10) * Math.PI) * 3.4 * G0;
        s.ay -= 0.5 * G0;
      }
    } else if (scenarioId === 'hard_brake') {
      if (tSec < 4.5) speedKmh = 85;
      else if (tSec < 7.1) speedKmh = Math.max(0, 85 * (1 - (tSec - 4.5) / 2.6));
      else speedKmh = 0;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.05);
      if (tSec >= 4.5 && tSec < 7.1) {
        s.ay -= 0.92 * G0;
      }
    } else if (scenarioId === 'phone_drop_in_car') {
      speedKmh = 58;
      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.05);
      if (tSec >= 4.50 && tSec < 4.74) {
        // Free-fall (240 ms)
        s.ax = gaussian(rand, 0.04 * G0);
        s.ay = gaussian(rand, 0.04 * G0);
        s.az = gaussian(rand, 0.06 * G0);
        s.gx = 140;
      } else if (tSec >= 4.74 && tSec < 4.82) {
        // Brief floor-mat bounce spike
        s.az = 7.5 * G0;
        s.ax = 2.1 * G0;
        s.ay = -1.6 * G0;
        s.gy = 180;
      }
    } else if (scenarioId === 'normal_cruise') {
      speedKmh = 72;
      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.08);
      if (Math.abs((tSec % 4.0) - 2.0) < 0.08) {
        s.az += 0.35 * G0;
      }
    } else if (scenarioId === 'known_limitation_low_speed_scrape') {
      if (tSec < 4.5) speedKmh = 22;
      else if (tSec < 4.85) speedKmh = Math.max(0, 22 * (1 - (tSec - 4.5) / 0.35));
      else speedKmh = 0;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.05);
      if (tSec >= 4.5 && tSec < 4.78) {
        const p = Math.sin(((tSec - 4.5) / 0.28) * Math.PI);
        s.ay -= p * 2.6 * G0;
        s.ax += p * 0.9 * G0;
      }
    } else if (scenarioId === 'known_limitation_phone_drop_at_stop') {
      // Honest edge-case: phone tumbles onto hard surface at 72 deg tilt while car is coming to stop
      if (tSec < 4.2) speedKmh = 30;
      else if (tSec < 5.2) speedKmh = Math.max(0, 30 * (1 - (tSec - 4.2) / 1.0));
      else speedKmh = 0;

      s = makeBaseSample(tMs, speedKmh, startLat, startLon, headingDeg, distM, rand, 0.04);
      if (tSec >= 4.5 && tSec < 4.74) {
        s.ax = 0.05 * G0;
        s.ay = 0.05 * G0;
        s.az = 0.08 * G0;
        s.gy = 160;
      } else if (tSec >= 4.74 && tSec < 4.84) {
        s.az = 6.2 * G0;
        s.ax = 3.2 * G0;
        s.gy = 240;
      } else if (tSec >= 4.84) {
        const g = rotateGravityForRoll(72 * Math.PI / 180, 0.2);
        s.ax = g.gx + gaussian(rand, 0.015 * G0);
        s.ay = g.gy + gaussian(rand, 0.015 * G0);
        s.az = g.gz + gaussian(rand, 0.015 * G0);
      }
    }

    distM += (speedKmh / 3.6) * (DT_MS / 1000);
    samples.push(s);
  }

  return samples;
}

/**
 * Generates a lightweight streaming 1,000 km virtual rural/highway soak test
 * containing stochastic harsh jolts, potholes, rumble strips, hard stops,
 * and phone drops to measure false alarms per 1,000 km without huge RAM usage.
 */
export function runVirtualSoakStream({
  targetKm = 1000,
  avgSpeedKmh = 60,
  seed = 9001,
  onSample,
}) {
  const rand = mulberry32(seed);
  const totalSec = Math.round((targetKm / avgSpeedKmh) * 3600);
  const totalSteps = totalSec * SAMPLE_RATE_HZ;
  let distM = 0;

  // Active transient perturbation descriptor
  let event = null;
  let nextEventStep = Math.round(SAMPLE_RATE_HZ * (25 + rand() * 35));
  const counts = { pothole: 0, breaker: 0, hardBrake: 0, phoneDrop: 0 };

  for (let i = 0; i < totalSteps; i++) {
    const tMs = i * DT_MS;
    const tSec = tMs / 1000;
    const cruiseSpeed = avgSpeedKmh + Math.sin(tSec / 120) * 12;
    let speedKmh = cruiseSpeed;
    let ax = gaussian(rand, 0.07 * G0);
    let ay = gaussian(rand, 0.07 * G0);
    let az = G0 + gaussian(rand, 0.08 * G0);
    let gx = gaussian(rand, 1.4);
    let gy = gaussian(rand, 1.4);
    let gz = gaussian(rand, 1.2);

    if (!event && i >= nextEventStep) {
      const r = rand();
      if (r < 0.45) {
        event = { kind: 'pothole', start: i, dur: 5, ampG: 1.8 + rand() * 2.2 };
        counts.pothole += 1;
      } else if (r < 0.78) {
        event = { kind: 'breaker', start: i, dur: 11, ampG: 1.5 + rand() * 1.9 };
        counts.breaker += 1;
      } else if (r < 0.93) {
        event = { kind: 'hardBrake', start: i, dur: 110, ampG: 0.7 + rand() * 0.3 };
        counts.hardBrake += 1;
      } else {
        event = { kind: 'phoneDrop', start: i, dur: 16, ampG: 5.0 + rand() * 3.0 };
        counts.phoneDrop += 1;
      }
      nextEventStep = i + Math.round(SAMPLE_RATE_HZ * (35 + rand() * 55));
    }

    if (event) {
      const k = i - event.start;
      if (event.kind === 'pothole') {
        const p = Math.sin((k / event.dur) * Math.PI);
        az += p * event.ampG * G0;
        ay -= p * 0.4 * G0;
      } else if (event.kind === 'breaker') {
        const p = Math.sin((k / event.dur) * Math.PI);
        az += p * event.ampG * G0;
        gx += p * 40;
      } else if (event.kind === 'hardBrake') {
        speedKmh = Math.max(10, cruiseSpeed * (1 - 0.75 * (k / event.dur)));
        ay -= event.ampG * G0;
      } else if (event.kind === 'phoneDrop') {
        if (k < 12) {
          ax = gaussian(rand, 0.04 * G0);
          ay = gaussian(rand, 0.04 * G0);
          az = gaussian(rand, 0.06 * G0);
          gy = 120;
        } else {
          az = event.ampG * G0;
          ax = 1.6 * G0;
          ay = -1.2 * G0;
          gy = 160;
        }
      }
      if (k >= event.dur - 1) event = null;
    }

    distM += (speedKmh / 3.6) * (DT_MS / 1000);
    onSample({ tMs, ax, ay, az, gx, gy, gz, speedKmh, lat: 12.9, lon: 80.1, headingDeg: 208 });
  }

  return {
    distanceKm: Number((distM / 1000).toFixed(2)),
    durationSec: totalSec,
    totalSamples: totalSteps,
    injectedEvents: counts,
  };
}
