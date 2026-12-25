# CrashBeacon v2 — Warning, Trained ML, Hardware Node & Road Fix-List

**One smartphone app (plus an optional ESP32 backup node) linking unmarked speed-breaker warnings, crash detection with fire/trapped flags, GSM-7 SMS fallback, a trained Random Forest classifier, and an authority road-fix list.**

Submitted for **Road Safety Hackathon 2027 (IIT Madras)** · Theme: **Emergency Care that Saves Crash Victims**

---

## 1. Theme and Problem

- **Theme:** **Emergency Care that Saves Crash Victims**
- **Problem:** After a severe highway or rural crash, occupants may be trapped, injured, or unable to call for help while fire spreads. Emergency dispatch depends on a passer-by noticing and calling it in. Harsh, unmarked, or unlit speed breakers can trigger sudden loss of control.
- **Evidence:**
  - **India, 2024 (MoRTH / Hackathon brief):** **36.3 deaths per 100 accidents**, up from **21.6 in 2005** (+68%); **70.8% of road deaths are rural**.
  - **Historical MoRTH 2014 state CSV (`data/real_datasets/india_morth/`):** **3,463 killed** in road-defect accidents and **1,802 killed** in poor-light accidents across 36 states/UTs.
  - **Ratlam (Namli / Palduna Fanta), Sept 2026 (*Khabarbaba* CCTV report):** Speeding Ford EcoSport lost control braking on a 4-lane speed breaker, hit the divider, overturned multiple times, and caught fire with minor blasts; all 5 escaped with minor injuries.
  - **Muzaffarnagar (Panipat–Khatima highway overbridge, Titawi PS), 9 Nov 2026 (*The Week*, *The Hindu*, *Indian Express*):** Speeding Hyundai Aura rammed ~10 m divider and electric pole (~4:50 AM), overturned, fuel tank ruptured and caught fire; all 6 trapped occupants died. *(Separate incident — not attributed to a speed breaker.)*

---

## 2. Solution Overview

1. **Before (Prevention):** GPS + heading-cone warning ahead of unmarked/harsh speed breakers using stopping-distance physics and spoken prompts in **English, Hindi, or Tamil**.
2. **After (Dual-Check Rescue):** 50 Hz Physics sensor-fusion FSM **plus** a **trained 18-tree Random Forest (`src/engine/mlModel.json`, 34.4 KB)** running live inside the browser (`NORMAL_ROAD`, `ROUGH_OR_HARSH`, `PHONE_DROP`, `SEVERE_CRASH`). Starts a **10 s `"I AM OK"` countdown** before dispatch.
3. **Rescue Flags & Offline SMS:** One tap adds **`FIRE`**, **`TRAPPED`**, **`MEDICAL`**, or **`2+ OCCUPANTS`**. Emits an ERSS-112 draft JSON packet and a **single-segment GSM-7 SMS (`<=160 chars`)** queued offline if data fails.
4. **Road-Fix Loop:** Crashes, harsh jolts (`1.6–4.0 g`), and user reports cluster within 45 m into a ranked **P1 / P2 / P3 Authority Fix-List** with IRC:67/IRC:99 actions, exportable as **CSV / GeoJSON**.
5. **Optional ESP32 Black-Box Hardware Node:** Solves destroyed-phone and 12V battery-cutoff failure modes (`hardware/`).

---

## 3. How It Works (Software + ML + Hardware + Vercel)

- **Shared zero-dependency JS engine (`src/engine/*.js`):** Single source of truth mirrored to `public/engine/` for Vercel CDN + local Node server (`local-server.js`).
- **Trained ML Pipeline (`model/train_model.py`):** Extracts 10 mount-invariant IMU features from 2.5 s windows, trains a `RandomForestClassifier` (scikit-learn 1.9.1) with **grouped file/trip holdout** (zero leakage), and exports pure-JSON decision trees to `src/engine/mlModel.json`.
- **Optional Hardware Node (`hardware/`):** `ESP32-WROOM-32` + `MPU-6050` + `NEO-6M GPS` + `A7670C / SIM7670C 4G LTE` (or `SIM800L` 2G bench) + optional `MQ-2` smoke sensor + `18650` UPS battery backup + 3 physical buttons (`CANCEL`, `FIRE`, `TRAPPED`). Emits the exact same `<=160`-char SMS payload.
- **Vercel Web App (`vercel.json`, `api/*.js`, `public/`):** 6 interactive tabs — Driver HUD & Simulator, **Demo Video & Flow** (HTML5 `<video>` with toggleable `.vtt`/`.srt` subtitles), **ML & Real Data** (live slider tester), **Hardware Node**, **Authority Fix-List**, and **Benchmarks & Limits**.

---

## 4. Setup and Run

**Requirements:** Node.js `>= 18` (zero runtime npm packages). Optional Python 3.10+ only to retrain `model/train_model.py`.

```bash
# Run web app locally (http://localhost:3000)
npm start

# Run 9 unit tests + 14-scenario / 1,000 km soak benchmark
npm run verify

# Run REST API smoke checks
node tests/smoke_server.mjs

# Retrain ML model from downloaded real CSVs
python model/train_model.py
```

**Vercel deployment:** Root is configured via [vercel.json](vercel.json) with serverless API endpoints under `api/` (`health`, `corridor`, `events`, `sos`, `model`, `benchmarks`, `export-csv`, `export-geojson`).

---

## 5. Data or Components

