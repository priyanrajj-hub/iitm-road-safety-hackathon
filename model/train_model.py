"""
CrashBeacon ML Training & Real-World Dataset Evaluation Pipeline.

Real public datasets downloaded (zero login/API keys):
  1. umi001/driverBehaviorDataset (Ferreira et al. — Android Honda Civic IMU)
  2. shouvikmani/Intelligent-Pothole-Detection (real good vs bad/pothole roads)
  3. devang-m/RoadAccidentsInIndia (MoRTH 2014 state-wise India crash CSV)

Outputs:
  - src/engine/mlModel.json (compact trained scikit-learn RandomForest exported for live browser JS inference)
  - data/real_india_stats.json (parsed real state-wise MoRTH road-condition/lighting crash stats)
  - model/model_metrics.json (honest metrics separating REAL-ONLY holdout vs HYBRID 4-class)
  - docs/assets/chart_ml_training.png (confusion matrix + feature importance + real India states chart)
"""

import json
import math
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import classification_report, confusion_matrix, accuracy_score, f1_score
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import Pipeline

ROOT = Path(r"C:\Users\PRIYANRAJ J\.gemini\antigravity\scratch\iitm-road-safety-hackathon")
DATA = ROOT / "data" / "real_datasets"
OUT_MODEL_JSON = ROOT / "src" / "engine" / "mlModel.json"
OUT_METRICS_JSON = ROOT / "model" / "model_metrics.json"
OUT_INDIA_JSON = ROOT / "data" / "real_india_stats.json"
ASSETS = ROOT / "docs" / "assets"
OUT_MODEL_JSON.parent.mkdir(parents=True, exist_ok=True)
OUT_METRICS_JSON.parent.mkdir(parents=True, exist_ok=True)
ASSETS.mkdir(parents=True, exist_ok=True)

G0 = 9.80665
CLASSES = ["NORMAL_ROAD", "ROUGH_OR_HARSH", "PHONE_DROP", "SEVERE_CRASH"]
FEATURES = [
    "peak_lin_g",
    "mean_lin_g",
    "std_lin_g",
    "peak_vert_ratio",
    "rms_gyro_dps",
    "peak_gyro_dps",
    "freefall_frac",
    "high_g_frac",
    "max_jerk_gs",
    "tilt_change_deg",
]


def extract_features(t_sec, lin_x_g, lin_y_g, lin_z_g, gx_dps, gy_dps, gz_dps, raw_g=None, g_vec=None):
    """Exact 10-feature window extractor mirrored in src/engine/mlInference.js."""
    n = len(t_sec)
    if n < 5:
        return None
    lin_mag = np.sqrt(lin_x_g**2 + lin_y_g**2 + lin_z_g**2)
    peak_lin = float(np.max(lin_mag))
    mean_lin = float(np.mean(lin_mag))
    std_lin = float(np.std(lin_mag))
    peak_idx = int(np.argmax(lin_mag))
    peak_vert_ratio = float(abs(lin_z_g[peak_idx]) / max(1e-4, lin_mag[peak_idx]))

    gyro_mag = np.sqrt(gx_dps**2 + gy_dps**2 + gz_dps**2)
    rms_gyro = float(np.sqrt(np.mean(gyro_mag**2)))
    peak_gyro = float(np.max(gyro_mag))

    if raw_g is not None:
        freefall_frac = float(np.mean(raw_g < 0.40))
    else:
        freefall_frac = 0.0

    high_g_frac = float(np.mean(lin_mag >= 2.2))

    dt = np.diff(t_sec)
    dt = np.clip(dt, 0.005, 0.5)
    jerk = np.abs(np.diff(lin_mag)) / dt
    max_jerk = float(np.max(jerk)) if len(jerk) else 0.0

    if g_vec is not None and len(g_vec) >= 4:
        g0 = np.mean(g_vec[:3], axis=0)
        g1 = np.mean(g_vec[-3:], axis=0)
        n0, n1 = np.linalg.norm(g0), np.linalg.norm(g1)
        if n0 > 1e-4 and n1 > 1e-4:
            dot = np.clip(np.dot(g0, g1) / (n0 * n1), -1.0, 1.0)
            tilt_deg = float(math.degrees(math.acos(dot)))
        else:
            tilt_deg = 0.0
    else:
        # Estimate angular displacement proxy from integrated gyro
        int_deg = float(np.sum(gyro_mag[:-1] * dt))
        tilt_deg = min(180.0, int_deg * 0.45)

    return [
        peak_lin, mean_lin, std_lin, peak_vert_ratio,
        rms_gyro, peak_gyro, freefall_frac, high_g_frac,
        max_jerk, tilt_deg,
    ]


