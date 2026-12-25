// Aggregates crashes, harsh jolts, and user speed-breaker reports into a
// prioritized Authority Road-Fix List using 40m Haversine spatial clustering.
// Outputs ranked hotspots, IRC-aligned remediation actions, CSV, and GeoJSON.

import { haversineMeters } from './geo.js';

const CLUSTER_RADIUS_M = 45;

export function buildFixList(events = [], breakers = []) {
  const clusters = [];

  for (const evt of events) {
    if (typeof evt.lat !== 'number' || typeof evt.lon !== 'number') continue;

    let match = null;
    let bestDist = Infinity;
    for (const c of clusters) {
      const d = haversineMeters(c.lat, c.lon, evt.lat, evt.lon);
      if (d <= CLUSTER_RADIUS_M && d < bestDist) {
        bestDist = d;
        match = c;
      }
    }

    if (!match) {
      // Snap metadata to closest known breaker within 50m if present
      let linkedBreaker = null;
      let bDist = Infinity;
      for (const b of breakers) {
        const d = haversineMeters(b.lat, b.lon, evt.lat, evt.lon);
        if (d <= 55 && d < bDist) {
          bDist = d;
          linkedBreaker = b;
        }
      }

      match = {
        clusterId: linkedBreaker ? `FIX-${linkedBreaker.id}` : `FIX-NEW-${clusters.length + 1}`,
        lat: evt.lat,
        lon: evt.lon,
        count: 0,
        crashCount: 0,
        joltCount: 0,
        reportCount: 0,
        nightCount: 0,
        fireFlagCount: 0,
        trappedFlagCount: 0,
        peakGMax: 0,
        avgSpeedKmhSum: 0,
        speedSamples: 0,
        breaker: linkedBreaker,
        lastSeen: evt.timestamp || null,
        notes: [],
      };
      clusters.push(match);
    }

    // Running centroid update
    const n = match.count;
    match.lat = (match.lat * n + evt.lat) / (n + 1);
    match.lon = (match.lon * n + evt.lon) / (n + 1);
    match.count += 1;

    if (evt.type === 'crash_sos') {
      match.crashCount += 1;
      const flags = evt.flags || [];
      if (flags.includes('FIRE')) match.fireFlagCount += 1;
      if (flags.includes('TRAPPED')) match.trappedFlagCount += 1;
    } else if (evt.type === 'breaker_report') {
      match.reportCount += 1;
    } else {
      match.joltCount += 1;
    }

    if (evt.night) match.nightCount += 1;
    if (typeof evt.peakG === 'number') match.peakGMax = Math.max(match.peakGMax, evt.peakG);
    if (typeof evt.speedKmh === 'number' && evt.speedKmh > 0) {
      match.avgSpeedKmhSum += evt.speedKmh;
      match.speedSamples += 1;
    }
    if (evt.timestamp && (!match.lastSeen || evt.timestamp > match.lastSeen)) {
      match.lastSeen = evt.timestamp;
    }
    if (evt.note && match.notes.length < 3) {
      match.notes.push(evt.note);
    }
  }

  const ranked = clusters.map((c) => {
    const unmarked = c.breaker ? !c.breaker.marked : true;
    const noLighting = c.breaker ? !c.breaker.litAtNight : c.nightCount > 0;
    const avgSpeed = c.speedSamples > 0 ? Math.round(c.avgSpeedKmhSum / c.speedSamples) : 0;

    // Transparent, auditable priority formula capped at 100
    const rawScore =
      c.crashCount * 38 +
      (c.fireFlagCount + c.trappedFlagCount) * 14 +
      c.joltCount * 9 +
      c.reportCount * 7 +
      (c.peakGMax >= 3.0 ? 12 : c.peakGMax >= 2.5 ? 6 : 0) +
      (unmarked ? 15 : 0) +
      (noLighting && c.nightCount >= 2 ? 10 : 0) +
      (avgSpeed >= 70 ? 8 : 0);

    const priorityScore = Math.min(100, Math.round(rawScore));
    const priorityBand =
      priorityScore >= 75 ? 'P1_URGENT' : priorityScore >= 45 ? 'P2_HIGH' : 'P3_MONITOR';

    const actions = [];
    if (!c.breaker) actions.push('Field-verify unmapped hump / sunken patch & add to breaker map');
    if (unmarked) actions.push('Apply high-visibility retroreflective paint & IRC:67 warning signage');
    if (c.crashCount > 0 || c.peakGMax >= 3.0) {
      actions.push('Reprofile hump to IRC:99 height/chord spec or replace with rumble strips');
    }
    if (noLighting && c.nightCount >= 1) actions.push('Add solar studs / cat-eyes or junction lighting');
    if (c.fireFlagCount > 0 || c.trappedFlagCount > 0) {
      actions.push('Audit adjacent median/pole hazard & nearest fire/extrication ETA');
    }
    if (actions.length === 0) {
      actions.push('Routine monitoring — verify markings before monsoon');
    }

    return {
      clusterId: c.clusterId,
      name: c.breaker ? c.breaker.name : `Unmapped Hazard Zone (${c.lat.toFixed(4)}, ${c.lon.toFixed(4)})`,
      kmMarker: c.breaker ? c.breaker.kmMarker : null,
      lat: Number(c.lat.toFixed(5)),
      lon: Number(c.lon.toFixed(5)),
      mappedBreakerId: c.breaker ? c.breaker.id : null,
      marked: !unmarked,
      priorityScore,
      priorityBand,
      totalEvents: c.count,
      crashCount: c.crashCount,
      joltCount: c.joltCount,
      reportCount: c.reportCount,
      nightCount: c.nightCount,
      fireFlagCount: c.fireFlagCount,
      trappedFlagCount: c.trappedFlagCount,
      peakGMax: Number(c.peakGMax.toFixed(2)),
      avgApproachSpeedKmh: avgSpeed,
      lastSeen: c.lastSeen,
      recommendedActions: actions,
    };
  });

  ranked.sort((a, b) => b.priorityScore - a.priorityScore || b.totalEvents - a.totalEvents);
  return ranked;
}

