// Multi-stage 50 Hz sensor-fusion crash & harsh-jolt detector.
// Runs identically in Node.js benchmarks and in the browser PWA.
//
// State machine:
//   NORMAL -> VERIFYING (2.5 s) -> COUNTDOWN (10 s) -> DISPATCHED | CANCELLED
// Non-crash vertical jolts (1.6 g - 4.0 g) are logged separately as harsh-jolt
// candidates for the crowdsourced Authority Road-Fix List.

export const G0 = 9.80665;

export const VEHICLE_PROFILES = {
  car: {
    id: 'car',
    label: 'Car / SUV',
    impactThresholdG: 4.2,
    candidateThresholdG: 3.1,
    rolloverTiltDeg: 58,
    rolloverGyroDegS: 190,
    minDeltaVMs: 4.2,
    joltLogMinG: 1.6,
  },
  two_wheeler: {
    id: 'two_wheeler',
    label: 'Two-Wheeler',
    impactThresholdG: 3.6,
    candidateThresholdG: 2.6,
    rolloverTiltDeg: 52,
    rolloverGyroDegS: 210,
    minDeltaVMs: 3.2,
    joltLogMinG: 1.5,
  },
  heavy_vehicle: {
    id: 'heavy_vehicle',
    label: 'Bus / Truck',
    impactThresholdG: 3.2,
    candidateThresholdG: 2.3,
    rolloverTiltDeg: 45,
    rolloverGyroDegS: 130,
    minDeltaVMs: 3.0,
    joltLogMinG: 1.3,
  },
};

export const DEFAULT_DETECTOR_CONFIG = {
  vehicleProfile: 'car',
  verifyWindowMs: 2500,          // Post-impact confirmation window (s)
  countdownMs: 10000,            // User "I am OK" cancel countdown (s)
  gravityAlpha: 0.96,            // Slow gravity low-pass at 50 Hz (~0.5 s time constant)
  freezeGravityAboveG: 2.2,      // Freeze LPF during high-G pulse so impacts aren't absorbed
  sustainedTiltTriggerDeg: 58,   // Slow embankment rollover trigger when paired with speed drop
  sustainedTiltHoldMs: 500,      // Must stay tilted for 500 ms before entering VERIFYING
  freeFallThresholdG: 0.35,      // Raw acceleration magnitude below this = free fall
  freeFallMinMs: 120,            // Minimum free-fall duration preceding drop spike
  freeFallLookbackMs: 400,       // Lookback window before candidate impact
  joltCooldownMs: 3000,          // Cooldown between logged harsh-jolt road events
  stillnessThresholdG: 0.30,     // Average linear G during final 1s of verify window
  speedDropConfirmRatio: 0.45,   // >=45% speed drop supports crash confirmation
  minPreSpeedForDropCheckKmh: 20,
  dispatchedResetMs: 5000,
};

function vecNorm(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z);
}

function angleBetweenDeg(ax, ay, az, bx, by, bz) {
  const na = vecNorm(ax, ay, az);
  const nb = vecNorm(bx, by, bz);
  if (na < 1e-6 || nb < 1e-6) return 0;
  const dot = (ax * bx + ay * by + az * bz) / (na * nb);
  const clamped = Math.max(-1, Math.min(1, dot));
  return (Math.acos(clamped) * 180) / Math.PI;
}

