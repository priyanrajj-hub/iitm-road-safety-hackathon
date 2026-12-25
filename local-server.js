// Zero-dependency Node.js HTTP server for CrashBeacon PoC.
// Serves the mobile-first PWA (`public/`), shared ES module engine (`src/engine/`),
// and REST API endpoints for the Authority Fix-List, SOS log, CSV/GeoJSON exports,
// and benchmark results (`eval/results.json`).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFixList, fixListToCsv, fixListToGeoJson } from './src/engine/fixListAggregator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

const PUBLIC_DIR = path.join(__dirname, 'public');
const ENGINE_DIR = path.join(__dirname, 'src', 'engine');
const DATA_DIR = path.join(__dirname, 'data');
const EVAL_RESULTS_PATH = path.join(__dirname, 'eval', 'results.json');
const MODEL_METRICS_PATH = path.join(__dirname, 'model', 'model_metrics.json');
const INDIA_STATS_PATH = path.join(__dirname, 'data', 'real_india_stats.json');
const STATE_EVENTS_PATH = path.join(DATA_DIR, 'runtime_events.json');
const CORRIDOR_PATH = path.join(DATA_DIR, 'corridor_breakers.json');
const INITIAL_EVENTS_PATH = path.join(DATA_DIR, 'initial_events.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.ino': 'text/plain; charset=utf-8',
  '.scad': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

function loadCorridor() {
  return JSON.parse(fs.readFileSync(CORRIDOR_PATH, 'utf8'));
}

function loadInitialEvents() {
  return JSON.parse(fs.readFileSync(INITIAL_EVENTS_PATH, 'utf8')).events || [];
}

function loadEvents() {
  if (fs.existsSync(STATE_EVENTS_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(STATE_EVENTS_PATH, 'utf8'));
    } catch {
      return loadInitialEvents();
    }
  }
  return loadInitialEvents();
}

function saveEvents(events) {
  fs.writeFileSync(STATE_EVENTS_PATH, JSON.stringify(events, null, 2));
}

function loadSosLog() {
  return sosLog;
}

