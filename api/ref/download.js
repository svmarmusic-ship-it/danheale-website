// GET /ref/download (rewritten here by vercel.json): sends the visitor to the
// latest installer. Windows visitors get the Windows installer once the
// "windows" "version" is set in ref-release.json; ?os=mac / ?os=windows choose.
import { readRelease } from './_release.js';

export default function handler(req, res) {
  let r;
  try {
    r = readRelease();
  } catch (err) {
    console.error('REF download:', err?.message || err);
    return res.status(503).send('The REF download is unavailable right now. Please try again later.');
  }
  const os = String(req.query?.os || '').toLowerCase();
  const ua = String(req.headers['user-agent'] || '');
  const wantsWindows = os === 'windows' || (os !== 'mac' && /Windows/i.test(ua));
  if (wantsWindows && !r.windows && os === 'windows') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).send('REF for Windows isn\'t out yet. The Mac installer is at https://www.danheale.com/ref/download?os=mac');
  }
  if (wantsWindows && !r.windows) {
    // a Windows visitor before there's a Windows version: say so, with the Mac link
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send('<!doctype html><meta charset="utf-8"><title>REF download</title>'
      + '<body style="font-family:system-ui;background:#0e0d14;color:#eee;padding:40px">'
      + '<p>REF for Windows is coming soon.</p>'
      + '<p><a style="color:#9d86ff" href="/ref/download?os=mac">Download REF for Mac</a></p></body>');
  }
  const target = wantsWindows ? r.windows.file : r.mac.file;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Location', target);
  return res.status(302).end();
}
