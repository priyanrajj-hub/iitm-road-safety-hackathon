// CrashBeacon v2 browser controller — imports shared ES modules from /engine/*.js
// Runs identically on local Node (`npm start`) AND Vercel CDN + serverless API.
import { CrashDetector, VEHICLE_PROFILES } from '/engine/crashDetector.js';
import { BreakerWarningEngine } from '/engine/breakerWarning.js';
import { buildErss112Payload, OfflineOutbox } from '/engine/sosDispatcher.js';
import { getLanguagePack } from '/engine/i18n.js';
import { SCENARIO_CATALOG, generateScenario, DT_MS } from '/engine/scenarios.js';
import { haversineMeters, toRad } from '/engine/geo.js';
import { loadMlModel, extractWindowFeatures, predictFeatures } from '/engine/mlInference.js';

const DEMO_CONTACTS = [
  { name: 'Family Primary', phone: '+919000000001' },
  { name: 'Highway Volunteer', phone: '+919000000002' },
];

const els = {
  scenarioSelect: document.getElementById('scenarioSelect'),
  playBtn: document.getElementById('playBtn'),
  resetBtn: document.getElementById('resetBtn'),
  speedSelect: document.getElementById('speedSelect'),
  profileSelect: document.getElementById('profileSelect'),
  langSelect: document.getElementById('langSelect'),
  netToggleBtn: document.getElementById('netToggleBtn'),
  voiceToggleBtn: document.getElementById('voiceToggleBtn'),
  liveSensorsBtn: document.getElementById('liveSensorsBtn'),
  netStatusPill: document.getElementById('netStatusPill'),
  engineStatusPill: document.getElementById('engineStatusPill'),
  hudStateBadge: document.getElementById('hudStateBadge'),
  hudClock: document.getElementById('hudClock'),
  hudSpeed: document.getElementById('hudSpeed'),
  hudLinG: document.getElementById('hudLinG'),
  hudPeakG: document.getElementById('hudPeakG'),
  hudTilt: document.getElementById('hudTilt'),
  hudCoords: document.getElementById('hudCoords'),
  warningBanner: document.getElementById('warningBanner'),
  warnTitle: document.getElementById('warnTitle'),
  warnMain: document.getElementById('warnMain'),
  warnMeta: document.getElementById('warnMeta'),
  liveMlVerdict: document.getElementById('liveMlVerdict'),
  scenarioDesc: document.getElementById('scenarioDesc'),
  reportBreakerBtn: document.getElementById('reportBreakerBtn'),
  jumpToSosBtn: document.getElementById('jumpToSosBtn'),
  sosOverlay: document.getElementById('sosOverlay'),
  sosKicker: document.getElementById('sosKicker'),
  sosTimer: document.getElementById('sosTimer'),
  sosSub: document.getElementById('sosSub'),
  cancelSosBtn: document.getElementById('cancelSosBtn'),
  sendNowBtn: document.getElementById('sendNowBtn'),
  corridorMap: document.getElementById('corridorMap'),
  imuCanvas: document.getElementById('imuCanvas'),
  waveThresholdNote: document.getElementById('waveThresholdNote'),
  smsPreview: document.getElementById('smsPreview'),
  smsCharBadge: document.getElementById('smsCharBadge'),
  rescueTags: document.getElementById('rescueTags'),
  payloadPreview: document.getElementById('payloadPreview'),
  outboxStatus: document.getElementById('outboxStatus'),
  smsUriLink: document.getElementById('smsUriLink'),
  flushOutboxBtn: document.getElementById('flushOutboxBtn'),
  eventLog: document.getElementById('eventLog'),
  fixListBody: document.getElementById('fixListBody'),
  authKpis: document.getElementById('authKpis'),
  resetEventsBtn: document.getElementById('resetEventsBtn'),
  benchKpis: document.getElementById('benchKpis'),
  ablationBody: document.getElementById('ablationBody'),
  soakDetails: document.getElementById('soakDetails'),
  soakMetaNote: document.getElementById('soakMetaNote'),
  scenarioTableBody: document.getElementById('scenarioTableBody'),
  demoVideo: document.getElementById('demoVideo'),
  mlKpis: document.getElementById('mlKpis'),
  mlSliders: document.getElementById('mlSliders'),
  mlTesterOutput: document.getElementById('mlTesterOutput'),
  datasetCards: document.getElementById('datasetCards'),
  indiaStatesBody: document.getElementById('indiaStatesBody'),
};

let corridor = null;
let fixList = [];
let mlModel = null;
let detector = new CrashDetector({ vehicleProfile: 'car' });
let warner = new BreakerWarningEngine([]);
const outbox = new OfflineOutbox();
let currentScenarioMeta = SCENARIO_CATALOG[0];
let scenarioSamples = [];
let sampleIndex = 0;
let playing = false;
let rafId = null;
let lastFrameTime = 0;
let accumMs = 0;
let liveMode = false;
let networkDataOn = true;
let voiceEnabled = true;
let peakGSession = 0;
let maxTiltSession = 0;
let currentPos = { lat: 12.88665, lon: 80.09885, headingDeg: 208, speedKmh: 0 };
let activeWarnDistM = 0;
let activeCrashId = null;
let waveHistory = [];
let mlWindow = [];
const WAVE_MAX = 250;
const ML_WIN_MAX = 125; // 2.5 s @ 50 Hz
let audioCtx = null;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

function beep(freq = 880, dur = 0.14, gainVal = 0.08, type = 'sine') {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.value = gainVal;
    osc.connect(g);
    g.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  } catch { /* ignore */ }
}

function speakPrompt(text) {
  if (!voiceEnabled || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = getLanguagePack(els.langSelect.value).code;
    u.rate = 1.02;
    window.speechSynthesis.speak(u);
  } catch { /* ignore */ }
}

function logEvent(text, level = 'info', simSec = null) {
  const row = document.createElement('div');
  row.className = `log-item ${level}`;
  const tLabel = simSec !== null ? `${simSec.toFixed(1)}s` : new Date().toLocaleTimeString();
  row.innerHTML = `<span class="log-time">[${tLabel}]</span>${text}`;
  els.eventLog.prepend(row);
  while (els.eventLog.children.length > 60) els.eventLog.removeChild(els.eventLog.lastChild);
}

function updateNetworkUi() {
  els.netToggleBtn.textContent = networkDataOn ? 'Data: ON' : 'Data: OFF (SMS)';
  els.netToggleBtn.className = networkDataOn ? 'btn btn-teal' : 'btn btn-amber';
  els.netStatusPill.textContent = networkDataOn ? '4G + SMS READY' : 'NO DATA · SMS OUTBOX';
  els.netStatusPill.className = networkDataOn ? 'pill ok' : 'pill warn';
}

