// Speed-adaptive ahead-of-breaker warning engine.
// Computes physical stopping distance plus reaction margin so fast highway
// vehicles get warned earlier than slow city vehicles, while heading-cone
// checks suppress opposite-carriageway or parallel-road false prompts.

import { haversineMeters, isAheadWithinCone, smallestAngleDiffDeg } from './geo.js';
import { getLanguagePack } from './i18n.js';

export const DEFAULT_WARNING_CONFIG = {
  reactionTimeSec: 1.8,        // Perception + brake initiation (conservative night highway value)
  comfortDecelMs2: 3.4,        // Smooth braking deceleration (~0.35g, avoiding panic lockup)
  safetyBufferMeters: 25,      // Extra lead distance before breaker face
  minWarnMeters: 45,           // Never warn below this on slow approaches
  maxWarnMeters: 260,          // Cap lookahead to keep alerts relevant
  approachConeHalfDeg: 40,     // Target must sit ahead inside +/-40 deg cone
  headingMatchTolDeg: 55,      // For one-way breakers, align travel direction
  minSpeedKmhToWarn: 18,       // Don't nag when creeping in traffic
  cooldownMs: 20000,           // Suppress duplicate prompt for same breaker
  resetDistanceMeters: 35,     // Once past breaker + outside cone, mark cleared
};

export function computeWarningDistanceMeters(speedKmh, recommendedSpeedKmh = 25, cfg = DEFAULT_WARNING_CONFIG) {
  const v = Math.max(0, speedKmh) / 3.6;
  const vTarget = Math.max(0, recommendedSpeedKmh) / 3.6;
  if (v <= vTarget + 1.0) {
    return cfg.minWarnMeters;
  }
  const reactionDist = v * cfg.reactionTimeSec;
  const brakingDist = (v * v - vTarget * vTarget) / (2 * cfg.comfortDecelMs2);
  const raw = reactionDist + brakingDist + cfg.safetyBufferMeters;
  return Math.max(cfg.minWarnMeters, Math.min(cfg.maxWarnMeters, raw));
}

export class BreakerWarningEngine {
  constructor(breakers = [], config = {}) {
    this.breakers = breakers;
    this.cfg = { ...DEFAULT_WARNING_CONFIG, ...config };
    this.lastWarnedAt = new Map();
    this.activeWarning = null;
  }

  setBreakers(breakers) {
    this.breakers = breakers;
  }

  reset() {
    this.lastWarnedAt.clear();
    this.activeWarning = null;
  }

  /**
   * Evaluates vehicle GPS state against known breakers.
   * Returns { triggered: boolean, warning: object|null, nearestAhead: object|null }
   */
  evaluate({ lat, lon, headingDeg, speedKmh, timestampMs, lang = 'en' }) {
    let nearestAhead = null;
    let triggerCandidate = null;

    for (const b of this.breakers) {
      const dist = haversineMeters(lat, lon, b.lat, b.lon);
      if (dist > this.cfg.maxWarnMeters + 60) continue;

      if (!b.bidirectional && typeof b.headingDeg === 'number') {
        if (smallestAngleDiffDeg(headingDeg, b.headingDeg) > this.cfg.headingMatchTolDeg) {
          continue;
        }
      }

      const ahead = isAheadWithinCone(
        lat, lon, headingDeg, b.lat, b.lon, this.cfg.approachConeHalfDeg
      );
      if (!ahead) continue;

      const warnDist = computeWarningDistanceMeters(speedKmh, b.recommendedSpeedKmh || 25, this.cfg);
      const speedExcessKmh = Math.max(0, speedKmh - (b.recommendedSpeedKmh || 25));

      const candidate = {
        breaker: b,
        distanceMeters: Number(dist.toFixed(1)),
        warnThresholdMeters: Number(warnDist.toFixed(1)),
        speedKmh: Number(speedKmh.toFixed(1)),
        recommendedSpeedKmh: b.recommendedSpeedKmh || 25,
        speedExcessKmh: Number(speedExcessKmh.toFixed(1)),
        urgency: speedExcessKmh >= 30 || !b.marked ? 'high' : speedExcessKmh >= 12 ? 'medium' : 'low',
        timeToImpactSec: speedKmh > 1 ? Number((dist / (speedKmh / 3.6)).toFixed(1)) : null,
      };

      if (!nearestAhead || dist < nearestAhead.distanceMeters) {
        nearestAhead = candidate;
      }

      if (
        speedKmh >= this.cfg.minSpeedKmhToWarn &&
        speedExcessKmh >= 5 &&
        dist <= warnDist &&
        dist >= 12
      ) {
        if (!triggerCandidate || dist < triggerCandidate.distanceMeters) {
          triggerCandidate = candidate;
        }
      }
    }

    if (this.activeWarning) {
      const activeDist = haversineMeters(
        lat, lon, this.activeWarning.breaker.lat, this.activeWarning.breaker.lon
      );
      const stillAhead = isAheadWithinCone(
        lat, lon, headingDeg,
        this.activeWarning.breaker.lat,
        this.activeWarning.breaker.lon,
        this.cfg.approachConeHalfDeg + 15
      );
      if (!stillAhead && activeDist > this.cfg.resetDistanceMeters * 0.4) {
        this.activeWarning = null;
      }
    }

    if (triggerCandidate) {
      const bId = triggerCandidate.breaker.id;
      const last = this.lastWarnedAt.get(bId);
      const cooledDown = last === undefined || timestampMs - last >= this.cfg.cooldownMs;

      const langPack = getLanguagePack(lang);
      const prompt = langPack.breakerWarning(
        triggerCandidate.distanceMeters,
        triggerCandidate.recommendedSpeedKmh,
        !triggerCandidate.breaker.marked
      );
      const warningObj = {
        ...triggerCandidate,
        prompt,
        triggeredAtMs: timestampMs,
      };

      if (cooledDown) {
        this.lastWarnedAt.set(bId, timestampMs);
        this.activeWarning = warningObj;
        return { triggered: true, warning: warningObj, nearestAhead };
      }
      this.activeWarning = { ...warningObj, triggeredAtMs: last };
      return { triggered: false, warning: this.activeWarning, nearestAhead };
    }

    return { triggered: false, warning: this.activeWarning, nearestAhead };
  }
}
