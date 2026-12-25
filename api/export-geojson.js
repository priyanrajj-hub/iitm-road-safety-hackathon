import fs from 'node:fs';
import path from 'node:path';
import { buildFixList, fixListToGeoJson } from '../src/engine/fixListAggregator.js';

const TMP_EVENTS = '/tmp/crashbeacon_events.json';

export default function handler(req, res) {
  const corridor = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'corridor_breakers.json'), 'utf8'));
  const events = fs.existsSync(TMP_EVENTS)
    ? JSON.parse(fs.readFileSync(TMP_EVENTS, 'utf8'))
    : (JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'initial_events.json'), 'utf8')).events || []);
  const geo = fixListToGeoJson(buildFixList(events, corridor.breakers));
  res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="crashbeacon_fixlist.geojson"');
  res.status(200).send(JSON.stringify(geo, null, 2));
}