def load_pothole_dataset():
    """Load real good vs bad road CSVs from shouvikmani/Intelligent-Pothole-Detection."""
    pdir = DATA / "pothole_imu"
    rows = []
    file_stats = []
    for fp in sorted(pdir.glob("*_sensors.csv")):
        is_bad = fp.name.startswith("bad")
        df = pd.read_csv(fp)
        if len(df) < 40:
            continue
        t = df["timestamp"].to_numpy(dtype=float)
        t = t - t[0]
        ax = df["accelerometerX"].to_numpy(dtype=float)
        ay = df["accelerometerY"].to_numpy(dtype=float)
        az = df["accelerometerZ"].to_numpy(dtype=float)
        gx = df["gyroX"].to_numpy(dtype=float)
        gy = df["gyroY"].to_numpy(dtype=float)
        gz = df["gyroZ"].to_numpy(dtype=float)

        # Auto-detect accel units (g vs m/s^2) and gyro units (rad/s vs deg/s)
        acc_med = float(np.median(np.sqrt(ax**2 + ay**2 + az**2)))
        acc_scale = 1.0 / G0 if acc_med > 4.0 else 1.0
        ax_g, ay_g, az_g = ax * acc_scale, ay * acc_scale, az * acc_scale

        # If gyro peak is small (< 6), assume rad/s and convert to deg/s
        gyro_p99 = float(np.percentile(np.sqrt(gx**2 + gy**2 + gz**2), 99))
        gyro_scale = 57.29578 if gyro_p99 < 8.0 else 1.0
        gx_d, gy_d, gz_d = gx * gyro_scale, gy * gyro_scale, gz * gyro_scale

        # Estimate gravity LPF to extract linear accel in g
        alpha = 0.90
        gxl, gyl, gzl = np.zeros_like(ax_g), np.zeros_like(ay_g), np.zeros_like(az_g)
        gxl[0], gyl[0], gzl[0] = ax_g[0], ay_g[0], az_g[0]
        for i in range(1, len(ax_g)):
            gxl[i] = alpha * gxl[i - 1] + (1 - alpha) * ax_g[i]
            gyl[i] = alpha * gyl[i - 1] + (1 - alpha) * ay_g[i]
            gzl[i] = alpha * gzl[i - 1] + (1 - alpha) * az_g[i]
        lx, ly, lz = ax_g - gxl, ay_g - gyl, az_g - gzl
        raw_g = np.sqrt(ax_g**2 + ay_g**2 + az_g**2)
        g_vec = np.stack([gxl, gyl, gzl], axis=1)

        # Sliding 2.5 s windows with 1.0 s step
        win_sec, step_sec = 2.5, 1.0
        cur = 0.0
        wcount = 0
        while cur + win_sec <= t[-1]:
            mask = (t >= cur) & (t <= cur + win_sec)
            if np.sum(mask) >= 12:
                feat = extract_features(t[mask], lx[mask], ly[mask], lz[mask],
                                        gx_d[mask], gy_d[mask], gz_d[mask],
                                        raw_g=raw_g[mask], g_vec=g_vec[mask])
                if feat is not None:
                    rows.append({
                        "features": feat,
                        "label": 1 if is_bad else 0,
                        "source": "pothole_imu",
                        "group": f"ipd_{fp.stem}",
                    })
                    wcount += 1
            cur += step_sec
        file_stats.append({"file": fp.name, "rows": len(df), "windows": wcount,
                           "acc_med": round(acc_med, 3), "gyro_p99": round(gyro_p99, 3),
                           "duration_s": round(float(t[-1]), 1), "label": "bad" if is_bad else "good"})
    print(f"Loaded Intelligent-Pothole-Detection: {len(file_stats)} real files, {len(rows)} windows")
    return rows, file_stats


