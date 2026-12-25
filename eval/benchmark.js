// CrashBeacon reproducible benchmark & threshold ablation script.
// Evaluates:
//   1. 14 labeled 50 Hz physics-modeled scenarios (including 2 honest limitations)
//   2. 1,000 km continuous virtual rural/highway false-alarm soak test
//   3. Impact-threshold ablation sweep (3.0g .. 6.0g)
// Writes: eval/results.json and eval/results_summary.csv

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CrashDetector } from '../src/engine/crashDetector.js';
import { BreakerWarningEngine } from '../src/engine/breakerWarning.js';
import { buildErss112Payload } from '../src/engine/sosDispatcher.js';
import {
  SCENARIO_CATALOG,
  generateScenario,
  runVirtualSoakStream,
} from '../src/engine/scenarios.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const corridor = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'data', 'corridor_breakers.json'), 'utf8')
);

function evaluateScenario(meta, detectorCfg = {}) {
  const detector = new CrashDetector(detectorCfg);
  const warner = new BreakerWarningEngine(corridor.breakers);
  const samples = generateScenario(meta.id, 2027);

  let warningTriggered = false;
  let warningDistM = null;
  let warningLeadSec = null;
  let countdownStarted = false;
  let sosDispatched = false;
  let alertLatencySec = null;
  let rejectedReason = null;
  let peakLinG = 0;
  let harshJoltsLogged = 0;
  let smsLen = null;
  let rolloverDetected = false;
  let confidence = null;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (i % 10 === 0) {
      const w = warner.evaluate({
        lat: s.lat,
        lon: s.lon,
        headingDeg: s.headingDeg,
        speedKmh: s.speedKmh,
        timestampMs: s.tMs,
      });
      if (w.triggered && !warningTriggered) {
        warningTriggered = true;
        warningDistM = w.warning.distanceMeters;
        warningLeadSec = w.warning.timeToImpactSec;
      }
    }

    const { telemetry, events } = detector.ingest(s);
    if (telemetry.linG > peakLinG) peakLinG = telemetry.linG;

    for (const ev of events) {
      if (ev.type === 'countdown_started') {
        countdownStarted = true;
        rolloverDetected = ev.report.rollover;
        confidence = Number(ev.report.confidence.toFixed(3));
        for (const fl of meta.defaultFlags) detector.toggleFlag(fl);
      } else if (ev.type === 'sos_dispatched') {
        sosDispatched = true;
        alertLatencySec = Number(ev.report.detectionToDispatchSec.toFixed(2));
        const payload = buildErss112Payload({
          crashId: ev.report.crashId,
          timestampIso: '2026-12-25T15:00:00Z',
          lat: ev.report.lat,
          lon: ev.report.lon,
          headingDeg: ev.report.headingDeg,
          peakG: ev.report.peakG,
          deltaVMs: ev.report.deltaVMs,
          rollover: ev.report.rollover,
          tiltDeg: ev.report.tiltDeg,
          speedBeforeKmh: ev.report.speedBeforeKmh,
          speedAfterKmh: ev.report.speedAfterKmh,
          confidence: ev.report.confidence,
          flags: ev.report.flags,
          contacts: [{ name: 'Family', phone: '+919000000001' }],
          networkMode: meta.networkAvailable ? 'data' : 'offline_sms_queued',
          detectionToDispatchSec: ev.report.detectionToDispatchSec,
        });
        smsLen = payload.smsFallback.charCount;
      } else if (ev.type === 'false_alarm_rejected') {
        rejectedReason = ev.reason;
      } else if (ev.type === 'harsh_jolt') {
        harshJoltsLogged += 1;
      }
    }
  }

  const matchedCrash = sosDispatched === meta.expectCrash;
  const isCore = meta.category === 'true_crash' || meta.category === 'non_crash';

  return {
    id: meta.id,
    title: meta.title,
    category: meta.category,
    isCore,
    expectCrash: meta.expectCrash,
    detectedCrash: sosDispatched,
    countdownStarted,
    correct: matchedCrash,
    expectWarning: meta.expectWarning,
    warningTriggered,
    warningDistM,
    warningLeadSec,
    peakLinG: Number(peakLinG.toFixed(2)),
    alertLatencySec,
    rolloverDetected,
    confidence,
    rejectedReason,
    harshJoltsLogged,
    smsChars: smsLen,
    smsSingleSegment: smsLen !== null ? smsLen <= 160 : null,
  };
}

console.log('=== CrashBeacon Benchmark Suite (Deterministic 50 Hz Synthetic Physics Corpus) ===\n');

const scenarioResults = SCENARIO_CATALOG.map((meta) => evaluateScenario(meta));

