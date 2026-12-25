// SOS payload builder, GSM-7 compact SMS formatter (<160 chars),
// `sms:` URI helper, and offline-resilient delivery queue.
//
// IMPORTANT DEPLOYMENT NOTE:
// Direct dispatch to India's ERSS-112 requires state police / CDAC approval
// and onboarding. In the PoC and pilot, alerts use structured SMS fallback
// to pre-selected emergency contacts & volunteers while emitting the exact
// ERSS-112 compatible JSON packet for future API integration.

import { formatMapsUrl, formatOsmUrl } from './geo.js';

export const HAZARD_FLAGS = ['FIRE', 'TRAPPED', 'MEDICAL', 'MULTIPLE_VICTIMS'];

export function sanitizeFlags(flags = []) {
  const allowed = new Set(HAZARD_FLAGS);
  return [...new Set(flags.filter((f) => allowed.has(f)))];
}

export function buildSmsText({
  lat,
  lon,
  peakG,
  rollover,
  tiltDeg,
  speedBeforeKmh,
  flags = [],
  crashId,
}) {
  const cleanFlags = sanitizeFlags(flags);
  const flagShort = cleanFlags
    .map((f) => (f === 'MULTIPLE_VICTIMS' ? '2+OCC' : f === 'MEDICAL' ? 'MED' : f))
    .join(',');
  const tags = flagShort || 'UNCONFIRMED';
  const loc = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const g = `${Number(peakG).toFixed(1)}g`;
  const roll = rollover ? ` ROLL${Math.round(tiltDeg)}d` : '';
  const spd = `${Math.round(speedBeforeKmh)}kmh`;
  const idPart = crashId ? ` #${crashId.slice(-5)}` : '';

  // Keep strictly within single GSM-7 SMS segment (<=160 chars) so rural 2G sends cleanly.
  let sms = `CRASHBEACON SOS [${tags}]${idPart} ${loc} ${g}${roll} ${spd} maps.google.com/?q=${loc}`;
  if (sms.length > 160) {
    sms = `CRASH SOS [${tags}] ${loc} ${g}${roll} maps.google.com/?q=${loc}`;
  }
  return sms.slice(0, 160);
}

export function buildErss112Payload({
  crashId,
  timestampIso,
  lat,
  lon,
  headingDeg = 0,
  peakG = 0,
  deltaVMs = 0,
  rollover = false,
  tiltDeg = 0,
  speedBeforeKmh = 0,
  speedAfterKmh = 0,
  confidence = 0,
  flags = [],
  vehicleProfile = 'car',
  nearbyBreakerId = null,
  contacts = [],
  networkMode = 'data',
  detectionToDispatchSec = 0,
}) {
  const cleanFlags = sanitizeFlags(flags);
  const smsText = buildSmsText({
    lat,
    lon,
    peakG,
    rollover,
    tiltDeg,
    speedBeforeKmh,
    flags: cleanFlags,
    crashId,
  });

  const rescueAdvice = [];
  if (cleanFlags.includes('FIRE')) rescueAdvice.push('DISPATCH FIRE TENDER / EXTINGUISHER');
  if (cleanFlags.includes('TRAPPED')) rescueAdvice.push('DISPATCH HYDRAULIC CUTTER / EXTRICATION');
  if (cleanFlags.includes('MULTIPLE_VICTIMS')) rescueAdvice.push('MULTIPLE AMBULANCES / TRIAGE');
  if (cleanFlags.includes('MEDICAL')) rescueAdvice.push('TRAUMA / BLEEDING CONTROL KIT');

  return {
    schema: 'crashbeacon.erss112.draft.v1',
    integrationStatus: 'PILOT_SIMULATED — requires official ERSS-112 onboarding for live 112 routing',
    crashId,
    timestamp: timestampIso,
    location: {
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      headingDeg: Math.round(headingDeg),
      mapsUrl: formatMapsUrl(lat, lon),
      osmUrl: formatOsmUrl(lat, lon),
    },
    kinematics: {
      vehicleProfile,
      peakLinearG: Number(peakG.toFixed(2)),
      estimatedDeltaVMs: Number(deltaVMs.toFixed(2)),
      rolloverDetected: Boolean(rollover),
      maxTiltDeg: Math.round(tiltDeg),
      speedBeforeKmh: Math.round(speedBeforeKmh),
      speedAfterKmh: Math.round(speedAfterKmh),
      detectionConfidence: Number(confidence.toFixed(3)),
    },
    hazards: {
      flags: cleanFlags,
      rescueEquipmentHints: rescueAdvice,
    },
    context: {
      nearbyBreakerId,
      detectionToDispatchSec: Number(detectionToDispatchSec.toFixed(2)),
      networkMode,
    },
    smsFallback: {
      body: smsText,
      charCount: smsText.length,
      singleGsm7Segment: smsText.length <= 160,
      recipients: contacts,
      smsUri: contacts.length
        ? `sms:${contacts.map((c) => c.phone).join(',')}?body=${encodeURIComponent(smsText)}`
        : `sms:?body=${encodeURIComponent(smsText)}`,
    },
  };
}

