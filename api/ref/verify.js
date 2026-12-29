// REF licence check: POST /api/ref/verify  { "licence_key": "ABCDE-12345-FGHIJ-67890" }
//
// REF (the plugin) calls this instead of Payhip, so the Payhip product secret
// never ships inside the plugin. Answers only valid / invalid plus a status:
//
//   200 { valid: true,  status: "active",   message }   key is good
//   200 { valid: false, status: "invalid",  message }   unknown key
//   200 { valid: false, status: "disabled", message }   key turned off on Payhip (e.g. refund)
//   400 { valid: false, status: "bad_request", message } no JSON / no key in the request
//   429 { valid: false, status: "rate_limited", message } too many checks: try later
//   503 { valid: false, status: "not_configured" | "unavailable", message }
//
// REF removes a stored key ONLY on a 200 "invalid"/"disabled". Everything else
// (rate limit, Payhip down, secret missing) is covered by REF's 7-day offline grace.
//
// Keys come from two shops:
//   Shopify  "01002-1A2B3-C4D5E-6F708": the order number, then the first 15
//            characters of HMAC-SHA256("REF:<order number>") in capitals. The
//            Shopify order confirmation email works out the same key with the
//            same private code, so nothing has to be stored or looked up.
//            To switch one off (a refund), add the order number to ref-blocked.json.
//   Payhip   everything else is checked with Payhip, as before.
//
// Vercel environment variables:
//   REF_SHOP_CODE              private code shared with the Shopify order email
//                              (32+ characters). Never change it: that would turn
//                              off every key sold on Shopify.
//   PAYHIP_REF_SECRET          required: REF's product secret key from Payhip
//   UPSTASH_REDIS_REST_URL     optional: shared rate limiting across all instances
//   UPSTASH_REDIS_REST_TOKEN   optional: (without them each instance counts on its own)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PAYHIP_VERIFY = 'https://payhip.com/api/v2/license/verify';

// per IP: 10 checks per 10 minutes. per key: 30 per hour (a key shared around).
const LIMITS = [
  { name: 'ip', windowSec: 600, max: 10 },
  { name: 'key', windowSec: 3600, max: 30 },
];

const KEY_PATTERN = /^[A-Za-z0-9-]{4,64}$/;

// --- rate limiting -----------------------------------------------------------
const memory = new Map(); // "name:id:window" -> count (per instance, best effort)

async function hit(name, id, windowSec) {
  const window = Math.floor(Date.now() / 1000 / windowSec);
  const bucket = `ref-verify:${name}:${id}:${window}`;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    try {
      const r = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify([['INCR', bucket], ['EXPIRE', bucket, String(windowSec + 5)]]),
        signal: AbortSignal.timeout(2000),
      });
      if (r.ok) {
        const out = await r.json();
        const count = Number(out?.[0]?.result);
        if (Number.isFinite(count)) return count;
      }
    } catch {
      // Redis hiccup: fall back to this instance's own count
    }
  }

  if (memory.size > 5000) {
    for (const k of memory.keys()) if (!k.endsWith(`:${window}`)) memory.delete(k);
    if (memory.size > 5000) memory.clear();
  }
  const count = (memory.get(bucket) || 0) + 1;
  memory.set(bucket, count);
  return count;
}

async function rateLimited(ip, key) {
  for (const l of LIMITS) {
    const id = l.name === 'ip' ? ip : key.toUpperCase();
    if ((await hit(l.name, id, l.windowSec)) > l.max) return l.windowSec;
  }
  return 0;
}

// --- helpers -----------------------------------------------------------------
function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.headers['x-real-ip'] || '') || 'unknown';
}

function mask(key) {
  return key.length <= 10 ? '***' : `${key.slice(0, 5)}…${key.slice(-5)}`;
}

function send(res, code, valid, status, message, extraHeaders = {}) {
  res.setHeader('Cache-Control', 'no-store');
  for (const [h, v] of Object.entries(extraHeaders)) res.setHeader(h, v);
  return res.status(code).json({ valid, status, message });
}

function readKey(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  const key = body && typeof body === 'object' ? body.licence_key ?? body.license_key : undefined;
  return typeof key === 'string' ? key.trim() : '';
}

// --- Shopify -----------------------------------------------------------------
const SHOP_KEY = /^(\d{5,8})-([0-9A-F]{5})-([0-9A-F]{5})-([0-9A-F]{5})$/;

// 'active' | 'disabled', or null when it isn't one of our Shopify keys
export function checkShopKey(key, code, blocked = readBlocked()) {
  const m = SHOP_KEY.exec(key.toUpperCase());
  if (!m || typeof code !== 'string' || code.length < 32) return null;
  const order = String(Number(m[1]));
  if (order.padStart(5, '0') !== m[1]) return null;
  const want = crypto.createHmac('sha256', code).update(`REF:${order}`).digest('hex').slice(0, 15).toUpperCase();
  const got = m[2] + m[3] + m[4];
  if (!crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) return null;
  return blocked.includes(order) ? 'disabled' : 'active';
}

function readBlocked() {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'ref-blocked.json'), 'utf8'));
    return Array.isArray(list) ? list.map((n) => String(n).replace(/\D/g, '')) : [];
  } catch (err) {
    console.error('REF verify: ref-blocked.json:', err?.message || err);
    return [];
  }
}