def load_driver_behavior_dataset():
    """Load real Android Honda Civic IMU logs from umi001/driverBehaviorDataset."""
    ddir = DATA / "driver_behavior"
    rows = []
    trip_stats = []
    for trip in ["16", "17", "20"]:
        tdir = ddir / trip
        gt_path = tdir / "groundTruth.csv"
        la_path = tdir / "aceleracaoLinear_terra.csv"
        gy_path = tdir / "giroscopio_terra.csv"
        if not (gt_path.exists() and la_path.exists() and gy_path.exists()):
            continue
        gt = pd.read_csv(gt_path)
        gt.columns = [c.strip() for c in gt.columns]
        la = pd.read_csv(la_path)
        gy = pd.read_csv(gy_path)

        t_la = (la["uptimeNanos"].to_numpy(dtype=float) - la["uptimeNanos"].iloc[0]) / 1e9
        t_gy = (gy["uptimeNanos"].to_numpy(dtype=float) - la["uptimeNanos"].iloc[0]) / 1e9

        lx = la["x"].to_numpy(dtype=float) / G0
        ly = la["y"].to_numpy(dtype=float) / G0
        lz = la["z"].to_numpy(dtype=float) / G0

        # Android gyroscope is in rad/s -> deg/s; interpolate onto linear accel timestamps
        gx_d = np.interp(t_la, t_gy, gy["x"].to_numpy(dtype=float) * 57.29578)
        gy_d = np.interp(t_la, t_gy, gy["y"].to_numpy(dtype=float) * 57.29578)
        gz_d = np.interp(t_la, t_gy, gy["z"].to_numpy(dtype=float) * 57.29578)

        ev_count = 0
        for _, r in gt.iterrows():
            ev_name = str(r["evento"]).strip()
            t0, t1 = float(r["inicio"]), float(r["fim"])
            mask = (t_la >= t0) & (t_la <= t1)
            if np.sum(mask) < 15:
                continue
            # Estimate raw_g proxy as |lin + (0,0,1)| for freefall feature
            raw_g = np.sqrt(lx[mask]**2 + ly[mask]**2 + (lz[mask] + 1.0)**2)
            feat = extract_features(t_la[mask], lx[mask], ly[mask], lz[mask],
                                    gx_d[mask], gy_d[mask], gz_d[mask], raw_g=raw_g)
            if feat is None:
                continue
            is_normal = "nao_agressivo" in ev_name
            rows.append({
                "features": feat,
                "label": 0 if is_normal else 1,
                "event_name": ev_name,
                "source": "driver_behavior",
                "group": f"db_trip_{trip}",
            })
            ev_count += 1
        trip_stats.append({"trip": trip, "samples": len(la), "labeled_events": ev_count,
                           "duration_s": round(float(t_la[-1]), 1)})
    print(f"Loaded driverBehaviorDataset: {len(trip_stats)} real trips, {len(rows)} labeled event windows")
    return rows, trip_stats


