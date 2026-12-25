import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../local-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function req(port, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const r = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

const server = createServer();
await new Promise((res) => server.listen(0, '127.0.0.1', res));
const { port } = server.address();

try {
  const checks = [
    ['GET', '/api/health', 200],
    ['GET', '/', 200],
    ['GET', '/app.js', 200],
    ['GET', '/engine/crashDetector.js', 200],
    ['GET', '/api/corridor', 200],
    ['GET', '/api/events', 200],
    ['GET', '/api/benchmarks', 200],
    ['GET', '/api/export.csv', 200],
    ['GET', '/api/export.geojson', 200],
  ];
  for (const [m, p, expected] of checks) {
    const r = await req(port, m, p);
    if (r.status !== expected) throw new Error(`${m} ${p} -> ${r.status} (expected ${expected})`);
    console.log(`OK ${m} ${p} (${r.status}, ${r.text.length} bytes)`);
  }
  const post = await req(port, 'POST', '/api/events', {
    type: 'harsh_jolt',
    lat: 12.8852,
    lon: 80.0981,
    peakG: 2.9,
    speedKmh: 76,
    note: 'smoke test',
  });
  if (post.status !== 201) throw new Error(`POST /api/events -> ${post.status}`);
  console.log('OK POST /api/events (201)');
  await req(port, 'POST', '/api/events/reset');
  console.log('OK POST /api/events/reset (200)');
} finally {
  server.close();
  const rt = path.join(rootDir, 'data', 'runtime_events.json');
  if (fs.existsSync(rt)) fs.unlinkSync(rt);
}
