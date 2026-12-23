// Shared by /api/ref/latest and /api/ref/download: reads ref-release.json,
// which has a "mac" and a "windows" part, each {version, notes}.
//
// To publish a new REF:
//   1. put the installer in downloads/: REF-<version>.pkg (Mac) or
//      REF-<version>-Windows.exe (Windows)
//   2. change that platform's "version" (and "notes") in ref-release.json
// The installer's name follows from the version, so nothing else changes.
// An empty Windows "version" means there's no Windows release yet.
import fs from 'node:fs';
import path from 'node:path';

const VERSION = /^\d+(\.\d+){1,3}$/;

function platform(raw, file) {
  const version = String(raw?.version || '').trim();
  if (!VERSION.test(version)) return null;
  return { version, notes: String(raw?.notes || '').slice(0, 500), file };
}

export function readRelease() {
  const raw = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'ref-release.json'), 'utf8'));
  const mac = platform(raw.mac, '');
  if (!mac) throw new Error('ref-release.json: mac "version" must look like 1.0.1');
  mac.file = `/downloads/REF-${mac.version}.pkg`;
  const windows = platform(raw.windows, '');
  if (windows) windows.file = `/downloads/REF-${windows.version}-Windows.exe`;
  return { mac, windows };
}