### Downloaded Real-World Public Datasets (`data/real_datasets/`)
1. **`shouvikmani/Intelligent-Pothole-Detection`** — 10 real smartphone driving files (`good*`/`bad*`) → **1,200 real IMU windows** (`https://github.com/shouvikmani/Intelligent-Pothole-Detection`).
2. **`umi001/driverBehaviorDataset` (Ferreira et al.)** — 3 real Android Honda Civic trips (`16, 17, 20`) → **47 labeled event windows** (aggressive braking/turns/accel vs normal) (`https://github.com/umi001/driverBehaviorDataset`).
3. **`devang-m/RoadAccidentsInIndia`** — Real MoRTH 2014 state-wise CSV across **36 states/UTs** (`https://github.com/devang-m/RoadAccidentsInIndia`).
4. **Physics-Augmented Classes (clearly separated):** `180` phone-drop + `240` severe-crash/rollover windows in `model/train_model.py` because public non-gated smartphone datasets lack severe injury crashes (the real-world `VZCrash` dataset on Hugging Face is gated behind account approval).

### Optional Hardware BOM (`hardware/BOM.md`)
- **Primary (Smartphone only):** ₹0 hardware.
- **2G Bench Prototype (SIM800L):** ~₹1,980 indicative.
- **4G LTE Cat-1 Field Node (A7670C / SIM7670C):** ~₹2,840 indicative.
- Files: [hardware/wiring_diagram.png](hardware/wiring_diagram.png), [hardware/firmware/crashbeacon_node.ino](hardware/firmware/crashbeacon_node.ino), [hardware/enclosure/crashbeacon_box.scad](hardware/enclosure/crashbeacon_box.scad). *(Design files — not yet flashed/tested on physical ESP32 hardware.)*

---

## 6. Results (Tests, Numbers & Where It Fails)

### Real-World ML Holdout (`model/model_metrics.json`)
| Evaluation Split | Model / Task | Measured Result |
|---|---|---|
| **100% Real-Only Holdout** (373 unseen windows, grouped by trip/file) | Random Forest (Normal vs Rough/Harsh) | **94.91% accuracy** (Macro-F1 `0.9254`) vs **91.96%** LogReg |
| Real Driving Safety Check (`1,247` real windows) | False `SEVERE_CRASH` alarms | **0 / 1,247** |
| **Hybrid 4-Class Model** (`457` holdout windows; real + physics-aug drop/crash) | Exported 18-tree RF (`34.4 KB` JSON) | **95.19% accuracy** (Macro-F1 `0.9566`) |

### Physics Sensor-Fusion Engine (`eval/results.json`, synthetic 50 Hz corpus)
| Metric | Result | Target |
|---|---|---|
| Unit tests (`node --test`) | **9 / 9 passed** | Geo, warning, FSM, guards, SMS, outbox, clustering |
| Core 12 scenarios | **12 / 12** (TP=6, TN=6, FP=0, FN=0) | Warning 3/3 on breaker, 0/11 off-breaker |
| All 14 (incl. 2 honest boundary limits) | **12 / 14 (85.7%)** (FP=1, FN=1) | Honest limits listed below |
| Crash-to-alert time (engine) | **12.5 s** (`2.5 s` verify + `10 s` cancel) | **≤ 30 s** (+2–8 s live cellular SMS transit) |
| SMS payload length | **94–120 chars** | Single GSM-7 segment (`<=160 chars`) |
| Virtual 1,000 km soak (`998.77 km`, 3M samples) | **0 false alarms** (`220` candidates rejected) | **696** harsh jolts logged to Fix-List |

### Where It Fails / Deployment Constraints
1. **Destroyed or unpowered phone:** Addressed optionally by the ESP32 + 18650 Black-Box Node; phone alone cannot survive destruction.
2. **Zero cellular coverage (tunnels / dead zones):** Alerts queue locally and retry on tower reconnect.
3. **Low-speed scrapes (22 km/h, `2.52 g`):** Deliberate FN below the `4.2 g` car threshold.
4. **Hard phone drop tilted `72°` while stopping (`6.40 g`):** Edge FP in scenario 14; 10 s cancel UI catches conscious false alarms.
5. **ERSS-112 & Android `SEND_SMS`:** Live 112 routing requires official onboarding; silent Android `SEND_SMS` is Play Store-restricted (use APK sideload or SMS gateway for pilots).
6. **Hardware & crash validation:** ESP32 firmware is not yet bench-flashed; synthetic crash traces are not physical crash tests; `VZCrash` real-crash calibration is planned for Month 2.

---

## 7. Demo, Live App and Pitch Links

- **Live Vercel App:** https://crashbeacon-iitm.vercel.app
- **GitHub Repo:** `https://github.com/priyanrajj-hub/iitm-road-safety-hackathon`
- **Demo Video (≤ 2 min MP4 + WebVTT/SRT subtitles):** `docs/CrashBeacon_Demo.mp4`, `public/media/crashbeacon_demo.vtt`, `public/media/crashbeacon_demo.srt` *(Drive link: `FILL: paste public Drive link`)*
- **Pitch Deck (10 slides):** `docs/CrashBeacon_Pitch.pdf`, `docs/CrashBeacon_Pitch.pptx`
- **Idea Submission (Card 01 PDF):** `docs/CrashBeacon_Idea.pdf`

---

## 8. Team

- **Priyanraj J** (Solo builder — Team `1/4`) · B.Tech CCE, Amrita Vishwa Vidyapeetham (Chennai) · BS Data Science, IIT Madras
- **Built:** Dataset ingestion & ML training pipeline (`scikit-learn` → pure-JS JSON RF), 50 Hz sensor-fusion engine, ERSS-112/SMS dispatcher & offline outbox, Authority Fix-List & exports, Vercel full-stack web app, ESP32 Black-Box firmware/wiring/BOM/OpenSCAD enclosure, subtitled demo video, Idea PDF, and Pitch Deck.

## License
MIT — see [LICENSE](LICENSE).
