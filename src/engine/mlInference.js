// Pure-JS inference runner for the trained scikit-learn RandomForestClassifier
// exported by model/train_model.py into ./mlModel.json (34.4 KB, 18 trees, max_depth=6).
// Runs live in the browser and Node.js with zero external dependencies.

let cachedModel = null;

export async function loadMlModel(url = '/engine/mlModel.json') {
  if (cachedModel) return cachedModel;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ML model: ${res.status}`);
  cachedModel = await res.json();
  return cachedModel;
}

export function setMlModel(modelObj) {
  cachedModel = modelObj;
}

function evalTree(tree, features) {
  let node = 0;
  while (tree.l[node] !== -1 && tree.r[node] !== -1) {
    const featIdx = tree.f[node];
    node = features[featIdx] <= tree.t[node] ? tree.l[node] : tree.r[node];
  }
  return tree.v[node];
}

export function predictFeatures(features, model = cachedModel) {
  if (!model || !model.trees || !model.trees.length) {
    return { label: 'UNLOADED', classIdx: -1, confidence: 0, probs: {} };
  }
  const nCls = model.classes.length;
  const sum = new Array(nCls).fill(0);
  for (const tree of model.trees) {
    const p = evalTree(tree, features);
    for (let c = 0; c < nCls; c++) sum[c] += p[c] || 0;
  }
  let bestIdx = 0;
  const probs = {};
  for (let c = 0; c < nCls; c++) {
    const avg = sum[c] / model.trees.length;
    probs[model.classes[c]] = Number(avg.toFixed(4));
    if (avg > sum[bestIdx] / model.trees.length) bestIdx = c;
  }
  return {
    label: model.classes[bestIdx],
    classIdx: bestIdx,
    confidence: Number((sum[bestIdx] / model.trees.length).toFixed(4)),
    probs,
  };
}

/**
 * Exact JS mirror of Python extract_features() in model/train_model.py.
 * Expects array of recent window samples (~2.5 s) from CrashDetector/telemetry:
 *   { tMs, linX, linY, linZ, rawG, gyroMagDegS, gxLP, gyLP, gzLP } in g & deg/s.
 */
export function extractWindowFeatures(windowSamples) {
  const n = windowSamples.length;
  if (n < 5) return null;

  let peakLin = 0;
  let sumLin = 0;
  let peakIdx = 0;
  let sumGyroSq = 0;
  let peakGyro = 0;
  let freefallCount = 0;
  let highGCount = 0;
  let maxJerk = 0;
  const linMags = new Array(n);

  for (let i = 0; i < n; i++) {
    const s = windowSamples[i];
    const lm = Math.sqrt(s.linX * s.linX + s.linY * s.linY + s.linZ * s.linZ);
    linMags[i] = lm;
    sumLin += lm;
    if (lm > peakLin) {
      peakLin = lm;
      peakIdx = i;
    }
    const gm = s.gyroMagDegS || 0;
    sumGyroSq += gm * gm;
    if (gm > peakGyro) peakGyro = gm;
    if ((s.rawG ?? 1) < 0.40) freefallCount += 1;
    if (lm >= 2.2) highGCount += 1;

    if (i > 0) {
      const dt = Math.max(0.005, Math.min(0.5, (s.tMs - windowSamples[i - 1].tMs) / 1000));
      const jerk = Math.abs(lm - linMags[i - 1]) / dt;
      if (jerk > maxJerk) maxJerk = jerk;
    }
  }

  const meanLin = sumLin / n;
  let varSum = 0;
  for (let i = 0; i < n; i++) varSum += (linMags[i] - meanLin) ** 2;
  const stdLin = Math.sqrt(varSum / n);

  const peakSample = windowSamples[peakIdx];
  const peakVertRatio = Math.abs(peakSample.linZ) / Math.max(1e-4, peakLin);
  const rmsGyro = Math.sqrt(sumGyroSq / n);
  const freefallFrac = freefallCount / n;
  const highGFrac = highGCount / n;

  // Net gravity vector tilt change across window
  let tiltDeg = 0;
  if (n >= 6) {
    const g0x = (windowSamples[0].gxLP + windowSamples[1].gxLP + windowSamples[2].gxLP) / 3;
    const g0y = (windowSamples[0].gyLP + windowSamples[1].gyLP + windowSamples[2].gyLP) / 3;
    const g0z = (windowSamples[0].gzLP + windowSamples[1].gzLP + windowSamples[2].gzLP) / 3;
    const g1x = (windowSamples[n - 1].gxLP + windowSamples[n - 2].gxLP + windowSamples[n - 3].gxLP) / 3;
    const g1y = (windowSamples[n - 1].gyLP + windowSamples[n - 2].gyLP + windowSamples[n - 3].gyLP) / 3;
    const g1z = (windowSamples[n - 1].gzLP + windowSamples[n - 2].gzLP + windowSamples[n - 3].gzLP) / 3;
    const n0 = Math.sqrt(g0x * g0x + g0y * g0y + g0z * g0z);
    const n1 = Math.sqrt(g1x * g1x + g1y * g1y + g1z * g1z);
    if (n0 > 1e-4 && n1 > 1e-4) {
      const dot = Math.max(-1, Math.min(1, (g0x * g1x + g0y * g1y + g0z * g1z) / (n0 * n1)));
      tiltDeg = (Math.acos(dot) * 180) / Math.PI;
    }
  }

  return [
    peakLin,
    meanLin,
    stdLin,
    peakVertRatio,
    rmsGyro,
    peakGyro,
    freefallFrac,
    highGFrac,
    maxJerk,
    tiltDeg,
  ];
}