// --- Payhip ------------------------------------------------------------------
// Payhip's docs: success = {"data": {"enabled": true, ...}}; "If verification
// fails, you will receive an empty response." Anything that is neither (an
// HTML error page, an odd status) is treated as "unavailable", never "invalid",
// so a Payhip outage can't switch off anyone's licence.
async function askPayhip(key, secret, info = {}) {
  let r;
  try {
    r = await fetch(`${PAYHIP_VERIFY}?license_key=${encodeURIComponent(key)}`, {
      headers: { 'product-secret-key': secret, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    console.error('REF verify: Payhip unreachable:', err?.name || err);
    info.reply = 'network ' + (err?.name || 'error');
    return 'unavailable';
  }

  if (r.status === 401 || r.status === 403) {
    console.error('REF verify: Payhip refused the product secret (HTTP %d)', r.status);
    return 'not_configured';
  }
  if (r.status === 429 || r.status >= 500) {
    console.error('REF verify: Payhip HTTP %d', r.status);
    info.reply = `HTTP ${r.status}`;
    return 'unavailable';
  }

  const text = (await r.text().catch(() => '')).trim();
  info.reply = `HTTP ${r.status}`;
  if (!text) return r.status < 300 || r.status === 404 ? 'invalid' : 'unavailable';

  let json;
  try { json = JSON.parse(text); } catch {
    info.reply += ' non-JSON';
    console.error('REF verify: Payhip sent non-JSON (HTTP %d)', r.status);
    return 'unavailable';
  }

  if (json && typeof json === 'object') {
    info.reply += ' keys:' + Object.keys(json).slice(0, 6).join(',');
    if (typeof json.code === 'string') info.reply += ' code:' + json.code.slice(0, 40);
    if (typeof json.message === 'string') info.reply += ' msg:' + json.message.slice(0, 60);
    if ('data' in json) info.reply += ' data:' + (Array.isArray(json.data) ? 'array' : typeof json.data);
  }
  // An unknown key (seen live, Dec 2026): HTTP 400 {"data": [], "error": ...}.
  // Not what the docs say ("an empty response"), so both are treated as invalid.
  if (r.status === 400 && json && typeof json === 'object' && 'error' in json
      && (json.data == null || (Array.isArray(json.data) && json.data.length === 0))) {
    console.log('REF verify: Payhip says no such key:', String(json.error?.message ?? json.error).slice(0, 80));
    return 'invalid';
  }
  const data = json && typeof json === 'object' ? json.data : undefined;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    if (typeof data.license_key === 'string' && data.license_key.toUpperCase() !== key.toUpperCase()) {
      console.error('REF verify: Payhip answered for a different key');
      return 'unavailable';
    }
    return data.enabled === true ? 'active' : 'disabled';
  }
  // JSON without key data (e.g. {}, {"data": null}, an error object) = not a valid key
  return r.status < 300 || r.status === 404 ? 'invalid' : 'unavailable';
}

const MESSAGES = {
  active: 'Licence active.',
  invalid: "That key wasn't recognised.",
  disabled: 'This licence key has been turned off.',
  unavailable: "Couldn't check the key right now. Please try again later.",
  not_configured: "Licence checks aren't set up yet. Please try again later.",
};

// --- handler -----------------------------------------------------------------
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return send(res, 405, false, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
  }

  const key = readKey(req);
  if (!key) return send(res, 400, false, 'bad_request', 'No licence key in the request.');

  const ip = clientIp(req);
  const retryAfter = await rateLimited(ip, key);
  if (retryAfter) {
    return send(res, 429, false, 'rate_limited', 'Too many checks. Please wait a few minutes and try again.',
                { 'Retry-After': String(retryAfter) });
  }

  // a key Payhip could never have issued: no need to ask
  if (!KEY_PATTERN.test(key)) return send(res, 200, false, 'invalid', MESSAGES.invalid);

  const shop = checkShopKey(key, process.env.REF_SHOP_CODE?.trim());
  if (shop) {
    console.log('REF verify: %s -> %s (Shopify)', mask(key), shop);
    return send(res, 200, shop === 'active', shop, MESSAGES[shop]);
  }
  // looks like a Shopify key but the code isn't set: never call it "invalid"
  if ((process.env.REF_SHOP_CODE?.trim().length ?? 0) < 32 && SHOP_KEY.test(key.toUpperCase())) {
    console.error('REF verify: REF_SHOP_CODE is not set, or too short');
    return send(res, 503, false, 'not_configured', MESSAGES.not_configured);
  }

  const secret = process.env.PAYHIP_REF_SECRET;
  if (!secret) {
    console.error('REF verify: PAYHIP_REF_SECRET is not set');
    return send(res, 503, false, 'not_configured', MESSAGES.not_configured);
  }

  const info = {};
  const status = await askPayhip(key, secret, info);
  console.log('REF verify: %s -> %s (%s)', mask(key), status, info.reply || '-');
  // what Payhip answered (status number and error code only), to diagnose "unavailable"
  if (status === 'unavailable' && info.reply) res.setHeader('X-Payhip-Reply', info.reply.replace(/[^\w .,:-]/g, ''));

  if (status === 'active') return send(res, 200, true, status, MESSAGES.active);
  if (status === 'invalid' || status === 'disabled') return send(res, 200, false, status, MESSAGES[status]);
  return send(res, 503, false, status, MESSAGES[status]);
}