export function fixListToCsv(fixList) {
  const header = [
    'cluster_id',
    'priority_band',
    'priority_score',
    'name',
    'lat',
    'lon',
    'mapped_breaker_id',
    'marked',
    'crashes',
    'harsh_jolts',
    'reports',
    'night_events',
    'fire_flags',
    'trapped_flags',
    'peak_g_max',
    'avg_speed_kmh',
    'recommended_actions',
  ];
  const esc = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const rows = fixList.map((r) =>
    [
      r.clusterId,
      r.priorityBand,
      r.priorityScore,
      r.name,
      r.lat,
      r.lon,
      r.mappedBreakerId || '',
      r.marked ? 'yes' : 'no',
      r.crashCount,
      r.joltCount,
      r.reportCount,
      r.nightCount,
      r.fireFlagCount,
      r.trappedFlagCount,
      r.peakGMax,
      r.avgApproachSpeedKmh,
      r.recommendedActions.join(' | '),
    ]
      .map(esc)
      .join(',')
  );
  return [header.join(','), ...rows].join('\n');
}

export function fixListToGeoJson(fixList) {
  return {
    type: 'FeatureCollection',
    metadata: {
      generator: 'CrashBeacon Authority Fix-List',
      generatedAt: new Date().toISOString(),
      disclaimer: 'Contains synthetic/demo events unless replaced with field pilot logs.',
    },
    features: fixList.map((r) => ({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [r.lon, r.lat],
      },
      properties: {
        clusterId: r.clusterId,
        name: r.name,
        priorityBand: r.priorityBand,
        priorityScore: r.priorityScore,
        crashCount: r.crashCount,
        joltCount: r.joltCount,
        reportCount: r.reportCount,
        fireFlagCount: r.fireFlagCount,
        trappedFlagCount: r.trappedFlagCount,
        peakGMax: r.peakGMax,
        marked: r.marked,
        recommendedActions: r.recommendedActions,
      },
    })),
  };
}