// Core metrics (12 primary scenarios) vs All metrics (14 incl. 2 honest boundary cases)
function summarize(rows) {
  let tp = 0, tn = 0, fp = 0, fn = 0;
  const latencies = [];
  for (const r of rows) {
    if (r.expectCrash && r.detectedCrash) {
      tp++;
      if (r.alertLatencySec !== null) latencies.push(r.alertLatencySec);
    } else if (!r.expectCrash && !r.detectedCrash) tn++;
    else if (!r.expectCrash && r.detectedCrash) fp++;
    else if (r.expectCrash && !r.detectedCrash) fn++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const meanLatencySec = latencies.length
    ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2))
    : null;
  const maxLatencySec = latencies.length ? Math.max(...latencies) : null;
  return {
    total: rows.length,
    tp, tn, fp, fn,
    accuracy: Number(((tp + tn) / rows.length).toFixed(3)),
    precision: Number(precision.toFixed(3)),
    recall: Number(recall.toFixed(3)),
    meanLatencySec,
    maxLatencySec,
  };
}

const coreSummary = summarize(scenarioResults.filter((r) => r.isCore));
const allSummary = summarize(scenarioResults);

// Threshold ablation sweep across core scenarios
const ablation = [];
for (const thr of [2.5, 3.2, 4.2, 5.2, 6.5]) {
  const rows = SCENARIO_CATALOG.filter((m) => m.category !== 'boundary_false' && m.category !== 'boundary_miss')
    .map((m) => evaluateScenario(m, { impactThresholdG: thr, candidateThresholdG: Math.min(thr * 0.75, 3.1) }));
  const s = summarize(rows);
  ablation.push({ thresholdG: thr, ...s });
}

// 1,000 km virtual rural/highway false-alarm soak test at 50 Hz (3M samples)
console.log('Running 1,000 km continuous 50 Hz virtual soak test...');
const t0 = Date.now();
const soakDetector = new CrashDetector();
let soakFalseAlarms = 0;
let soakCandidates = 0;
let soakHarshJolts = 0;
const soakRejections = {};
const soakMeta = runVirtualSoakStream({
  targetKm: 1000,
  avgSpeedKmh: 60,
  seed: 9001,
  onSample: (sample) => {
    const { events } = soakDetector.ingest(sample);
    for (const ev of events) {
      if (ev.type === 'impact_candidate') soakCandidates += 1;
      else if (ev.type === 'countdown_started') {
        soakFalseAlarms += 1;
        soakDetector.resumeMonitoring(); // count alarm and continue soak
      } else if (ev.type === 'false_alarm_rejected') {
        soakRejections[ev.reason] = (soakRejections[ev.reason] || 0) + 1;
      } else if (ev.type === 'harsh_jolt') {
        soakHarshJolts += 1;
      }
    }
  },
});
const soakElapsedMs = Date.now() - t0;

const results = {
  generatedAt: new Date().toISOString(),
  disclaimer:
    'All numbers below are measured by running src/engine/*.js against deterministic 50 Hz physics-modeled synthetic traces (NOT real on-road crash tests). Real-world pilot validation is required to calibrate phone-mount variance and vehicle noise.',
  targetAlertLatencySec: 30,
  coreSummary,
  allSummary,
  soak1000Km: {
    ...soakMeta,
    computeTimeMs: soakElapsedMs,
    impactCandidatesEvaluated: soakCandidates,
    falseAlarmsTriggered: soakFalseAlarms,
    falseAlarmsPer1000Km: Number(((soakFalseAlarms / soakMeta.distanceKm) * 1000).toFixed(2)),
    harshJoltsLoggedForFixList: soakHarshJolts,
    rejectionBreakdown: soakRejections,
  },
  ablation,
  scenarios: scenarioResults,
};

fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(results, null, 2));

const csvHeader = 'id,category,expect_crash,detected_crash,correct,expect_warning,warning_triggered,warning_dist_m,peak_g,alert_latency_s,rollover,sms_chars,rejected_reason,harsh_jolts';
const csvRows = scenarioResults.map((r) =>
  [
    r.id, r.category, r.expectCrash, r.detectedCrash, r.correct,
    r.expectWarning, r.warningTriggered, r.warningDistM ?? '',
    r.peakLinG, r.alertLatencySec ?? '', r.rolloverDetected,
    r.smsChars ?? '', r.rejectedReason ?? '', r.harshJoltsLogged,
  ].join(',')
);
fs.writeFileSync(path.join(__dirname, 'results_summary.csv'), [csvHeader, ...csvRows].join('\n'));

console.log('\nCore Scenarios (12 primary):', coreSummary);
console.log('All Scenarios (14 incl. 2 boundary limitations):', allSummary);
console.log('1,000 km Virtual Soak:', results.soak1000Km);
console.log('\nScenario Matrix:');
for (const r of scenarioResults) {
  const flag = r.correct ? 'PASS' : 'LIMIT/FAIL';
  console.log(
    `  [${flag}] ${r.id.padEnd(36)} peak=${String(r.peakLinG).padStart(5)}g ` +
    `crash=${String(r.detectedCrash).padEnd(5)} lat=${String(r.alertLatencySec ?? '-').padStart(5)}s ` +
    `warn=${String(r.warningTriggered).padEnd(5)} rej=${r.rejectedReason ?? '-'}`
  );
}
console.log('\nWrote eval/results.json and eval/results_summary.csv');
