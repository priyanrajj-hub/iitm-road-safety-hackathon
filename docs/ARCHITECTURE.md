# CrashBeacon — Technical Architecture & Deployment Notes

## 1. Unified Single-Source Architecture

CrashBeacon executes the **exact same zero-dependency JavaScript ES modules** (`src/engine/*.js`) inside both:
1. The **mobile-first Progressive Web App** (`public/`), reading real smartphone `DeviceMotionEvent` + `Geolocation` (or deterministic 50 Hz physics replay in Evaluator mode).
2. The **Node.js benchmark & test harness** (`eval/benchmark.js`, `tests/engine.test.js`), guaranteeing that reported numbers match live app behavior.

```
[Phone IMU 50 Hz + GPS]  OR  [Physics Scenario Replay 50 Hz]
        |
        +--> BreakerWarningEngine (speed-adaptive stopping distance + heading cone)
        |         `--> Spoken warning (EN / HI / TA) + visual banner
        |
        +--> CrashDetector (5-stage finite-state machine)
        |         |-- Gravity LPF (alpha=0.96, frozen >2.2g) -> linear |a|, jerk
        |         |-- Pre-impact baseline gravity + gyro integration -> tilt/rollover angle
        |         |-- Free-fall lookback ring (400 ms) -> phone-drop rejection
        |         |-- Secondary verify window (2.5 s): speed drop / stillness / rollover
        |         |-- Non-crash 1.6-4.0g vertical spikes -> Harsh Jolt event -> Fix-List
        |         `-- Confirmed crash -> 10.0 s cancel countdown -> FIRE/TRAPPED tags
        |
        +--> OfflineOutbox & SosDispatcher
                  |-- ERSS-112 compatible JSON packet (pilot-simulated)
                  |-- 1-segment GSM-7 SMS fallback (<=160 chars) + `sms:` URI
                  |-- Offline retry queue when mobile data is unavailable
                  `-- Authority Fix-List Aggregator (45 m clustering -> CSV / GeoJSON)
```

## 2. Crash-Detection Finite State Machine

| State | Entry Condition | Exit / Action |
|---|---|---|
| `NORMAL` | Startup or user cancel/resume | Enters `VERIFYING` if `|a_lin| >= candidateThresholdG` (`3.1g` car), `|omega| >= 190 deg/s`, or sustained slow tilt `>=58 deg` after `>=40%` speed drop |
| `VERIFYING` (2.5 s) | Impact or rollover candidate | Accumulates peak horizontal/vertical G, impulse proxy, high-G duration, tilt angle, min speed, and tail stillness (`final 1.0 s`). Runs 4 false-positive guards (phone drop, vertical pothole/breaker, hard brake, transient single-sample spike). |
| `COUNTDOWN` (10.0 s) | Strong impact + secondary confirmation, OR rollover | Full-screen high-contrast overlay, audio pulse, voice alert, one-tap `FIRE` / `TRAPPED` / `MEDICAL` / `MULTIPLE_VICTIMS` buttons, prominent `I AM OK` cancel button. |
| `DISPATCHED` | Countdown hits `0.0 s` | Generates ERSS-112 JSON + `<=160` char SMS fallback. Queues locally if data is off; live hazard-flag taps emit follow-up updates. |
| `CANCELLED` | User taps `I AM OK` | Aborts dispatch cleanly; logs cancellation; resumes monitoring. |

### Vehicle Profile Tuning

| Profile | Impact Thr | Candidate Thr | Rollover Tilt | Rollover Gyro | Jolt Log Min |
|---|---:|---:|---:|---:|---:|
| Car / SUV (`car`) | 4.2 g | 3.1 g | 58 deg | 190 deg/s | 1.6 g |
| Two-Wheeler (`two_wheeler`) | 3.6 g | 2.6 g | 52 deg | 210 deg/s | 1.5 g |
| Bus / Truck (`heavy_vehicle`) | 3.2 g | 2.3 g | 45 deg | 130 deg/s | 1.3 g |

## 3. Speed-Adaptive Breaker Warning Formula

$$d_{\text{warn}} = \operatorname{clamp}\!\left(v \cdot t_{\text{react}} + \frac{v^2 - v_{\text{rec}}^2}{2 a_{\text{comfort}}} + d_{\text{buf}},\; 45\text{ m},\; 260\text{ m}\right)$$

Defaults: `t_react = 1.8 s` (conservative night highway perception), `a_comfort = 3.4 m/s^2` (~0.35 g smooth braking), `d_buf = 25 m`. Opposite-lane and parallel-road warnings are suppressed using a `+/-40 deg` forward approach cone and directional heading tolerance for one-way humps.

## 4. ERSS-112 Draft Payload & GSM-7 SMS Format

Every SOS builds a single-segment GSM-7 SMS (`<=160` characters) so rural 2G links transmit reliably without multipart concatenation failure:

```text
CRASHBEACON SOS [FIRE,TRAPPED] #-6250 12.88578,80.09838 8.4g ROLL120d 92kmh maps.google.com/?q=12.88578,80.09838
```

A structured JSON payload (`schema: crashbeacon.erss112.draft.v1`) accompanies it for future state ERSS-112 integration (requires official state police / C-DAC onboarding; **not** live-connected in this PoC).

## 5. Android / Pilot Deployment Constraints

- **Background sensors & battery**: Web PWAs suspend `DeviceMotionEvent` when the screen locks on iOS/Android. The Month 1–2 pilot wraps the same detection rules in a native Android foreground service (`SENSOR_DELAY_GAME` at 50 Hz, partial wake-lock only while moving) to survive screen-off driving.
- **`SEND_SMS` policy**: Google Play restricts silent `SEND_SMS` permissions to default SMS handlers and approved emergency apps. Pilot deployments use either (a) direct APK sideload for volunteer fleets with explicit user consent, (b) `sms:` intent pre-fill when conscious, or (c) a data-channel SMS gateway API when 4G/2G data exists.
- **Privacy by design**: Raw 50 Hz IMU traces stay exclusively in RAM on the device (ring buffers of `<=2.6 s`) and are never uploaded. Only confirmed crash packets, anonymized harsh-jolt coordinates, and user-submitted breaker reports leave the phone.
- **Hardware ceiling**: No phone app can prevent fuel-tank ignition or transmit if the handset itself is destroyed or unpowered in the crash.
