import fs from 'node:fs';
import path from 'node:path';

export default function handler(req, res) {
  const metrics = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'model', 'model_metrics.json'), 'utf8'));
  const india = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'real_india_stats.json'), 'utf8'));
  res.status(200).json({ metrics, india });
}