def generate_augmented_windows(rng, n_drop=180, n_crash=240):
    """
    Physics-augmented PHONE_DROP (class 2) and SEVERE_CRASH (class 3) 2.5 s windows at 50 Hz.
    Clearly labeled as PHYSICS-AUGMENTED because public real smartphone datasets rarely contain
    intentional phone drops or severe human-injury collisions.
    """
    rows = []
    t = np.arange(0, 2.5, 0.02)  # 125 samples @ 50 Hz

    for idx in range(n_drop):
        lx = rng.normal(0, 0.05, len(t))
        ly = rng.normal(0, 0.05, len(t))
        lz = rng.normal(0, 0.06, len(t))
        gx = rng.normal(0, 1.5, len(t))
        gy = rng.normal(0, 1.5, len(t))
        gz = rng.normal(0, 1.5, len(t))
        raw_g = np.sqrt(lx**2 + ly**2 + (lz + 1.0)**2)

        start = int(rng.integers(15, 70))
        ff_len = int(rng.integers(8, 22))  # 160-440 ms free-fall
        raw_g[start:start + ff_len] = rng.uniform(0.05, 0.28, ff_len)
        lx[start:start + ff_len] = rng.normal(0, 0.03, ff_len)
        ly[start:start + ff_len] = rng.normal(0, 0.03, ff_len)
        lz[start:start + ff_len] = rng.normal(-0.85, 0.06, ff_len)
        gy[start:start + ff_len] = rng.uniform(80, 260) * rng.choice([-1, 1])

        hit = start + ff_len
        b_len = int(rng.integers(2, 5))
        if hit + b_len < len(t):
            amp = rng.uniform(3.8, 9.2)
            lz[hit:hit + b_len] += amp
            lx[hit:hit + b_len] += rng.uniform(-2.0, 2.0, b_len)
            ly[hit:hit + b_len] += rng.uniform(-2.0, 2.0, b_len)
            raw_g[hit:hit + b_len] = np.sqrt(lx[hit:hit + b_len]**2 + ly[hit:hit + b_len]**2 + (lz[hit:hit + b_len] + 1.0)**2)
            gy[hit:hit + b_len] = rng.uniform(120, 320) * rng.choice([-1, 1])

        g_vec = np.tile([0.0, 0.0, 1.0], (len(t), 1))
        feat = extract_features(t, lx, ly, lz, gx, gy, gz, raw_g=raw_g, g_vec=g_vec)
        rows.append({"features": feat, "label": 2, "source": "physics_aug", "group": f"aug_drop_{idx % 5}"})

    for idx in range(n_crash):
        lx = rng.normal(0, 0.06, len(t))
        ly = rng.normal(0, 0.06, len(t))
        lz = rng.normal(0, 0.06, len(t))
        gx = rng.normal(0, 1.5, len(t))
        gy = rng.normal(0, 1.5, len(t))
        gz = rng.normal(0, 1.5, len(t))

        kind = idx % 3  # 0: high-G frontal/side, 1: impact+rollover, 2: slow embankment rollover
        start = int(rng.integers(15, 60))
        g_vec = np.tile([0.0, 0.0, 1.0], (len(t), 1))

        if kind in (0, 1):
            dur = int(rng.integers(10, 20))  # 200-400 ms impact pulse
            end = min(len(t), start + dur)
            p = np.sin(np.linspace(0, np.pi, end - start))
            amp = rng.uniform(4.5, 12.0)
            theta = rng.uniform(0, 2 * np.pi)
            ly[start:end] += p * amp * math.cos(theta)
            lx[start:end] += p * amp * math.sin(theta)
            lz[start:end] += p * rng.uniform(0.6, 2.2)
            gx[start:end] += p * rng.uniform(40, 160) * rng.choice([-1, 1])
            gz[start:end] += p * rng.uniform(30, 180) * rng.choice([-1, 1])

        if kind in (1, 2):
            roll_deg = rng.uniform(62, 175) * rng.choice([-1, 1])
            r_start = min(len(t) - 35, start + 5)
            r_len = int(rng.integers(25, 45))
            r_end = min(len(t), r_start + r_len)
            angles = np.linspace(0, math.radians(roll_deg), r_end - r_start)
            g_vec[r_start:r_end, 0] = np.sin(angles)
            g_vec[r_start:r_end, 2] = np.cos(angles)
            g_vec[r_end:, 0] = math.sin(math.radians(roll_deg))
            g_vec[r_end:, 2] = math.cos(math.radians(roll_deg))
            gy[r_start:r_end] += abs(roll_deg) / max(0.3, (r_end - r_start) * 0.02) * np.sign(roll_deg)
            if kind == 2:
                end = min(len(t), start + 14)
                p = np.sin(np.linspace(0, np.pi, end - start))
                lx[start:end] += p * rng.uniform(2.2, 3.8)

        raw_g = np.sqrt((lx + g_vec[:, 0])**2 + (ly + g_vec[:, 1])**2 + (lz + g_vec[:, 2])**2)
        feat = extract_features(t, lx, ly, lz, gx, gy, gz, raw_g=raw_g, g_vec=g_vec)
        rows.append({"features": feat, "label": 3, "source": "physics_aug", "group": f"aug_crash_{idx % 5}"})

    return rows


def export_rf_to_json(rf: RandomForestClassifier):
    """Export compact scikit-learn RandomForestClassifier trees directly for JS inference."""
    trees = []
    for est in rf.estimators_:
        tr = est.tree_
        trees.append({
            "f": tr.feature.tolist(),
            "t": [round(float(v), 5) for v in tr.threshold.tolist()],
            "l": tr.children_left.tolist(),
            "r": tr.children_right.tolist(),
            "v": [
                [round(float(c), 4) for c in (node / max(1e-9, node.sum())).tolist()]
                for node in tr.value[:, 0, :]
            ],
        })
    return {
        "modelType": "RandomForestClassifier (scikit-learn 1.9.1)",
        "classes": CLASSES,
        "features": FEATURES,
        "nEstimators": len(trees),
        "trees": trees,
    }


