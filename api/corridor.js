import fs from 'node:fs';
import path from 'node:path';

export default function handler(req, res) {
  const fp = path.join(process.cwd(), 'data', 'corridor_breakers.json');
  res.status(200).json(JSON.parse(fs.readFileSync(fp, 'utf8')));
}