export class OfflineOutbox {
  constructor() {
    this.queue = [];
  }

  enqueue(payload, networkAvailable = true) {
    const entry = {
      id: payload.crashId,
      payload,
      status: networkAvailable ? 'DELIVERED_DATA' : 'QUEUED_SMS_PENDING',
      attempts: 1,
      channelUsed: networkAvailable ? 'DATA_API_SIMULATED' : 'NONE_OFFLINE',
      queuedAt: new Date().toISOString(),
      deliveredAt: networkAvailable ? new Date().toISOString() : null,
      history: [
        networkAvailable
          ? 'Dispatched via primary data API (simulated) + SMS fallback ready'
          : 'No mobile data — held in local outbox for SMS / reconnect burst',
      ],
    };
    this.queue.push(entry);
    return entry;
  }

  flush({ dataAvailable = false, smsAvailable = true } = {}) {
    const updated = [];
    for (const item of this.queue) {
      if (item.status === 'DELIVERED_DATA' || item.status === 'DELIVERED_SMS') continue;
      item.attempts += 1;
      if (dataAvailable) {
        item.status = 'DELIVERED_DATA';
        item.channelUsed = 'DATA_API_SIMULATED';
        item.deliveredAt = new Date().toISOString();
        item.history.push(`Attempt ${item.attempts}: flushed over mobile data`);
        updated.push(item);
      } else if (smsAvailable) {
        item.status = 'DELIVERED_SMS';
        item.channelUsed = 'GSM_SMS_FALLBACK';
        item.deliveredAt = new Date().toISOString();
        item.history.push(`Attempt ${item.attempts}: sent 1-segment GSM-7 SMS fallback`);
        updated.push(item);
      } else {
        item.history.push(`Attempt ${item.attempts}: still no signal; retained in outbox`);
      }
    }
    return updated;
  }

  updateFlags(crashId, newFlags) {
    const entry = this.queue.find((q) => q.id === crashId);
    if (!entry) return null;
    const p = entry.payload;
    entry.payload = buildErss112Payload({
      crashId: p.crashId,
      timestampIso: new Date().toISOString(),
      lat: p.location.lat,
      lon: p.location.lon,
      headingDeg: p.location.headingDeg,
      peakG: p.kinematics.peakLinearG,
      deltaVMs: p.kinematics.estimatedDeltaVMs,
      rollover: p.kinematics.rolloverDetected,
      tiltDeg: p.kinematics.maxTiltDeg,
      speedBeforeKmh: p.kinematics.speedBeforeKmh,
      speedAfterKmh: p.kinematics.speedAfterKmh,
      confidence: p.kinematics.detectionConfidence,
      flags: newFlags,
      vehicleProfile: p.kinematics.vehicleProfile,
      nearbyBreakerId: p.context.nearbyBreakerId,
      contacts: p.smsFallback.recipients,
      networkMode: p.context.networkMode,
      detectionToDispatchSec: p.context.detectionToDispatchSec,
    });
    entry.history.push(`Follow-up hazard update dispatched: [${sanitizeFlags(newFlags).join(', ') || 'NONE'}]`);
    return entry;
  }

  getAll() {
    return [...this.queue];
  }
}