export class CrashDetector {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_DETECTOR_CONFIG, ...config };
    this.profile =
      VEHICLE_PROFILES[this.cfg.vehicleProfile] || VEHICLE_PROFILES.car;
    if (typeof config.impactThresholdG === 'number') {
      this.profile = { ...this.profile, impactThresholdG: config.impactThresholdG };
    }
    this.reset();
  }

  setProfile(profileId) {
    if (VEHICLE_PROFILES[profileId]) {
      this.cfg.vehicleProfile = profileId;
      this.profile = VEHICLE_PROFILES[profileId];
    }
  }

  reset() {
    this.state = 'NORMAL';
    this.gxLP = 0;
    this.gyLP = 0;
    this.gzLP = G0;
    this.gravityInitialized = false;
    this.prevLinMag = 0;
    this.prevTMs = null;

    // Sliding buffers for free-fall detection & pre-impact baseline
    this.rawRing = [];          // { tMs, rawG }
    this.gravRing = [];         // { tMs, x, y, z, speedKmh }

    // Active candidate verification state
    this.cand = null;
    this.countdownStartMs = null;
    this.countdownExpiresMs = null;
    this.selectedFlags = new Set();
    this.lastCrashReport = null;

    // Road-quality jolt tracking (separate from crash alarms)
    this.lastJoltMs = -1e9;
    this.pendingJolt = null;

    // Sustained slow-rollover tracking (for embankment slides with <3g peak)
    this.slowTiltStartMs = null;
  }

  /**
   * Process one 50 Hz IMU + GPS sample.
   * Returns an array of discrete events emitted on this tick:
   *   - { type: 'impact_candidate', ... }
   *   - { type: 'false_alarm_rejected', reason, ... }
   *   - { type: 'harsh_jolt', ... }
   *   - { type: 'countdown_started', ... }
   *   - { type: 'sos_dispatched', report }
   */
  ingest(sample) {
    const {
      tMs,
      ax = 0,
      ay = 0,
      az = G0,
      gx = 0,
      gy = 0,
      gz = 0,
      speedKmh = 0,
      lat = 0,
      lon = 0,
      headingDeg = 0,
    } = sample;

    const events = [];
    const dtSec =
      this.prevTMs !== null ? Math.max(0.005, Math.min(0.25, (tMs - this.prevTMs) / 1000)) : 0.02;
    this.prevTMs = tMs;

    // Compute linear accel against previous gravity estimate before updating LPF
    const rawLinX = ax - this.gxLP;
    const rawLinY = ay - this.gyLP;
    const rawLinZ = az - this.gzLP;
    const rawLinG = vecNorm(rawLinX, rawLinY, rawLinZ) / G0;

    if (!this.gravityInitialized) {
      this.gxLP = ax;
      this.gyLP = ay;
      this.gzLP = az;
      this.gravityInitialized = true;
    } else if (rawLinG < this.cfg.freezeGravityAboveG || this.state === 'VERIFYING') {
      // During VERIFYING we slowly track post-crash gravity orientation to measure settled tilt;
      // during an initial spike above freezeGravityAboveG we freeze LPF so peak G isn't attenuated.
      const a = this.state === 'VERIFYING' && rawLinG >= 2.2 ? 0.992 : this.cfg.gravityAlpha;
      this.gxLP = a * this.gxLP + (1 - a) * ax;
      this.gyLP = a * this.gyLP + (1 - a) * ay;
      this.gzLP = a * this.gzLP + (1 - a) * az;
    }

    const linX = ax - this.gxLP;
    const linY = ay - this.gyLP;
    const linZ = az - this.gzLP;
    const linMagMs2 = vecNorm(linX, linY, linZ);
    const linG = linMagMs2 / G0;
    const horizG = Math.sqrt(linX * linX + linY * linY) / G0;
    const vertG = Math.abs(linZ) / G0;
    const rawG = vecNorm(ax, ay, az) / G0;
    const gyroMag = vecNorm(gx, gy, gz);
    const jerkGs = Math.abs(linG - this.prevLinMag) / dtSec;
    this.prevLinMag = linG;

    // Maintain short ring buffers for pre-impact gravity baseline & free-fall check
    this.rawRing.push({ tMs, rawG });
    while (this.rawRing.length && tMs - this.rawRing[0].tMs > this.cfg.freeFallLookbackMs + 100) {
      this.rawRing.shift();
    }

    this.gravRing.push({ tMs, x: this.gxLP, y: this.gyLP, z: this.gzLP, speedKmh });
    while (this.gravRing.length && tMs - this.gravRing[0].tMs > 2600) {
      this.gravRing.shift();
    }

    const telemetry = {
      tMs,
      linG: Number(linG.toFixed(3)),
      linX: Number((linX / G0).toFixed(4)),
      linY: Number((linY / G0).toFixed(4)),
      linZ: Number((linZ / G0).toFixed(4)),
      gxLP: Number((this.gxLP / G0).toFixed(4)),
      gyLP: Number((this.gyLP / G0).toFixed(4)),
      gzLP: Number((this.gzLP / G0).toFixed(4)),
      horizG: Number(horizG.toFixed(3)),
      vertG: Number(vertG.toFixed(3)),
      rawG: Number(rawG.toFixed(3)),
      gyroMagDegS: Number(gyroMag.toFixed(1)),
      jerkGs: Number(jerkGs.toFixed(1)),
      speedKmh: Number(speedKmh.toFixed(1)),
      state: this.state,
    };

    if (this.state === 'NORMAL') {
      // Slow-rollover check: compare raw gravity direction (when calm) against 3 s earlier
      let slowRollTriggered = false;
      const preSlow = this._getBaselineSample(tMs - 2000);
      const tiltVsRecentDeg =
        vecNorm(ax, ay, az) > 0.6 * G0 && vecNorm(ax, ay, az) < 1.6 * G0
          ? angleBetweenDeg(preSlow.x, preSlow.y, preSlow.z, ax, ay, az)
          : 0;
      const movingFastBefore = preSlow.speedKmh >= this.cfg.minPreSpeedForDropCheckKmh;
      const slowedEnough = preSlow.speedKmh > 0 && (preSlow.speedKmh - speedKmh) / preSlow.speedKmh >= 0.4;
      if (movingFastBefore && slowedEnough && tiltVsRecentDeg >= this.cfg.sustainedTiltTriggerDeg) {
        if (this.slowTiltStartMs === null) this.slowTiltStartMs = tMs;
        if (tMs - this.slowTiltStartMs >= this.cfg.sustainedTiltHoldMs) {
          slowRollTriggered = true;
        }
      } else {
        this.slowTiltStartMs = null;
      }

      // Check for crash candidate trigger
      if (
        linG >= this.profile.candidateThresholdG ||
        gyroMag >= this.profile.rolloverGyroDegS ||
        slowRollTriggered
      ) {
        const preSample = slowRollTriggered ? preSlow : this._getBaselineSample(tMs - 600);
        const freeFallMs = this._measureFreeFallMs(tMs);
        this.slowTiltStartMs = null;
        this.cand = {
          startMs: tMs,
          lat,
          lon,
          headingDeg,
          baseGrav: { x: preSample.x, y: preSample.y, z: preSample.z },
          speedBeforeKmh: Math.max(speedKmh, preSample.speedKmh),
          minSpeedAfterKmh: speedKmh,
          peakLinG: linG,
          peakHorizG: horizG,
          peakVertG: vertG,
          peakJerkGs: jerkGs,
          peakGyroDegS: gyroMag,
          highGSamples: linG >= 2.2 ? 1 : 0,
          deltaVAccumMs: linMagMs2 * dtSec,
          intRollDeg: gy * dtSec,
          intPitchDeg: gx * dtSec,
          maxTiltDeg: slowRollTriggered ? tiltVsRecentDeg : 0,
          freeFallMs,
          tailLinGs: [],
          lastLat: lat,
          lastLon: lon,
        };
        this.state = 'VERIFYING';
        events.push({ type: 'impact_candidate', tMs, peakLinG: linG, gyroMagDegS: gyroMag });
      } else if (linG >= this.profile.joltLogMinG) {
        // Track peak of moderate harsh jolt (speed breaker / pothole) for Authority Fix-List
        if (!this.pendingJolt) {
          this.pendingJolt = {
            startMs: tMs,
            peakG: linG,
            vertG,
            horizG,
            speedKmh,
            lat,
            lon,
          };
        } else {
          if (linG > this.pendingJolt.peakG) {
            this.pendingJolt.peakG = linG;
            this.pendingJolt.vertG = vertG;
            this.pendingJolt.horizG = horizG;
            this.pendingJolt.lat = lat;
            this.pendingJolt.lon = lon;
            this.pendingJolt.speedKmh = Math.max(this.pendingJolt.speedKmh, speedKmh);
          }
        }
      } else if (this.pendingJolt && tMs - this.pendingJolt.startMs >= 350) {
        if (tMs - this.lastJoltMs >= this.cfg.joltCooldownMs) {
          this.lastJoltMs = tMs;
          events.push({
            type: 'harsh_jolt',
            tMs: this.pendingJolt.startMs,
            lat: this.pendingJolt.lat,
            lon: this.pendingJolt.lon,
            peakG: Number(this.pendingJolt.peakG.toFixed(2)),
            speedKmh: Number(this.pendingJolt.speedKmh.toFixed(1)),
          });
        }
        this.pendingJolt = null;
      }
    } else if (this.state === 'VERIFYING') {
      const c = this.cand;
      c.peakLinG = Math.max(c.peakLinG, linG);
      c.peakHorizG = Math.max(c.peakHorizG, horizG);
      c.peakVertG = Math.max(c.peakVertG, vertG);
      c.peakJerkGs = Math.max(c.peakJerkGs, jerkGs);
      c.peakGyroDegS = Math.max(c.peakGyroDegS, gyroMag);
      c.minSpeedAfterKmh = Math.min(c.minSpeedAfterKmh, speedKmh);
      if (linG >= 2.2) c.highGSamples += 1;
      // Accumulate linear impulse proxy only over strong decelerating/impact samples (first 0.8s)
      if (tMs - c.startMs <= 800 && linG >= 1.5) {
        c.deltaVAccumMs += linMagMs2 * dtSec;
      }
      c.intRollDeg += gy * dtSec;
      c.intPitchDeg += gx * dtSec;
      c.lastLat = lat;
      c.lastLon = lon;

      const gravTiltDeg = angleBetweenDeg(
        c.baseGrav.x, c.baseGrav.y, c.baseGrav.z,
        this.gxLP, this.gyLP, this.gzLP
      );
      const gyroTiltDeg = Math.hypot(c.intRollDeg, c.intPitchDeg);
      c.maxTiltDeg = Math.max(c.maxTiltDeg, gravTiltDeg, gyroTiltDeg);

      const elapsed = tMs - c.startMs;
      if (elapsed >= this.cfg.verifyWindowMs - 1000) {
        c.tailLinGs.push(linG);
      }

      if (elapsed >= this.cfg.verifyWindowMs) {
        const verdict = this._classifyCandidate(c, speedKmh);
        if (verdict.isCrash) {
          this.state = 'COUNTDOWN';
          this.countdownStartMs = tMs;
          this.countdownExpiresMs = tMs + this.cfg.countdownMs;
          this.selectedFlags = new Set();
          this.lastCrashReport = {
            crashId: `CB-${Math.round(c.startMs)}`,
            impactStartMs: c.startMs,
            detectedAtMs: tMs,
            lat: c.lastLat,
            lon: c.lastLon,
            headingDeg: c.headingDeg,
            peakG: c.peakLinG,
            peakHorizG: c.peakHorizG,
            peakVertG: c.peakVertG,
            deltaVMs: c.deltaVAccumMs,
            rollover: verdict.rollover,
            tiltDeg: c.maxTiltDeg,
            speedBeforeKmh: c.speedBeforeKmh,
            speedAfterKmh: speedKmh,
            confidence: verdict.confidence,
            reason: verdict.reason,
            flags: [],
            vehicleProfile: this.profile.id,
          };
          events.push({
            type: 'countdown_started',
            tMs,
            expiresAtMs: this.countdownExpiresMs,
            report: { ...this.lastCrashReport },
          });
        } else {
          // Non-crash vertical bump (e.g. harsh speed breaker / pothole) feeds road-fix list
          if (
            verdict.reason === 'BREAKER_OR_POTHOLE' &&
            c.peakLinG >= this.profile.joltLogMinG &&
            tMs - this.lastJoltMs >= this.cfg.joltCooldownMs
          ) {
            this.lastJoltMs = tMs;
            events.push({
              type: 'harsh_jolt',
              tMs: c.startMs,
              lat: c.lat,
              lon: c.lon,
              peakG: Number(c.peakLinG.toFixed(2)),
              speedKmh: Number(c.speedBeforeKmh.toFixed(1)),
            });
          }
          events.push({
            type: 'false_alarm_rejected',
            tMs,
            reason: verdict.reason,
            peakLinG: Number(c.peakLinG.toFixed(2)),
            peakHorizG: Number(c.peakHorizG.toFixed(2)),
            peakVertG: Number(c.peakVertG.toFixed(2)),
            maxTiltDeg: Math.round(c.maxTiltDeg),
            speedDropRatio: Number(verdict.speedDropRatio.toFixed(2)),
            freeFallMs: Math.round(c.freeFallMs),
          });
          this.state = 'NORMAL';
          this.cand = null;
        }
      }
    } else if (this.state === 'COUNTDOWN') {
      if (tMs >= this.countdownExpiresMs) {
        this.state = 'DISPATCHED';
        const dispatchedReport = {
          ...this.lastCrashReport,
          dispatchedAtMs: tMs,
          detectionToDispatchSec: (tMs - this.lastCrashReport.impactStartMs) / 1000,
          flags: [...this.selectedFlags],
        };
        this.lastCrashReport = dispatchedReport;
        events.push({ type: 'sos_dispatched', tMs, report: dispatchedReport });
      }
    }

    telemetry.state = this.state;
    return { telemetry, events };
  }

  cancelCountdown() {
    if (this.state === 'COUNTDOWN') {
      this.state = 'CANCELLED';
      this.cand = null;
      return true;
    }
    return false;
  }

  resumeMonitoring() {
    this.state = 'NORMAL';
    this.cand = null;
    this.countdownStartMs = null;
    this.countdownExpiresMs = null;
    this.selectedFlags.clear();
  }

  toggleFlag(flag) {
    if (this.selectedFlags.has(flag)) {
      this.selectedFlags.delete(flag);
    } else {
      this.selectedFlags.add(flag);
    }
    if (this.lastCrashReport) {
      this.lastCrashReport.flags = [...this.selectedFlags];
    }
    return [...this.selectedFlags];
  }

  getRemainingCountdownMs(nowMs) {
    if (this.state !== 'COUNTDOWN' || this.countdownExpiresMs === null) return 0;
    return Math.max(0, this.countdownExpiresMs - nowMs);
  }

  _getBaselineSample(targetMs) {
    let best = this.gravRing[0] || { x: 0, y: 0, z: G0, speedKmh: 0 };
    for (const s of this.gravRing) {
      if (s.tMs <= targetMs) best = s;
      else break;
    }
    return best;
  }

  _measureFreeFallMs(nowMs) {
    const startCutoff = nowMs - this.cfg.freeFallLookbackMs;
    let totalMs = 0;
    let prevT = null;
    for (const s of this.rawRing) {
      if (s.tMs < startCutoff || s.tMs > nowMs) continue;
      if (s.rawG < this.cfg.freeFallThresholdG) {
        if (prevT !== null) totalMs += Math.min(40, s.tMs - prevT);
        else totalMs += 20;
      }
      prevT = s.tMs;
    }
    return totalMs;
  }

  _classifyCandidate(c, currentSpeedKmh) {
    const speedDropRatio =
      c.speedBeforeKmh >= this.cfg.minPreSpeedForDropCheckKmh
        ? Math.max(0, (c.speedBeforeKmh - Math.min(currentSpeedKmh, c.minSpeedAfterKmh)) / c.speedBeforeKmh)
        : 0;

    const tailAvgG =
      c.tailLinGs.length > 0
        ? c.tailLinGs.reduce((sum, v) => sum + v, 0) / c.tailLinGs.length
        : 0;
    const postStill =
      tailAvgG <= this.cfg.stillnessThresholdG &&
      (c.speedBeforeKmh < this.cfg.minPreSpeedForDropCheckKmh || currentSpeedKmh <= 12);

    const rollover =
      c.maxTiltDeg >= this.profile.rolloverTiltDeg ||
      (c.peakGyroDegS >= this.profile.rolloverGyroDegS && c.maxTiltDeg >= 40);

    // Guard 1: Free-fall preceded phone drop with brief spike and vehicle keeps moving
    if (
      c.freeFallMs >= this.cfg.freeFallMinMs &&
      c.highGSamples <= 5 &&
      speedDropRatio < 0.35 &&
      !rollover
    ) {
      return { isCrash: false, rollover: false, confidence: 0.08, reason: 'PHONE_DROP', speedDropRatio };
    }

    // Guard 2: Vertical-dominant pothole / harsh speed breaker where vehicle keeps moving upright
    if (
      c.peakHorizG < 2.2 &&
      c.peakVertG >= 1.5 &&
      speedDropRatio < 0.32 &&
      !rollover &&
      c.peakLinG < 6.5
    ) {
      return { isCrash: false, rollover: false, confidence: 0.14, reason: 'BREAKER_OR_POTHOLE', speedDropRatio };
    }

    // Guard 3: Hard braking or sudden swerve without impact/rollover
    if (c.peakLinG < this.profile.impactThresholdG && !rollover) {
      return { isCrash: false, rollover: false, confidence: 0.18, reason: 'HARD_BRAKE_OR_NOISE', speedDropRatio };
    }

    // Guard 4: Short single-sample spike (<40ms) with no speed drop and no rollover
    if (c.highGSamples <= 1 && speedDropRatio < 0.35 && !rollover && c.deltaVAccumMs < 2.0) {
      return { isCrash: false, rollover: false, confidence: 0.22, reason: 'TRANSIENT_SPIKE', speedDropRatio };
    }

    const strongImpact =
      c.peakLinG >= this.profile.impactThresholdG &&
      (c.highGSamples >= 2 || c.deltaVAccumMs >= this.profile.minDeltaVMs);
    const secondaryConfirm =
      speedDropRatio >= this.cfg.speedDropConfirmRatio ||
      postStill ||
      rollover;

    // Confidence fusion score (0..1)
    const impactScore = Math.min(1, c.peakLinG / (this.profile.impactThresholdG * 1.8));
    const deltaVScore = Math.min(1, c.deltaVAccumMs / (this.profile.minDeltaVMs * 2.0));
    const speedScore = Math.min(1, speedDropRatio / 0.75);
    const rollScore = rollover ? 1 : Math.min(0.8, c.maxTiltDeg / 80);
    const stillScore = postStill ? 1 : 0.15;
    const confidence =
      0.32 * impactScore +
      0.18 * deltaVScore +
      0.22 * speedScore +
      0.18 * rollScore +
      0.10 * stillScore;

    if (strongImpact && (secondaryConfirm || c.peakLinG >= 7.5)) {
      return {
        isCrash: true,
        rollover,
        confidence: Math.min(0.99, confidence),
        reason: rollover ? 'IMPACT_AND_ROLLOVER' : 'HIGH_G_IMPACT_CONFIRMED',
        speedDropRatio,
      };
    }

    if (rollover && (c.peakLinG >= 1.5 || speedDropRatio >= 0.35 || postStill)) {
      return {
        isCrash: true,
        rollover: true,
        confidence: Math.min(0.96, Math.max(0.72, confidence)),
        reason: 'ROLLOVER_DETECTED',
        speedDropRatio,
      };
    }

    return { isCrash: false, rollover: false, confidence, reason: 'LOW_SECONDARY_CONFIDENCE', speedDropRatio };
  }
}
