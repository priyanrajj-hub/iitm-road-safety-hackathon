import fs from 'node:fs';
import path from 'node:path';

const TMP_EVENTS = '/tmp/crashbeacon_events.json';

export default function handler(req, res) {
  if (req.method !== 'POST') return res.status(200).json({ ok: true, note: 'POST simulated SOS payload here' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  if (body.location && typeof body.location.lat === 'number') {
    const base = fs.existsSync(TMP_EVENTS)
      ? JSON.parse(fs.readFileSync(TMP_EVENTS, 'utf8'))
      : (JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'initial_events.json'), 'utf8')).events || []);
    const existing = base.find((e) => e.id === body.crashId);
    if (existing) {
      existing.flags = body.hazards?.flags || [];
    } else {
      base.unshift({
        id: body.crashId || `CB-${Date.now()}`,
        type: 'crash_sos',
        lat: body.location.lat,
        lon: body.location.lon,
        peakG: body.kinematics?.peakLinearG || 0,
        speedKmh: body.kinematics?.speedBeforeKmh || 0,
        timestamp: body.timestamp || new Date().toISOString(),
        night: true,
        breakerId: body.context?.nearbyBreakerId || null,
        flags: body.hazards?.flags || [],
        note: `Simulated SOS (${body.context?.detectionToDispatchSec ?? 0}s)`,
        source: 'vercel_sos_sim',
      });
    }
    fs.writeFileSync(TMP_EVENTS, JSON.stringify(base, null, 2));
  }
  res.status(201).json({ ok: true });
}
