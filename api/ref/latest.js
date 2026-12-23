// GET /api/ref/latest?os=mac|windows: what REF asks (at most once a day) to
// show "UPDATE x.y.z". Answers {version, url, notes} for that platform from
// ref-release.json. No "os" means Mac (REF 1.0.1 for Mac asks without it).
// Logs nothing about the caller.
import { readRelease } from './_release.js';

export default function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'GET only' });
  }
  const os = String(req.query?.os || 'mac').toLowerCase();
  if (os !== 'mac' && os !== 'windows') return res.status(400).json({ error: 'os must be mac or windows' });
  let r;
  try {
    r = readRelease();
  } catch (err) {
    console.error('REF latest:', err?.message || err);
    return res.status(503).json({ error: 'unavailable' });
  }
  // short CDN cache: a new version shows up within minutes of a deploy
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
  const p = r[os];
  if (!p) return res.status(404).json({ error: 'not_released' });
  return res.status(200).json({
    version: p.version,
    url: `https://www.danheale.com/ref/download?os=${os}`,
    notes: p.notes,
  });
}
