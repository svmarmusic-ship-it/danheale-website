// Shared by /api/ref/latest and /api/ref/download: reads ref-release.json.
//
// To publish a new REF:
//   1. put the installer in downloads/  (REF-<version>.pkg, and later
//      REF-<version>-Windows.exe)
//   2. change "version" (and "notes") in ref-release.json
// The Mac installer's name follows from the version, so nothing else changes.
import fs from 'node:fs';
import path from 'node:path';

const VERSION = /^\d+(\.\d+){1,3}$/;

export function readRelease() {
  const file = path.join(process.cwd(), 'ref-release.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const version = String(raw.version || '').trim();
  if (!VERSION.test(version)) throw new Error('ref-release.json: "version" must look like 1.0.1');
  const windowsVersion = String(raw.windowsVersion || '').trim();
  return {
    version,
    notes: String(raw.notes || '').slice(0, 500),
    mac: `/downloads/REF-${version}.pkg`,
    windows: VERSION.test(windowsVersion) ? `/downloads/REF-${windowsVersion}-Windows.exe` : null,
  };
}
