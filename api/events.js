import fs from 'node:fs';
import path from 'node:path';
import { buildFixList } from '../src/engine/fixListAggregator.js';

const TMP_EVENTS = '/tmp/crashbeacon_events.json';

function loadCorridor() {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'corridor_breakers.json'), 'utf8'));
}

function loadEvents() {
  if (fs.existsSync(TMP_EVENTS)) {
    try {
      return JSON.parse(fs.readFileSync(TMP_EVENTS, 'utf8'));
    } catch {
      // fall through
    }
  }
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'initial_events.json'), 'utf8')).events || [];
}

function saveEvents(evts) {
  fs.writeFileSync(TMP_EVENTS, JSON.stringify(evts, null, 2));
}

export default function handler(req, res) {
  const corridor = loadCorridor();
  if (req.method === 'GET') {
    const events = loadEvents();
    return res.status(200).json({ events, fixList: buildFixList(events, corridor.breakers) });
  }
  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    if (typeof body.lat !== 'number' || typeof body.lon !== 'number') {
      return res.status(400).json({ error: 'lat and lon numbers required' });
    }
    const events = loadEvents();
    const evt = {
      id: body.id || `EVT-${Date.now()}`,
      type: body.type || 'harsh_jolt',
      lat: Number(body.lat.toFixed(5)),
      lon: Number(body.lon.toFixed(5)),
      peakG: Number(body.peakG || 0),
      speedKmh: Number(body.speedKmh || 0),
      timestamp: body.timestamp || new Date().toISOString(),
      night: typeof body.night === 'boolean' ? body.night : true,
      breakerId: body.breakerId || null,
      flags: Array.isArray(body.flags) ? body.flags : [],
      note: body.note || '',
      source: body.source || 'vercel_live_run',
    };
    events.unshift(evt);
    saveEvents(events);
    return res.status(201).json({ event: evt, fixList: buildFixList(events, corridor.breakers) });
  }
  if (req.method === 'DELETE') {
    if (fs.existsSync(TMP_EVENTS)) fs.unlinkSync(TMP_EVENTS);
    const events = loadEvents();
    return res.status(200).json({ ok: true, events, fixList: buildFixList(events, corridor.breakers) });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}