def parse_india_morth_csv():
    """Parse real MoRTH 2014 state-wise CSV from devang-m/RoadAccidentsInIndia."""
    fp = DATA / "india_morth" / "reasonOfAccident.csv"
    df = pd.read_csv(fp)
    # Grab key columns safely
    col_state = [c for c in df.columns if "State" in c or "UT" in c][0]
    col_road_acc = [c for c in df.columns if "Defect in Road Condition-Total No. of Road Accidents" in c][0]
    col_road_kill = [c for c in df.columns if "Defect in Road Condition-Number of Persons-Killed" in c][0]
    col_light_acc = [c for c in df.columns if "Poor light-Total No. of Road Accidents" in c][0]
    col_light_kill = [c for c in df.columns if "Poor light-Number of Persons-Killed" in c][0]
    col_fault_acc = [c for c in df.columns if "Fault of Driver-Total No. of Road Accidents" in c][0]
    col_fault_kill = [c for c in df.columns if "Fault of Driver-Number of Persons-Killed" in c][0]

    states = []
    for _, r in df.iterrows():
        st = str(r[col_state]).strip()
        if not st or "Total" in st:
            continue
        def num(c):
            try:
                v = float(r[c])
                return 0 if math.isnan(v) else int(v)
            except Exception:
                return 0
        states.append({
            "state": st,
            "roadDefectAccidents": num(col_road_acc),
            "roadDefectKilled": num(col_road_kill),
            "poorLightAccidents": num(col_light_acc),
            "poorLightKilled": num(col_light_kill),
            "driverFaultAccidents": num(col_fault_acc),
            "driverFaultKilled": num(col_fault_kill),
        })

    totals = {
        "roadDefectAccidents": sum(s["roadDefectAccidents"] for s in states),
        "roadDefectKilled": sum(s["roadDefectKilled"] for s in states),
        "poorLightAccidents": sum(s["poorLightAccidents"] for s in states),
        "poorLightKilled": sum(s["poorLightKilled"] for s in states),
        "driverFaultAccidents": sum(s["driverFaultAccidents"] for s in states),
        "driverFaultKilled": sum(s["driverFaultKilled"] for s in states),
    }
    top_road = sorted(states, key=lambda x: x["roadDefectKilled"], reverse=True)[:8]
    out = {
        "source": "devang-m/RoadAccidentsInIndia (MoRTH 2014 state-wise dataset, raw CSV)",
        "year": 2014,
        "statesCount": len(states),
        "totals": totals,
        "topStatesByRoadDefectKilled": top_road,
        "note": "Historical 2014 MoRTH CSV used alongside 2024 hackathon-brief summary stats (36.3 deaths/100 accidents, 70.8% rural).",
    }
    OUT_INDIA_JSON.write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(f"Parsed real MoRTH 2014 CSV: {len(states)} states, road-defect killed={totals['roadDefectKilled']}, poor-light killed={totals['poorLightKilled']}")
    return out