function updateOutboxUi() {
  const items = outbox.getAll();
  const queued = items.filter((i) => i.status === 'QUEUED_SMS_PENDING').length;
  els.outboxStatus.innerHTML = `Offline Outbox: <strong>${queued} queued</strong> / ${items.length} total`;
  els.flushOutboxBtn.disabled = queued === 0;
}

function updateLiveMlBars(pred) {
  if (!pred || !pred.probs) return;
  const order = ['NORMAL_ROAD', 'ROUGH_OR_HARSH', 'PHONE_DROP', 'SEVERE_CRASH'];
  for (let i = 0; i < 4; i++) {
    const p = Math.round((pred.probs[order[i]] || 0) * 100);
    document.getElementById(`mlFill${i}`).style.width = `${p}%`;
    document.getElementById(`mlPct${i}`).textContent = `${p}%`;
  }
  els.liveMlVerdict.textContent = `${pred.label} (${Math.round(pred.confidence * 100)}%)`;
}

function updatePayloadUi(payload) {
  if (!payload) {
    els.smsPreview.textContent =
      'No active SOS. Run a crash scenario to generate the compact GSM-7 SMS (≤160 chars) and ERSS-112 JSON payload.';
    els.smsCharBadge.textContent = 'Waiting for SOS';
    els.rescueTags.innerHTML = '';
    els.payloadPreview.textContent = JSON.stringify({
      schema: 'crashbeacon.erss112.draft.v1',
      integrationStatus: 'PILOT_SIMULATED — requires official ERSS-112 onboarding',
      status: 'standby',
    }, null, 2);
    els.smsUriLink.style.display = 'none';
    return;
  }
  els.smsPreview.textContent = payload.smsFallback.body;
  els.smsCharBadge.textContent = `${payload.smsFallback.charCount}/160 chars · ${payload.smsFallback.singleGsm7Segment ? '1 GSM-7 SMS' : 'MULTI'}`;
  els.rescueTags.innerHTML = payload.hazards.rescueEquipmentHints.map((h) => `<span class="rtag">${h}</span>`).join('');
  els.payloadPreview.textContent = JSON.stringify(payload, null, 2);
  els.smsUriLink.href = payload.smsFallback.smsUri;
  els.smsUriLink.style.display = 'inline-flex';
}

function findNearestBreakerId(lat, lon) {
  if (!corridor) return null;
  let best = null, bestD = 80;
  for (const b of corridor.breakers) {
    const d = haversineMeters(lat, lon, b.lat, b.lon);
    if (d < bestD) { bestD = d; best = b.id; }
  }
  return best;
}

async function postEvent(evt) {
  try {
    const res = await fetch('/api/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(evt),
    });
    if (res.ok) {
      const data = await res.json();
      fixList = data.fixList;
      renderFixList();
    }
  } catch { /* ignore */ }
}