const sosLog = [];

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function safeServe(res, baseDir, relPath) {
  const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(baseDir, normalized);
  if (!fullPath.startsWith(baseDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return false;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(fullPath).pipe(res);
  return true;
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://localhost:${PORT}`);
    const pathname = urlObj.pathname;

    try {
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'crashbeacon-poc', version: '1.0.0' });
      }

      if (pathname === '/api/corridor' && req.method === 'GET') {
        return sendJson(res, 200, loadCorridor());
      }

      if (pathname === '/api/events' && req.method === 'GET') {
        const events = loadEvents();
        const corridor = loadCorridor();
        return sendJson(res, 200, {
          events,
          fixList: buildFixList(events, corridor.breakers),
        });
      }

      if (pathname === '/api/events' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (typeof body.lat !== 'number' || typeof body.lon !== 'number') {
          return sendJson(res, 400, { error: 'lat and lon numbers required' });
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
          source: body.source || 'simulator_run',
        };
        events.unshift(evt);
        saveEvents(events);
        const corridor = loadCorridor();
        return sendJson(res, 201, { event: evt, fixList: buildFixList(events, corridor.breakers) });
      }

      if (pathname === '/api/events/reset' && req.method === 'POST') {
        if (fs.existsSync(STATE_EVENTS_PATH)) fs.unlinkSync(STATE_EVENTS_PATH);
        sosLog.length = 0;
        const events = loadEvents();
        const corridor = loadCorridor();
        return sendJson(res, 200, { ok: true, events, fixList: buildFixList(events, corridor.breakers) });
      }

      if (pathname === '/api/sos' && req.method === 'GET') {
        return sendJson(res, 200, { dispatches: loadSosLog() });
      }

      if (pathname === '/api/sos' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const existingIdx = sosLog.findIndex((s) => s.crashId === body.crashId);
        if (existingIdx >= 0) {
          sosLog[existingIdx] = body;
        } else {
          sosLog.unshift(body);
        }
        // Also register crash_sos in Authority Fix-List events
        if (body.location && typeof body.location.lat === 'number') {
          const events = loadEvents();
          if (!events.some((e) => e.id === body.crashId)) {
            events.unshift({
              id: body.crashId,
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
              source: 'simulator_sos',
            });
            saveEvents(events);
          } else {
            // Update hazard flags if user tapped FIRE / TRAPPED after dispatch
            const ev = events.find((e) => e.id === body.crashId);
            ev.flags = body.hazards?.flags || [];
            saveEvents(events);
          }
        }
        return sendJson(res, 201, { ok: true, total: sosLog.length });
      }

      if (pathname === '/api/export.csv' && req.method === 'GET') {
        const csv = fixListToCsv(buildFixList(loadEvents(), loadCorridor().breakers));
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="crashbeacon_fixlist.csv"',
        });
        return res.end(csv);
      }

      if (pathname === '/api/export.geojson' && req.method === 'GET') {
        const geo = fixListToGeoJson(buildFixList(loadEvents(), loadCorridor().breakers));
        res.writeHead(200, {
          'Content-Type': 'application/geo+json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="crashbeacon_fixlist.geojson"',
        });
        return res.end(JSON.stringify(geo, null, 2));
      }

      if (pathname === '/api/benchmarks' && req.method === 'GET') {
        if (!fs.existsSync(EVAL_RESULTS_PATH)) {
          return sendJson(res, 404, { error: 'Run `npm run benchmark` first.' });
        }
        const data = JSON.parse(fs.readFileSync(EVAL_RESULTS_PATH, 'utf8'));
        return sendJson(res, 200, data);
      }

      if (pathname === '/api/model' && req.method === 'GET') {
        const metrics = fs.existsSync(MODEL_METRICS_PATH) ? JSON.parse(fs.readFileSync(MODEL_METRICS_PATH, 'utf8')) : null;
        const india = fs.existsSync(INDIA_STATS_PATH) ? JSON.parse(fs.readFileSync(INDIA_STATS_PATH, 'utf8')) : null;
        return sendJson(res, 200, { metrics, india });
      }

      // HTTP Range streaming for HTML5 video seeking on local Node server
      if (pathname.endsWith('.mp4')) {
        const rel = pathname.slice(1);
        const fullPath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, ''));
        if (fullPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullPath)) {
          const stat = fs.statSync(fullPath);
          const range = req.headers.range;
          if (range) {
            const parts = range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': end - start + 1,
              'Content-Type': 'video/mp4',
            });
            return fs.createReadStream(fullPath, { start, end }).pipe(res);
          }
          res.writeHead(200, {
            'Content-Length': stat.size,
            'Accept-Ranges': 'bytes',
            'Content-Type': 'video/mp4',
          });
          return fs.createReadStream(fullPath).pipe(res);
        }
      }

      // Serve shared ES module engine directly to browser so single source of truth runs in both Node and PWA
      if (pathname.startsWith('/engine/')) {
        if (safeServe(res, ENGINE_DIR, pathname.slice('/engine/'.length))) return;
        res.writeHead(404);
        return res.end('Engine module not found');
      }

      // Serve static PWA files
      const staticPath = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (safeServe(res, PUBLIC_DIR, staticPath)) return;

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      console.error('Server error:', err);
      sendJson(res, 500, { error: err.message || 'Internal error' });
    }
  });
}

// Start server only when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CrashBeacon PoC running at http://localhost:${PORT}`);
    console.log(`  - Driver HUD + Evaluator Simulator: http://localhost:${PORT}/`);
    console.log(`  - Authority Fix-List CSV export:    http://localhost:${PORT}/api/export.csv`);
    console.log(`  - Authority Fix-List GeoJSON:       http://localhost:${PORT}/api/export.geojson`);
    console.log(`  - Benchmark Results JSON:           http://localhost:${PORT}/api/benchmarks`);
  });
}
