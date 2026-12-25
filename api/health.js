export default function handler(req, res) {
  res.status(200).json({ ok: true, service: 'crashbeacon-vercel', version: '2.0.0' });
}