async function postSos(payload) {
  try {
    const res = await fetch('/api/sos', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (res.ok) {
      const evRes = await fetch('/api/events');
      if (evRes.ok) {
        fixList = (await evRes.json()).fixList;
        renderFixList();
      }
    }
  } catch { /* ignore */ }
}

function projectLatLon(lat, lon) {
  const minLat = 12.855, maxLat = 12.928;
  const minLon = 80.080, maxLon = 80.123;
  return {
    x: 44 + ((lon - minLon) / (maxLon - minLon)) * 472,
    y: 268 - ((lat - minLat) / (maxLat - minLat)) * 242,
  };
}

function renderCorridorMap() {
  if (!corridor) return;
  const pts = corridor.route.map((p) => {
    const { x, y } = projectLatLon(p.lat, p.lon);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  let html = '';
  for (let gx = 40; gx <= 520; gx += 60) html += `<line x1="${gx}" y1="16" x2="${gx}" y2="278" stroke="rgba(148,163,184,0.06)" stroke-width="1"/>`;
  for (let gy = 30; gy <= 270; gy += 48) html += `<line x1="20" y1="${gy}" x2="540" y2="${gy}" stroke="rgba(148,163,184,0.06)" stroke-width="1"/>`;
  html += `<polyline points="${pts.join(' ')}" fill="none" stroke="#1e3a5f" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`;
  html += `<polyline points="${pts.join(' ')}" fill="none" stroke="#334155" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`;
  html += `<polyline points="${pts.join(' ')}" fill="none" stroke="rgba(226,232,240,0.45)" stroke-width="1.3" stroke-dasharray="6 6"/>`;
  const pStart = projectLatLon(corridor.route[0].lat, corridor.route[0].lon);
  const pEnd = projectLatLon(corridor.route[corridor.route.length - 1].lat, corridor.route[corridor.route.length - 1].lon);
  html += `<text x="${pStart.x + 12}" y="${pStart.y + 4}" fill="#94a3b8" font-size="10" font-family="monospace">KM 0 · Start</text>`;
  html += `<text x="${pEnd.x + 12}" y="${pEnd.y + 4}" fill="#94a3b8" font-size="10" font-family="monospace">KM 8.4</text>`;
  for (const c of fixList) {
    if (c.priorityBand === 'P1_URGENT') {
      const p = projectLatLon(c.lat, c.lon);
      html += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="15" fill="rgba(239,68,68,0.18)" stroke="rgba(239,68,68,0.55)" stroke-width="1"/>`;
    }
  }
  for (const b of corridor.breakers) {
    const p = projectLatLon(b.lat, b.lon);
    const col = b.severity === 'critical' ? '#ef4444' : !b.marked ? '#f59e0b' : '#14b8a6';
    const side = b.kmMarker === 3.1 || b.kmMarker === 6.3 ? -12 : 12;
    const anchor = side < 0 ? 'end' : 'start';
    html += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="6" fill="${col}" stroke="#070d1a" stroke-width="2"/>`;
    html += `<text x="${(p.x + side).toFixed(1)}" y="${(p.y + 3).toFixed(1)}" text-anchor="${anchor}" fill="#e2e8f0" font-size="9.5" font-family="monospace">${b.id}${b.marked ? '' : ' *'}</text>`;
  }
  const vp = projectLatLon(currentPos.lat, currentPos.lon);
  const coneLen = Math.max(20, Math.min(72, (activeWarnDistM || 55) * 0.32));
  const hRad = toRad(currentPos.headingDeg - 90);
  const lx = vp.x + Math.cos(hRad - toRad(22)) * coneLen;
  const ly = vp.y + Math.sin(hRad - toRad(22)) * coneLen;
  const rx = vp.x + Math.cos(hRad + toRad(22)) * coneLen;
  const ry = vp.y + Math.sin(hRad + toRad(22)) * coneLen;
  const coneFill = detector.state === 'COUNTDOWN' || detector.state === 'DISPATCHED'
    ? 'rgba(239,68,68,0.38)' : warner.activeWarning ? 'rgba(245,158,11,0.34)' : 'rgba(56,189,248,0.22)';
  html += `<polygon points="${vp.x.toFixed(1)},${vp.y.toFixed(1)} ${lx.toFixed(1)},${ly.toFixed(1)} ${rx.toFixed(1)},${ry.toFixed(1)}" fill="${coneFill}"/>`;
  html += `<circle cx="${vp.x.toFixed(1)}" cy="${vp.y.toFixed(1)}" r="7" fill="${detector.state === 'DISPATCHED' || detector.state === 'COUNTDOWN' ? '#ef4444' : '#38bdf8'}" stroke="#fff" stroke-width="2"/>`;
  html += `<text x="14" y="286" fill="#64748b" font-size="9.5" font-family="monospace">* unmarked / unlit sample breaker</text>`;
  els.corridorMap.innerHTML = html;
}

function renderWaveform() {
  const canvas = els.imuCanvas;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const maxG = 12, padL = 36, padR = 12, padT = 14, padB = 24;
  const pw = w - padL - padR, ph = h - padT - padB;
  const yOf = (g) => padT + ph - (Math.min(maxG, Math.max(0, g)) / maxG) * ph;
  ctx.strokeStyle = 'rgba(148,163,184,0.12)';
  ctx.lineWidth = 1; ctx.font = '10px monospace'; ctx.fillStyle = '#64748b';
  for (let g = 0; g <= 12; g += 2) {
    const y = yOf(g);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillText(`${g}g`, 6, y + 3);
  }
  const thrY = yOf(detector.profile.impactThresholdG);
  ctx.save(); ctx.strokeStyle = '#ef4444'; ctx.setLineDash([6, 5]); ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.moveTo(padL, thrY); ctx.lineTo(w - padR, thrY); ctx.stroke(); ctx.restore();
  ctx.fillStyle = '#fca5a5'; ctx.fillText(`thr ${detector.profile.impactThresholdG.toFixed(1)}g`, w - padR - 58, thrY - 5);
  if (waveHistory.length < 2) return;
  const xOf = (i) => padL + (i / (WAVE_MAX - 1)) * pw;
  const drawSeries = (getter, color, width = 1.8) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
    for (let i = 0; i < waveHistory.length; i++) {
      const x = xOf(i), y = yOf(getter(waveHistory[i]));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };
  drawSeries((d) => d.gyroMagDegS / 50, '#a78bfa', 1.3);
  drawSeries((d) => d.vertG, '#f59e0b', 1.5);
  drawSeries((d) => d.linG, '#38bdf8', 2.2);
}

function updateHudOverlay(simMs) {
  const state = detector.state;
  const badge = els.hudStateBadge;
  badge.textContent = state === 'NORMAL' ? 'MONITORING' : state === 'VERIFYING' ? 'VERIFYING IMPACT' : state === 'COUNTDOWN' ? 'SOS COUNTDOWN' : state === 'DISPATCHED' ? 'SOS DISPATCHED' : 'CANCELLED';
  badge.className = `hud-state-badge ${state.toLowerCase()}`;
  const langPack = getLanguagePack(els.langSelect.value);
  els.cancelSosBtn.textContent = langPack.ui.imOk;
  document.getElementById('flagFire').textContent = langPack.ui.fireBtn;
  document.getElementById('flagTrapped').textContent = langPack.ui.trappedBtn;
  document.getElementById('flagMedical').textContent = langPack.ui.medicalBtn;
  document.getElementById('flagMulti').textContent = langPack.ui.multiBtn;
  if (state === 'COUNTDOWN') {
    els.sosOverlay.className = 'sos-overlay visible';
    els.sosKicker.textContent = detector.lastCrashReport?.rollover ? 'CRASH + ROLLOVER DETECTED' : 'SEVERE IMPACT DETECTED';
    els.sosTimer.textContent = `${(detector.getRemainingCountdownMs(simMs) / 1000).toFixed(1)}s`;
    els.sosSub.textContent = networkDataOn ? 'Sending location + hazard flags to 112 (pilot sim) & contacts' : 'Data offline — queuing 1-segment GSM-7 SMS fallback';
    els.cancelSosBtn.style.display = 'block'; els.sendNowBtn.style.display = 'none';
  } else if (state === 'DISPATCHED') {
    els.sosOverlay.className = 'sos-overlay visible dispatched';
    els.sosKicker.textContent = networkDataOn ? 'SOS SENT (DATA + SMS READY)' : 'SMS QUEUED (OFFLINE OUTBOX)';
    els.sosTimer.textContent = `${(detector.lastCrashReport?.detectionToDispatchSec ?? 0).toFixed(1)}s`;
    els.sosSub.textContent = 'Crash-to-alert time (target ≤30s). Tap flags to send rescue update.';
    els.cancelSosBtn.style.display = 'none'; els.sendNowBtn.style.display = 'block';
  } else {
    els.sosOverlay.className = 'sos-overlay';
  }
  for (const btn of document.querySelectorAll('.flag-btn')) {
    btn.classList.toggle('selected', detector.selectedFlags.has(btn.dataset.flag));
  }
}

function handleSample(sample) {
  currentPos = { lat: sample.lat, lon: sample.lon, headingDeg: sample.headingDeg, speedKmh: sample.speedKmh };
  const simSec = sample.tMs / 1000;
  if (Math.round(sample.tMs / DT_MS) % 10 === 0 && corridor) {
    const res = warner.evaluate({ lat: sample.lat, lon: sample.lon, headingDeg: sample.headingDeg, speedKmh: sample.speedKmh, timestampMs: sample.tMs, lang: els.langSelect.value });
    activeWarnDistM = res.nearestAhead ? res.nearestAhead.warnThresholdMeters : 0;
    if (res.triggered) {
      const w = res.warning;
      els.warningBanner.className = 'warning-banner active-warn';
      els.warnTitle.textContent = `${w.breaker.marked ? 'BREAKER AHEAD' : 'UNMARKED HARSH BREAKER'} · ${w.breaker.id}`;
      els.warnMain.textContent = w.prompt;
      els.warnMeta.textContent = `Dist ${w.distanceMeters} m · Lead ${w.timeToImpactSec} s · Adaptive trigger ${w.warnThresholdMeters} m`;
      beep(920, 0.14, 0.08, 'triangle');
      setTimeout(() => beep(1180, 0.16, 0.08, 'triangle'), 160);
      speakPrompt(w.prompt);
      logEvent(`WARN ${w.breaker.id}: "${w.prompt}" (${w.distanceMeters}m ahead)`, 'warn', simSec);
    } else if (res.nearestAhead && warner.activeWarning) {
      els.warningBanner.className = 'warning-banner active-warn';
      els.warnMeta.textContent = `Dist ${res.nearestAhead.distanceMeters} m · Rec speed ${res.nearestAhead.recommendedSpeedKmh} km/h`;
    } else if (!warner.activeWarning) {
      els.warningBanner.className = 'warning-banner safe';
      els.warnTitle.textContent = 'Road Ahead Clear';
      els.warnMain.textContent = res.nearestAhead ? `Next breaker ${res.nearestAhead.breaker.id} in ${res.nearestAhead.distanceMeters} m.` : 'Monitoring mapped & reported speed breakers along corridor.';
      els.warnMeta.textContent = 'Threshold: speed-adaptive stopping distance + heading cone';
    }
  }

  const { telemetry, events } = detector.ingest(sample);
  peakGSession = Math.max(peakGSession, telemetry.linG);
  if (detector.cand) maxTiltSession = Math.max(maxTiltSession, detector.cand.maxTiltDeg);
  if (detector.lastCrashReport) maxTiltSession = Math.max(maxTiltSession, detector.lastCrashReport.tiltDeg);

  if (detector.state === 'NORMAL' || detector.state === 'VERIFYING' || events.some((e) => e.type === 'countdown_started')) {
    waveHistory.push(telemetry);
    if (waveHistory.length > WAVE_MAX) waveHistory.shift();
    mlWindow.push(telemetry);
    if (mlWindow.length > ML_WIN_MAX) mlWindow.shift();
  }

  // Run trained Random Forest live at ~4 Hz on trailing 2.5s window
  if (mlModel && Math.round(sample.tMs / DT_MS) % 12 === 0 && mlWindow.length >= 12) {
    const feat = extractWindowFeatures(mlWindow);
    if (feat) updateLiveMlBars(predictFeatures(feat, mlModel));
  }

  for (const ev of events) {
    if (ev.type === 'impact_candidate') {
      logEvent(`Impact candidate: ${ev.peakLinG.toFixed(2)} g / ${ev.gyroMagDegS.toFixed(0)} deg/s — verifying 2.5s`, 'warn', simSec);
    } else if (ev.type === 'false_alarm_rejected') {
      logEvent(`False alarm rejected (${ev.reason}): peak ${ev.peakLinG}g, tilt ${ev.maxTiltDeg}°, speedDrop ${Math.round(ev.speedDropRatio * 100)}%`, 'ok', simSec);
    } else if (ev.type === 'harsh_jolt') {
      logEvent(`Harsh jolt logged to Fix-List (${ev.peakG}g @ ${ev.speedKmh} km/h)`, 'warn', simSec);
      postEvent({ type: 'harsh_jolt', lat: ev.lat, lon: ev.lon, peakG: ev.peakG, speedKmh: ev.speedKmh, breakerId: findNearestBreakerId(ev.lat, ev.lon), night: true, note: 'Logged by detector non-crash jolt pipeline', source: 'web_sim' });
    } else if (ev.type === 'countdown_started') {
      beep(620, 0.25, 0.11, 'sawtooth');
      speakPrompt(getLanguagePack(els.langSelect.value).crashDetected());
      logEvent(`CRASH CONFIRMED (${ev.report.reason}, conf ${(ev.report.confidence * 100).toFixed(0)}%) — 10s cancel countdown`, 'danger', simSec);
    } else if (ev.type === 'sos_dispatched') {
      const r = ev.report;
      activeCrashId = r.crashId;
      const payload = buildErss112Payload({
        crashId: r.crashId, timestampIso: new Date().toISOString(), lat: r.lat, lon: r.lon, headingDeg: r.headingDeg,
        peakG: r.peakG, deltaVMs: r.deltaVMs, rollover: r.rollover, tiltDeg: r.tiltDeg,
        speedBeforeKmh: r.speedBeforeKmh, speedAfterKmh: r.speedAfterKmh, confidence: r.confidence,
        flags: r.flags, vehicleProfile: r.vehicleProfile, nearbyBreakerId: findNearestBreakerId(r.lat, r.lon),
        contacts: DEMO_CONTACTS, networkMode: networkDataOn ? 'data' : 'offline_sms_queued', detectionToDispatchSec: r.detectionToDispatchSec,
      });
      const entry = outbox.enqueue(payload, networkDataOn);
      updatePayloadUi(payload); updateOutboxUi();
      beep(1240, 0.2, 0.1, 'square');
      speakPrompt(getLanguagePack(els.langSelect.value).sosSent(r.flags));
      logEvent(`SOS DISPATCHED in ${r.detectionToDispatchSec.toFixed(1)}s (${entry.status}, SMS ${payload.smsFallback.charCount} chars)`, 'danger', simSec);
      if (networkDataOn) postSos(payload);
    }
  }

  if (Math.round(sample.tMs / DT_MS) % 5 === 0 || events.length > 0) {
    els.hudSpeed.textContent = Math.round(sample.speedKmh);
    els.hudLinG.textContent = telemetry.linG.toFixed(2);
    els.hudPeakG.textContent = peakGSession.toFixed(2);
    els.hudTilt.innerHTML = `${Math.round(maxTiltSession)}&deg;`;
    els.hudClock.textContent = `t = ${simSec.toFixed(1)} s`;
    els.hudCoords.innerHTML = `${sample.lat.toFixed(5)}, ${sample.lon.toFixed(5)} &middot; Heading ${Math.round(sample.headingDeg)}&deg;`;
    updateHudOverlay(sample.tMs);
    renderCorridorMap();
    renderWaveform();
  }
}

function tick(now) {
  if (!playing) return;
  if (!lastFrameTime) lastFrameTime = now;
  const dt = Math.min(80, now - lastFrameTime) * Number(els.speedSelect.value || 1);
  lastFrameTime = now; accumMs += dt;
  while (accumMs >= DT_MS && sampleIndex < scenarioSamples.length) {
    handleSample(scenarioSamples[sampleIndex]); sampleIndex += 1; accumMs -= DT_MS;
  }
  if (sampleIndex >= scenarioSamples.length) {
    playing = false; els.playBtn.textContent = '\u25B6 Run Again';
    logEvent(`Scenario finished (${currentScenarioMeta.id})`, 'info', (sampleIndex * DT_MS) / 1000);
    return;
  }
  rafId = requestAnimationFrame(tick);
}

function resetSimulation() {
  playing = false; if (rafId) cancelAnimationFrame(rafId);
  sampleIndex = 0; accumMs = 0; lastFrameTime = 0; peakGSession = 0; maxTiltSession = 0;
  activeCrashId = null; activeWarnDistM = 0; waveHistory = []; mlWindow = [];
  detector.reset(); warner.reset();
  els.playBtn.textContent = '\u25B6 Run Scenario'; els.eventLog.innerHTML = '';
  updatePayloadUi(null);
  updateLiveMlBars({ label: 'STANDBY', confidence: 0, probs: { NORMAL_ROAD: 0, ROUGH_OR_HARSH: 0, PHONE_DROP: 0, SEVERE_CRASH: 0 } });
  currentScenarioMeta = SCENARIO_CATALOG.find((s) => s.id === els.scenarioSelect.value) || SCENARIO_CATALOG[0];
  els.scenarioDesc.innerHTML = `<strong>${currentScenarioMeta.category.toUpperCase()}</strong>: ${currentScenarioMeta.description}`;
  networkDataOn = currentScenarioMeta.networkAvailable !== false; updateNetworkUi();
  scenarioSamples = generateScenario(currentScenarioMeta.id, 2027);
  if (scenarioSamples.length) {
    const s0 = scenarioSamples[0];
    currentPos = { lat: s0.lat, lon: s0.lon, headingDeg: s0.headingDeg, speedKmh: s0.speedKmh };
    els.hudSpeed.textContent = Math.round(s0.speedKmh);
    els.hudCoords.innerHTML = `${s0.lat.toFixed(5)}, ${s0.lon.toFixed(5)} &middot; Heading ${Math.round(s0.headingDeg)}&deg;`;
  }
  els.hudLinG.textContent = '0.00'; els.hudPeakG.textContent = '0.00'; els.hudTilt.innerHTML = '0&deg;'; els.hudClock.textContent = 't = 0.0 s';
  els.warningBanner.className = 'warning-banner safe'; els.warnTitle.textContent = 'Road Ahead Clear';
  els.warnMain.textContent = 'Monitoring mapped & reported speed breakers along corridor.';
  updateHudOverlay(0); renderCorridorMap(); renderWaveform();
  logEvent(`Loaded scenario: ${currentScenarioMeta.title}`, 'info', 0);
}

function renderFixList() {
  const p1 = fixList.filter((r) => r.priorityBand === 'P1_URGENT').length;
  const unmapped = fixList.filter((r) => !r.mappedBreakerId).length;
  const crashes = fixList.reduce((a, r) => a + r.crashCount, 0);
  const jolts = fixList.reduce((a, r) => a + r.joltCount, 0);
  els.authKpis.innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Active Clusters</div><div class="kpi-value">${fixList.length}</div><div class="kpi-sub">45 m Haversine radius</div></div>
    <div class="kpi-card"><div class="kpi-label">P1 Urgent Fixes</div><div class="kpi-value" style="color:var(--red);">${p1}</div><div class="kpi-sub">Priority score &ge; 75</div></div>
    <div class="kpi-card"><div class="kpi-label">Unmapped Hotspots</div><div class="kpi-value" style="color:var(--amber);">${unmapped}</div><div class="kpi-sub">Repeat harsh jolts</div></div>
    <div class="kpi-card"><div class="kpi-label">Crashes / Jolts</div><div class="kpi-value" style="color:var(--teal);">${crashes} / ${jolts}</div><div class="kpi-sub">Combined telemetry feed</div></div>`;
  els.fixListBody.innerHTML = fixList.map((r) => {
    const col = r.priorityBand === 'P1_URGENT' ? '#ef4444' : r.priorityBand === 'P2_HIGH' ? '#f59e0b' : '#14b8a6';
    return `<tr>
      <td><span class="band-badge band-${r.priorityBand}">${r.priorityBand.replace('_', ' ')}</span>
      <div style="margin-top:5px;"><span class="score-bar"><span class="score-fill" style="width:${r.priorityScore}%; background:${col};"></span></span><strong style="font-family:var(--mono);">${r.priorityScore}</strong></div></td>
      <td><strong>${r.name}</strong><div class="card-note">${r.clusterId} &middot; ${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}${r.kmMarker ? ` &middot; KM ${r.kmMarker}` : ''}</div></td>
      <td>${r.marked ? '<span style="color:var(--teal);">Yes</span>' : '<span style="color:#fca5a5;">No</span>'}</td>
      <td style="font-family:var(--mono); font-weight:700;">${r.crashCount}</td>
      <td style="font-family:var(--mono);">${r.joltCount}</td>
      <td style="font-family:var(--mono);">${r.reportCount}</td>
      <td style="font-family:var(--mono);">${r.fireFlagCount}/${r.trappedFlagCount}</td>
      <td style="font-family:var(--mono);">${r.peakGMax.toFixed(2)} g</td>
      <td style="font-family:var(--mono);">${r.avgApproachSpeedKmh} km/h</td>
      <td style="font-size:0.74rem; color:#cbd5e1;">${r.recommendedActions.join('<br/>')}</td>
    </tr>`;
  }).join('');
}

async function loadBenchmarks() {
  try {
    const data = await (await fetch('/api/benchmarks')).json();
    const cs = data.coreSummary, as = data.allSummary, sk = data.soak1000Km;
    els.benchKpis.innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Core 12 Scenarios</div><div class="kpi-value" style="color:var(--teal);">${cs.tp + cs.tn}/${cs.total}</div><div class="kpi-sub">P=${cs.precision.toFixed(2)} · R=${cs.recall.toFixed(2)} (synthetic)</div></div>
      <div class="kpi-card"><div class="kpi-label">All 14 (incl. 2 Limits)</div><div class="kpi-value" style="color:var(--amber);">${as.tp + as.tn}/${as.total}</div><div class="kpi-sub">Honest edge ${(as.accuracy * 100).toFixed(1)}%</div></div>
      <div class="kpi-card"><div class="kpi-label">Crash-to-Alert Time</div><div class="kpi-value" style="color:var(--blue);">${cs.meanLatencySec}s</div><div class="kpi-sub">Target &le;30s (+2&ndash;8s live SMS)</div></div>
      <div class="kpi-card"><div class="kpi-label">Soak False Alarms</div><div class="kpi-value" style="color:var(--teal);">${sk.falseAlarmsPer1000Km}</div><div class="kpi-sub">per ${sk.distanceKm} km virtual soak</div></div>`;
    els.ablationBody.innerHTML = data.ablation.map((a) => `<tr>
      <td style="font-family:var(--mono); font-weight:700;">${a.thresholdG.toFixed(1)} g${a.thresholdG === 4.2 ? ' (default)' : ''}</td>
      <td style="font-family:var(--mono);">${a.tp}</td><td style="font-family:var(--mono);">${a.tn}</td>
      <td style="font-family:var(--mono);">${a.fp}</td><td style="font-family:var(--mono);">${a.fn}</td>
      <td style="font-family:var(--mono);">${(a.precision * 100).toFixed(1)}%</td>
      <td style="font-family:var(--mono);">${(a.recall * 100).toFixed(1)}%</td>
      <td style="font-family:var(--mono);">${(a.accuracy * 100).toFixed(1)}%</td></tr>`).join('');
    els.soakMetaNote.textContent = `${sk.totalSamples.toLocaleString()} samples in ${(sk.computeTimeMs / 1000).toFixed(2)}s`;
    els.soakDetails.innerHTML = `
      <div><strong>Virtual Distance:</strong> ${sk.distanceKm} km (16.7 hrs @ 60 km/h avg)</div>
      <div><strong>Injected Non-Crash Events:</strong> ${sk.injectedEvents.pothole} potholes, ${sk.injectedEvents.breaker} harsh breakers, ${sk.injectedEvents.hardBrake} hard brakes, ${sk.injectedEvents.phoneDrop} phone drops</div>
      <div><strong>Candidates Evaluated:</strong> ${sk.impactCandidatesEvaluated} &rarr; <strong style="color:var(--teal);">${sk.falseAlarmsTriggered} false SOS alarms</strong></div>
      <div><strong>Rejection Breakdown:</strong> <code>${JSON.stringify(sk.rejectionBreakdown)}</code></div>
      <div><strong>Harsh Jolts Logged:</strong> <strong style="color:var(--amber);">${sk.harshJoltsLoggedForFixList}</strong></div>`;
    els.scenarioTableBody.innerHTML = data.scenarios.map((r) => `<tr>
      <td><span class="band-badge ${r.correct ? 'band-PASS' : 'band-LIMIT'}">${r.correct ? 'PASS' : 'LIMIT'}</span></td>
      <td><strong>${r.title}</strong><div class="card-note">${r.id}</div></td><td>${r.category}</td>
      <td style="font-family:var(--mono);">${r.peakLinG} g</td>
      <td>${r.warningTriggered ? '<span style="color:var(--amber);">Yes</span>' : 'No'}</td>
      <td>${r.detectedCrash ? '<span style="color:#fca5a5;">Yes</span>' : 'No'}</td>
      <td style="font-family:var(--mono);">${r.alertLatencySec !== null ? `${r.alertLatencySec}s` : '—'}</td>
      <td style="font-family:var(--mono);">${r.smsChars !== null ? `${r.smsChars}c` : '—'}</td>
      <td style="font-size:0.74rem; color:#cbd5e1;">${r.rejectedReason || (r.correct ? 'Matched label' : r.category === 'boundary_miss' ? 'Below 4.2g car thr' : 'Free-fall + 72° tilt')}</td></tr>`).join('');
  } catch (e) { console.error(e); }
}

// Tab 3: ML Model & Real Data
const SLIDER_SPECS = [
  ['peak_lin_g', 'Peak Linear G', 0, 12, 0.1, 0.45],
  ['mean_lin_g', 'Mean Linear G', 0, 3, 0.02, 0.09],
  ['std_lin_g', 'Std Linear G', 0, 3, 0.02, 0.07],
  ['peak_vert_ratio', 'Peak Vert Ratio', 0, 1, 0.02, 0.65],
  ['rms_gyro_dps', 'RMS Gyro (deg/s)', 0, 180, 1, 6],
  ['peak_gyro_dps', 'Peak Gyro (deg/s)', 0, 400, 2, 14],
  ['freefall_frac', 'Free-Fall Frac', 0, 0.4, 0.01, 0.0],
  ['high_g_frac', 'High-G Frac (>=2.2g)', 0, 0.4, 0.01, 0.0],
  ['max_jerk_gs', 'Max Jerk (g/s)', 0, 400, 2, 8],
  ['tilt_change_deg', 'Tilt Change (deg)', 0, 180, 1, 2],
];

function evalSliderModel() {
  const vals = SLIDER_SPECS.map(([id]) => Number(document.getElementById(`sl_${id}`).value));
  for (const [id] of SLIDER_SPECS) {
    document.getElementById(`sv_${id}`).textContent = document.getElementById(`sl_${id}`).value;
  }
  const pred = predictFeatures(vals, mlModel);
  const col = pred.label === 'SEVERE_CRASH' ? '#fca5a5' : pred.label === 'PHONE_DROP' ? '#c4b5fd' : pred.label === 'ROUGH_OR_HARSH' ? '#fde68a' : '#5eead4';
  els.mlTesterOutput.innerHTML = `Predicted: <strong style="color:${col};">${pred.label}</strong> (${(pred.confidence * 100).toFixed(1)}%) &nbsp;|&nbsp; ` +
    Object.entries(pred.probs).map(([k, v]) => `${k.split('_')[0]}=${(v * 100).toFixed(0)}%`).join(' · ');
}

function setSliderPreset(arr) {
  SLIDER_SPECS.forEach(([id], i) => { document.getElementById(`sl_${id}`).value = arr[i]; });
  evalSliderModel();
}

async function loadMlTab() {
  try {
    const { metrics, india } = await (await fetch('/api/model')).json();
    const ro = metrics.realOnlyHoldout, hy = metrics.hybrid4ClassModel;
    els.mlKpis.innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Real-Only Holdout</div><div class="kpi-value" style="color:var(--teal);">${(ro.randomForestAccuracy * 100).toFixed(1)}%</div><div class="kpi-sub">RF vs ${(ro.logisticRegressionAccuracy * 100).toFixed(1)}% LogReg (${ro.testWindows} real unseen)</div></div>
      <div class="kpi-card"><div class="kpi-label">Real Driving Crash FPs</div><div class="kpi-value" style="color:var(--teal);">${ro.falseCrashAlarmsAcrossAllRealWindows}/${ro.totalRealWindows}</div><div class="kpi-sub">0 false crash alerts on real trips</div></div>
      <div class="kpi-card"><div class="kpi-label">4-Class Hybrid Acc</div><div class="kpi-value" style="color:var(--blue);">${(hy.accuracy * 100).toFixed(1)}%</div><div class="kpi-sub">Macro-F1 ${hy.macroF1.toFixed(3)} (${hy.modelJsonSizeKb} KB JSON)</div></div>
      <div class="kpi-card"><div class="kpi-label">MoRTH 2014 Defect</div><div class="kpi-value" style="color:var(--red);">${india.totals.roadDefectKilled.toLocaleString()}</div><div class="kpi-sub">killed (+${india.totals.poorLightKilled.toLocaleString()} poor light)</div></div>`;
    els.datasetCards.innerHTML = `
      <div class="limit-card" style="border-left-color:var(--teal);"><h4>1. Intelligent-Pothole-Detection (REAL)</h4>${metrics.datasets.intelligentPotholeDetection.files} smartphone driving files &rarr; <strong>${metrics.datasets.intelligentPotholeDetection.windows} windows</strong> (good vs bad/pothole roads with GPS speed).<div class="card-note">${metrics.datasets.intelligentPotholeDetection.repo}</div></div>
      <div class="limit-card" style="border-left-color:var(--teal);"><h4>2. driverBehaviorDataset (REAL)</h4>${metrics.datasets.driverBehaviorDataset.trips} Android Honda Civic trips (50&ndash;200 Hz) &rarr; <strong>${metrics.datasets.driverBehaviorDataset.windows} labeled windows</strong> (braking, sharp turns, normal).<div class="card-note">${metrics.datasets.driverBehaviorDataset.repo}</div></div>
      <div class="limit-card" style="border-left-color:var(--blue);"><h4>3. RoadAccidentsInIndia — MoRTH 2014 (REAL)</h4><strong>${india.statesCount} states/UTs</strong> raw CSV quantifying road-defect &amp; poor-light fatalities.<div class="card-note">${metrics.datasets.indiaMoRTH2014.repo}</div></div>
      <div class="limit-card" style="border-left-color:var(--amber);"><h4>4. Physics-Augmented Drop &amp; Crash Classes</h4>${metrics.datasets.physicsAugmented.phoneDropWindows} phone-drop + ${metrics.datasets.physicsAugmented.severeCrashWindows} crash/rollover 50 Hz windows (explicitly separated from real-only metrics; real <em>VZCrash</em> on HF is gated behind account approval).</div>`;
    els.indiaStatesBody.innerHTML = india.topStatesByRoadDefectKilled.map((s) => `<tr>
      <td><strong>${s.state}</strong></td>
      <td style="font-family:var(--mono);">${s.roadDefectAccidents.toLocaleString()}</td>
      <td style="font-family:var(--mono); color:#fca5a5; font-weight:700;">${s.roadDefectKilled.toLocaleString()}</td>
      <td style="font-family:var(--mono);">${s.poorLightAccidents.toLocaleString()}</td>
      <td style="font-family:var(--mono); color:#fde68a;">${s.poorLightKilled.toLocaleString()}</td></tr>`).join('');
  } catch (e) { console.error(e); }

  if (!els.mlSliders.children.length) {
    els.mlSliders.innerHTML = SLIDER_SPECS.map(([id, lbl, mn, mx, st, def]) => `
      <div class="slider-item">
        <label><span>${lbl}</span><strong id="sv_${id}">${def}</strong></label>
        <input type="range" id="sl_${id}" min="${mn}" max="${mx}" step="${st}" value="${def}" />
      </div>`).join('');
    for (const [id] of SLIDER_SPECS) document.getElementById(`sl_${id}`).addEventListener('input', evalSliderModel);
    document.getElementById('presetNormal').addEventListener('click', () => setSliderPreset([0.35, 0.08, 0.05, 0.72, 5, 11, 0, 0, 6, 1]));
    document.getElementById('presetRough').addEventListener('click', () => setSliderPreset([2.4, 0.34, 0.42, 0.85, 22, 68, 0, 0.02, 55, 6]));
    document.getElementById('presetDrop').addEventListener('click', () => setSliderPreset([6.8, 0.25, 0.75, 0.82, 48, 220, 0.14, 0.02, 290, 4]));
    document.getElementById('presetCrash').addEventListener('click', () => setSliderPreset([8.6, 0.95, 1.85, 0.18, 95, 240, 0, 0.12, 130, 128]));
  }
  evalSliderModel();
}

async function toggleLiveSensors() {
  if (liveMode) {
    liveMode = false; window.removeEventListener('devicemotion', onDeviceMotion);
    els.liveSensorsBtn.textContent = 'Use Phone Sensors';
    els.engineStatusPill.innerHTML = '<span class="dot pulse"></span>FSM + RF READY';
    resetSimulation(); return;
  }
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    const perm = await DeviceMotionEvent.requestPermission().catch(() => 'denied');
    if (perm !== 'granted') { logEvent('Motion sensor permission denied.', 'warn'); return; }
  }
  playing = false; if (rafId) cancelAnimationFrame(rafId);
  liveMode = true; detector.reset(); warner.reset();
  els.liveSensorsBtn.textContent = 'Stop Phone Sensors';
  els.engineStatusPill.innerHTML = '<span class="dot pulse"></span>LIVE PHONE SENSORS';
  if ('geolocation' in navigator) {
    navigator.geolocation.watchPosition((pos) => {
      currentPos.lat = pos.coords.latitude; currentPos.lon = pos.coords.longitude;
      currentPos.speedKmh = pos.coords.speed ? pos.coords.speed * 3.6 : 0;
      if (pos.coords.heading !== null && !Number.isNaN(pos.coords.heading)) currentPos.headingDeg = pos.coords.heading;
    }, () => {}, { enableHighAccuracy: true, maximumAge: 500 });
  }
  window.addEventListener('devicemotion', onDeviceMotion);
}

function onDeviceMotion(e) {
  if (!liveMode) return;
  const a = e.accelerationIncludingGravity || { x: 0, y: 0, z: 9.80665 };
  const r = e.rotationRate || { alpha: 0, beta: 0, gamma: 0 };
  handleSample({ tMs: performance.now(), ax: a.x || 0, ay: a.y || 0, az: a.z || 9.80665, gx: r.beta || 0, gy: r.gamma || 0, gz: r.alpha || 0, speedKmh: currentPos.speedKmh, lat: currentPos.lat, lon: currentPos.lon, headingDeg: currentPos.headingDeg });
}

function bindEvents() {
  for (const btn of document.querySelectorAll('.tab-btn')) {
    btn.addEventListener('click', () => {
      for (const b of document.querySelectorAll('.tab-btn')) b.classList.remove('active');
      for (const p of document.querySelectorAll('.tab-panel')) p.classList.remove('active');
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
      if (btn.dataset.tab === 'authority') renderFixList();
      if (btn.dataset.tab === 'benchmarks') loadBenchmarks();
      if (btn.dataset.tab === 'ml') loadMlTab();
    });
  }
  for (const cb of document.querySelectorAll('#videoChapters [data-seek]')) {
    cb.addEventListener('click', () => {
      if (els.demoVideo) { els.demoVideo.currentTime = Number(cb.dataset.seek); els.demoVideo.play().catch(() => {}); }
    });
  }
  els.scenarioSelect.addEventListener('change', resetSimulation);
  els.resetBtn.addEventListener('click', resetSimulation);
  els.playBtn.addEventListener('click', () => {
    if (liveMode) toggleLiveSensors();
    if (playing) { playing = false; els.playBtn.textContent = '\u25B6 Resume'; return; }
    if (sampleIndex >= scenarioSamples.length) resetSimulation();
    playing = true; lastFrameTime = 0; els.playBtn.textContent = '\u23F8 Pause';
    rafId = requestAnimationFrame(tick);
  });
  els.profileSelect.addEventListener('change', () => {
    detector.setProfile(els.profileSelect.value);
    const vp = VEHICLE_PROFILES[els.profileSelect.value];
    els.waveThresholdNote.innerHTML = `Trigger: ${vp.impactThresholdG.toFixed(1)} g / ${vp.rolloverTiltDeg}&deg; rollover`;
    renderWaveform();
  });
  els.netToggleBtn.addEventListener('click', () => { networkDataOn = !networkDataOn; updateNetworkUi(); });
  els.voiceToggleBtn.addEventListener('click', () => { voiceEnabled = !voiceEnabled; els.voiceToggleBtn.textContent = voiceEnabled ? 'Voice: ON' : 'Voice: OFF'; });
  els.liveSensorsBtn.addEventListener('click', toggleLiveSensors);
  for (const btn of document.querySelectorAll('.flag-btn')) {
    btn.addEventListener('click', () => {
      const flags = detector.toggleFlag(btn.dataset.flag);
      btn.classList.toggle('selected', flags.includes(btn.dataset.flag));
      logEvent(`Hazard flag updated: [${flags.join(', ') || 'NONE'}]`, 'danger');
      if (detector.state === 'DISPATCHED' && activeCrashId) {
        const updated = outbox.updateFlags(activeCrashId, flags);
        if (updated) { updatePayloadUi(updated.payload); if (networkDataOn) postSos(updated.payload); }
      }
    });
  }
  els.cancelSosBtn.addEventListener('click', () => {
    if (detector.cancelCountdown()) { speakPrompt(getLanguagePack(els.langSelect.value).cancelled()); logEvent('User tapped "I AM OK" — SOS cancelled.', 'ok'); updateHudOverlay(0); }
  });
  els.sendNowBtn.addEventListener('click', () => { detector.resumeMonitoring(); updateHudOverlay(0); });
  els.reportBreakerBtn.addEventListener('click', () => {
    logEvent(`Reported harsh breaker at ${currentPos.lat.toFixed(5)}, ${currentPos.lon.toFixed(5)}`, 'warn');
    postEvent({ type: 'breaker_report', lat: currentPos.lat, lon: currentPos.lon, peakG: 0, speedKmh: Math.round(currentPos.speedKmh), breakerId: findNearestBreakerId(currentPos.lat, currentPos.lon), night: true, note: 'Driver quick-reported unmarked breaker', source: 'user_report' });
  });
  els.jumpToSosBtn.addEventListener('click', () => {
    const simNow = (sampleIndex * DT_MS) || 0;
    detector.state = 'COUNTDOWN'; detector.countdownStartMs = simNow; detector.countdownExpiresMs = simNow + 10000;
    detector.selectedFlags.clear();
    detector.lastCrashReport = { crashId: `CB-MAN-${Date.now().toString().slice(-4)}`, impactStartMs: simNow, detectedAtMs: simNow, lat: currentPos.lat, lon: currentPos.lon, headingDeg: currentPos.headingDeg, peakG: 0, deltaVMs: 0, rollover: false, tiltDeg: 0, speedBeforeKmh: currentPos.speedKmh, speedAfterKmh: 0, confidence: 1.0, reason: 'MANUAL_SOS', flags: [], vehicleProfile: detector.profile.id };
    playing = true; lastFrameTime = 0; if (sampleIndex >= scenarioSamples.length) sampleIndex = 0;
    updateHudOverlay(simNow); rafId = requestAnimationFrame(tick);
  });
  els.flushOutboxBtn.addEventListener('click', () => {
    for (const item of outbox.flush({ dataAvailable: networkDataOn, smsAvailable: true })) {
      logEvent(`Flushed ${item.id} via ${item.channelUsed}`, 'ok'); postSos(item.payload);
    }
    updateOutboxUi();
  });
  els.resetEventsBtn.addEventListener('click', async () => {
    const res = await fetch('/api/events', { method: 'DELETE' }).catch(() => null) || await fetch('/api/events/reset', { method: 'POST' });
    if (res && res.ok) { fixList = (await res.json()).fixList; renderFixList(); renderCorridorMap(); }
  });
}

async function init() {
  for (const s of SCENARIO_CATALOG) {
    const opt = document.createElement('option'); opt.value = s.id; opt.textContent = s.title; els.scenarioSelect.appendChild(opt);
  }
  bindEvents();
  const [corrRes, evtRes, modelObj] = await Promise.all([
    fetch('/api/corridor'), fetch('/api/events'), loadMlModel().catch(() => null),
  ]);
  mlModel = modelObj;
  corridor = await corrRes.json();
  fixList = (await evtRes.json()).fixList || [];
  warner = new BreakerWarningEngine(corridor.breakers);
  resetSimulation(); renderFixList(); loadBenchmarks(); loadMlTab();
}

init().catch((err) => console.error('CrashBeacon init failed:', err));
