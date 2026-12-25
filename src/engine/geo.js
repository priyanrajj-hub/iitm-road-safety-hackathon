// Geographic utilities for CrashBeacon: Haversine distance, bearing,
// approach-angle checks, coordinate interpolation, and compact locator strings.

const EARTH_RADIUS_M = 6371000;

export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

export function bearingDeg(lat1, lon1, lat2, lon2) {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function smallestAngleDiffDeg(a, b) {
  const diff = Math.abs(((a - b) % 360) + 540) % 360 - 180;
  return Math.abs(diff);
}

/**
 * Checks whether a hazard at (targetLat, targetLon) is ahead of a vehicle
 * at (vehLat, vehLon) moving on `headingDeg`, within `coneHalfAngleDeg`.
 */
export function isAheadWithinCone(vehLat, vehLon, headingDeg, targetLat, targetLon, coneHalfAngleDeg = 42) {
  const brg = bearingDeg(vehLat, vehLon, targetLat, targetLon);
  return smallestAngleDiffDeg(headingDeg, brg) <= coneHalfAngleDeg;
}

export function offsetLatLon(lat, lon, bearingDegrees, distanceMeters) {
  const d = distanceMeters / EARTH_RADIUS_M;
  const theta = toRad(bearingDegrees);
  const phi1 = toRad(lat);
  const lam1 = toRad(lon);
  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(d) + Math.cos(phi1) * Math.sin(d) * Math.cos(theta)
  );
  const lam2 =
    lam1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(d) * Math.cos(phi1),
      Math.cos(d) - Math.sin(phi1) * Math.sin(phi2)
    );
  return { lat: toDeg(phi2), lon: toDeg(lam2) };
}

export function interpolateRoute(route, distanceMeters) {
  if (!route || route.length === 0) return { lat: 0, lon: 0, headingDeg: 0, totalMeters: 0 };
  if (route.length === 1) return { lat: route[0].lat, lon: route[0].lon, headingDeg: 0, totalMeters: 0 };

  let acc = 0;
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i];
    const b = route[i + 1];
    const seg = haversineMeters(a.lat, a.lon, b.lat, b.lon);
    if (acc + seg >= distanceMeters || i === route.length - 2) {
      const f = seg > 0 ? Math.max(0, Math.min(1, (distanceMeters - acc) / seg)) : 0;
      return {
        lat: a.lat + (b.lat - a.lat) * f,
        lon: a.lon + (b.lon - a.lon) * f,
        headingDeg: bearingDeg(a.lat, a.lon, b.lat, b.lon),
      };
    }
    acc += seg;
  }
  const last = route[route.length - 1];
  return { lat: last.lat, lon: last.lon, headingDeg: 0 };
}

export function routeTotalLengthMeters(route) {
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) {
    total += haversineMeters(route[i].lat, route[i].lon, route[i + 1].lat, route[i + 1].lon);
  }
  return total;
}

export function formatMapsUrl(lat, lon) {
  return `https://maps.google.com/?q=${lat.toFixed(5)},${lon.toFixed(5)}`;
}

export function formatOsmUrl(lat, lon) {
  return `https://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lon.toFixed(5)}#map=17/${lat.toFixed(5)}/${lon.toFixed(5)}`;
}