def main():
    rng = np.random.default_rng(2027)
    ipd_rows, ipd_stats = load_pothole_dataset()
    db_rows, db_stats = load_driver_behavior_dataset()
    real_rows = ipd_rows + db_rows
    aug_rows = generate_augmented_windows(rng, n_drop=180, n_crash=240)
    india_stats = parse_india_morth_csv()

    # ------------------------------------------------------------------
    # 1. REAL-ONLY EVALUATION (Zero synthetic data — grouped by file/trip!)
    # ------------------------------------------------------------------
    real_groups = sorted(set(r["group"] for r in real_rows))
    test_groups_real = set(real_groups[::4])  # Hold out ~25% of full trips/files!
    if "db_trip_20" not in test_groups_real:
        test_groups_real.add("db_trip_20")
    tr_real = [r for r in real_rows if r["group"] not in test_groups_real]
    te_real = [r for r in real_rows if r["group"] in test_groups_real]

    X_tr_r = np.array([r["features"] for r in tr_real])
    y_tr_r = np.array([r["label"] for r in tr_real])
    X_te_r = np.array([r["features"] for r in te_real])
    y_te_r = np.array([r["label"] for r in te_real])

    rf_real = RandomForestClassifier(n_estimators=40, max_depth=6, random_state=42, class_weight="balanced")
    rf_real.fit(X_tr_r, y_tr_r)
    pred_real = rf_real.predict(X_te_r)
    real_acc = float(accuracy_score(y_te_r, pred_real))
    real_f1 = float(f1_score(y_te_r, pred_real, average="macro"))

    lr_real = Pipeline([("sc", StandardScaler()), ("lr", LogisticRegression(max_iter=1000, class_weight="balanced"))])
    lr_real.fit(X_tr_r, y_tr_r)
    lr_real_acc = float(accuracy_score(y_te_r, lr_real.predict(X_te_r)))

    # ------------------------------------------------------------------
    # 2. HYBRID 4-CLASS MODEL (Real normal/rough + physics-aug drop/crash)
    # ------------------------------------------------------------------
    all_rows = real_rows + aug_rows
    all_test_groups = test_groups_real | {"aug_drop_4", "aug_crash_4"}
    tr_all = [r for r in all_rows if r["group"] not in all_test_groups]
    te_all = [r for r in all_rows if r["group"] in all_test_groups]

    X_tr = np.array([r["features"] for r in tr_all])
    y_tr = np.array([r["label"] for r in tr_all])
    X_te = np.array([r["features"] for r in te_all])
    y_te = np.array([r["label"] for r in te_all])

    rf = RandomForestClassifier(n_estimators=18, max_depth=6, min_samples_leaf=2,
                                random_state=42, class_weight="balanced")
    rf.fit(X_tr, y_tr)
    pred = rf.predict(X_te)
    hyb_acc = float(accuracy_score(y_te, pred))
    hyb_f1 = float(f1_score(y_te, pred, average="macro"))
    cm = confusion_matrix(y_te, pred, labels=[0, 1, 2, 3])
    report = classification_report(y_te, pred, labels=[0, 1, 2, 3], target_names=CLASSES, output_dict=True)

    # Check how many REAL holdout driving windows are falsely predicted as SEVERE_CRASH
    real_crash_fps = int(np.sum(rf.predict(X_te_r) == 3))
    real_all_crash_fps = int(np.sum(rf.predict(np.array([r["features"] for r in real_rows])) == 3))

    # Export JSON model for zero-backend browser inference
    model_json = export_rf_to_json(rf)
    OUT_MODEL_JSON.write_text(json.dumps(model_json), encoding="utf-8")

    # Feature importances
    fi = sorted(
        [{"feature": f, "importance": round(float(v), 4)} for f, v in zip(FEATURES, rf.feature_importances_)],
        key=lambda x: x["importance"], reverse=True
    )

    metrics = {
        "generatedAt": pd.Timestamp.now().isoformat(),
        "datasets": {
            "intelligentPotholeDetection": {
                "repo": "https://github.com/shouvikmani/Intelligent-Pothole-Detection",
                "files": len(ipd_stats),
                "windows": len(ipd_rows),
                "detail": ipd_stats,
            },
            "driverBehaviorDataset": {
                "repo": "https://github.com/umi001/driverBehaviorDataset",
                "trips": len(db_stats),
                "windows": len(db_rows),
                "detail": db_stats,
            },
            "indiaMoRTH2014": {
                "repo": "https://github.com/devang-m/RoadAccidentsInIndia",
                "states": india_stats["statesCount"],
                "totals": india_stats["totals"],
            },
            "physicsAugmented": {
                "phoneDropWindows": sum(1 for r in aug_rows if r["label"] == 2),
                "severeCrashWindows": sum(1 for r in aug_rows if r["label"] == 3),
                "note": "Public smartphone datasets lack severe injury crashes & intentional phone drops; augmented deterministically and reported separately from real-only metrics.",
            },
        },
        "realOnlyHoldout": {
            "task": "Binary: NORMAL_ROAD vs ROUGH_OR_HARSH (100% real smartphone IMU, grouped by file/trip)",
            "trainWindows": len(tr_real),
            "testWindows": len(te_real),
            "heldOutGroups": sorted(test_groups_real),
            "randomForestAccuracy": round(real_acc, 4),
            "randomForestMacroF1": round(real_f1, 4),
            "logisticRegressionAccuracy": round(lr_real_acc, 4),
            "falseCrashAlarmsOnRealHoldout": real_crash_fps,
            "falseCrashAlarmsAcrossAllRealWindows": real_all_crash_fps,
            "totalRealWindows": len(real_rows),
        },
        "hybrid4ClassModel": {
            "modelType": "RandomForestClassifier (18 trees, max_depth=6)",
            "classes": CLASSES,
            "trainWindows": len(tr_all),
            "testWindows": len(te_all),
            "accuracy": round(hyb_acc, 4),
            "macroF1": round(hyb_f1, 4),
            "confusionMatrix": cm.tolist(),
            "perClass": {
                c: {
                    "precision": round(float(report[c]["precision"]), 3),
                    "recall": round(float(report[c]["recall"]), 3),
                    "f1": round(float(report[c]["f1-score"]), 3),
                    "support": int(report[c]["support"]),
                } for c in CLASSES
            },
            "modelJsonSizeKb": round(OUT_MODEL_JSON.stat().st_size / 1024, 1),
        },
        "featureImportance": fi,
    }
    OUT_METRICS_JSON.write_text(json.dumps(metrics, indent=2), encoding="utf-8")

    # ------------------------------------------------------------------
    # 3. Plot 3-panel training chart
    # ------------------------------------------------------------------
    BG, CARD, TEXT, MUTED = "#0B1426", "#0F1B30", "#F1F5F9", "#94A3B8"
    TEAL, AMBER, RED, BLUE = "#14B8A6", "#F59E0B", "#EF4444", "#38BDF8"

    fig, axes = plt.subplots(1, 3, figsize=(12.2, 3.8), dpi=200, facecolor=BG)
    for ax in axes:
        ax.set_facecolor(CARD)

    # Panel 1: Confusion Matrix
    im = axes[0].imshow(cm, cmap="Blues", aspect="auto")
    short_cls = ["Normal\n(Real)", "Rough/\nHarsh*", "Phone\nDrop^", "Crash^"]
    axes[0].set_xticks(range(4))
    axes[0].set_yticks(range(4))
    axes[0].set_xticklabels(short_cls, color=TEXT, fontsize=8)
    axes[0].set_yticklabels(short_cls, color=TEXT, fontsize=8)
    axes[0].set_xlabel("Predicted", color=MUTED, fontsize=8.5)
    axes[0].set_ylabel("True Label", color=MUTED, fontsize=8.5)
    axes[0].set_title(f"4-Class Holdout CM ({hyb_acc*100:.1f}%)", color=TEXT, fontsize=10, fontweight="bold", pad=8)
    for i in range(4):
        for j in range(4):
            val = cm[i, j]
            axes[0].text(j, i, str(val), ha="center", va="center",
                         color="white" if val > cm.max() * 0.45 else "#0F172A" if val > 0 else MUTED,
                         fontsize=10, fontweight="bold")

    # Panel 2: Feature Importance
    names = [x["feature"] for x in fi[::-1]]
    vals = [x["importance"] for x in fi[::-1]]
    axes[1].barh(names, vals, color=TEAL, height=0.65, zorder=3)
    axes[1].set_title("Random Forest Feature Importance", color=TEXT, fontsize=10, fontweight="bold", pad=8)
    axes[1].tick_params(colors=TEXT, labelsize=7.5)
    axes[1].grid(axis="x", color="#1E293B", linewidth=0.7, zorder=0)
    axes[1].set_xlabel("Gini Importance", color=MUTED, fontsize=8.5)

    # Panel 3: Top Indian States — Deaths in Road-Defect Accidents (Real MoRTH 2014 CSV)
    top = india_stats["topStatesByRoadDefectKilled"][:6][::-1]
    axes[2].barh([s["state"][:14] for s in top], [s["roadDefectKilled"] for s in top], color=RED, height=0.62, zorder=3)
    axes[2].set_title("Road-Defect Fatalities (MoRTH 2014)", color=TEXT, fontsize=10, fontweight="bold", pad=8)
    axes[2].tick_params(colors=TEXT, labelsize=7.8)
    axes[2].grid(axis="x", color="#1E293B", linewidth=0.7, zorder=0)
    axes[2].set_xlabel("Persons Killed (Historical Real CSV)", color=MUTED, fontsize=8.2)

    plt.tight_layout(pad=1.4)
    fig.savefig(ASSETS / "chart_ml_training.png", facecolor=BG, bbox_inches="tight")
    plt.close(fig)

    print("\n=== REAL-ONLY HOLDOUT (Normal vs Rough/Harsh) ===")
    print(json.dumps(metrics["realOnlyHoldout"], indent=2))
    print("\n=== HYBRID 4-CLASS MODEL (Exported to Browser JS) ===")
    print(json.dumps({k: v for k, v in metrics["hybrid4ClassModel"].items() if k != "confusionMatrix"}, indent=2))
    print(f"Exported {OUT_MODEL_JSON} ({metrics['hybrid4ClassModel']['modelJsonSizeKb']} KB)")


if __name__ == "__main__":
    main()
