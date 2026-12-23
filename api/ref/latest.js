// GET /api/ref/latest: what REF asks (at most once a day) to show "UPDATE x.y.z".
// Answers {version, url, notes} from ref-release.json. Logs nothing about the caller.
import { readRelease } from './_release.js';

export default function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'GET only' });
  }
  try {
    const r = readRelease();
    // short CDN cache: a new version shows up within minutes of a deploy
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
    return res.status(200).json({
      version: r.version,
      url: 'https://www.danheale.com/ref/download',
      notes: r.notes,
    });
  } catch (err) {
    console.error('REF latest:', err?.message || err);
    return res.status(503).json({ error: 'unavailable' });
  }
}
