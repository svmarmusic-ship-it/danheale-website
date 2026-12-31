// POST /api/chain  { chain, email, hp }
// The email box on the free chain pages at shop.danheale.com posts here.
// Adds the address to the right Brevo list, emails the download link, and
// returns the link so the page can show it straight away.
const SHOP = 'https://shop.danheale.com';
const SITE = 'https://www.danheale.com';

// Brevo lists: 9 = Vocal Chain, 11 = Artist Chains. Each starts its own follow-up emails.
const CHAINS = {
  'free-vocal-chain': { name: 'free vocal chain', list: 9 },
  'sabrina-carpenter-style-vocal-chain': { name: 'Sabrina Carpenter style vocal chain', list: 11 },
  'charlie-puth-style-vocal-chain': { name: 'Charlie Puth style vocal chain', list: 11 },
  'anne-marie-style-vocal-chain': { name: 'Anne-Marie style vocal chain', list: 11 },
  'billie-eilish-horror-vocal-chain': { name: 'Billie Eilish horror vocal chain', list: 11 },
  'lil-nas-x-style-vocal-chain': { name: 'Lil Nas X style vocal chain', list: 11 },
  'luis-fonsi-style-vocal-chain': { name: 'Luis Fonsi style vocal chain', list: 11 },
  'olivia-dean-style-vocal-chain': { name: 'Olivia Dean style vocal chain', list: 11 },
  'uad-vocal-chain': { name: 'UAD vocal chain', list: 11 },
};

const EMAIL = /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]{2,}$/;

// Counts requests in Upstash, or in this instance's memory if that isn't set up or can't be reached.
const memory = new Map();
function overLocal(key, max, seconds) {
  const now = Date.now();
  if (memory.size > 5000) memory.clear();
  const m = memory.get(key);
  const next = m && m.until > now ? { n: m.n + 1, until: m.until } : { n: 1, until: now + seconds * 1000 };
  memory.set(key, next);
  return next.n > max;
}
async function overLimit(key, max, seconds) {
  const url = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return overLocal(key, max, seconds);
  try {
    const r = await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['INCR', key], ['EXPIRE', key, String(seconds), 'NX']]),
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) return overLocal(key, max, seconds);
    const [count] = await r.json();
    return Number(count?.result) > max;
  } catch {
    return overLocal(key, max, seconds);
  }
}

const brevo = (path, body) => fetch(`https://api.brevo.com/v3/${path}`, {
  method: 'POST',
  headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'api-key': process.env.BREVO_API_KEY },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(8000),
});

export function emailFor(chain, link) {
  const a = 'style="color:#7c5cff;font-weight:600;"';
  const guide = chain.list === 9
    ? 'Open this on your computer, as it\'s a zip. The PDF inside has my exact settings, plus free swaps if you\'re not on Logic.'
    : 'Open this on your Mac, as it\'s a zip with a Logic channel strip inside. There\'s a guide in there that shows you how to install it.';
  return {
    subject: `Your ${chain.name}`,
    htmlContent: '<html><body style="margin:0;padding:24px;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55;color:#111;"><div style="max-width:560px;">'
      + '<p>Hey,</p>'
      + `<p>Here's your ${chain.name}:<br><a ${a} href="${link}">Download it here</a></p>`
      + `<p>${guide}</p>`
      + `<p>The chain sorts one vocal. If you want doubles, harmonies, reverb and delay already set up in Logic, that's my <a ${a} href="${SHOP}/products/vocal-template">Vocal Template</a>.</p>`
      + '<p>Any questions, just reply. I read these.</p><p>Dan</p>'
      + '<p style="font-size:12px;color:#888;margin-top:32px;">You\'re getting this because you asked for this chain on shop.danheale.com. It also puts you on my email list, and every email from that has an unsubscribe link.</p>'
      + '</div></body></html>',
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', SHOP);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (req.headers.origin !== SHOP) return res.status(403).json({ error: 'Not allowed' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const slug = String(body.chain || '');
  const email = String(body.email || '').trim().toLowerCase();
  const chain = Object.hasOwn(CHAINS, slug) ? CHAINS[slug] : null;
  if (!chain) return res.status(400).json({ error: 'That chain isn\'t available.' });
  if (email.length > 254 || !EMAIL.test(email)) return res.status(400).json({ error: 'That email doesn\'t look right. Check it and try again.' });

  const link = `${SITE}/downloads/chains/${slug}.zip`;
  if (body.hp) return res.status(200).json({ url: link, emailed: false }); // hidden box filled in: a bot

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (await overLimit(`chain:ip:${ip}`, 20, 3600)) return res.status(429).json({ error: 'Too many tries. Please try again in an hour.' });
  // The same address can only be emailed the same chain 3 times a day
  const quiet = await overLimit(`chain:to:${email}:${slug}`, 3, 86400);

  const [added, sent] = await Promise.allSettled([
    brevo('contacts', { email, listIds: [chain.list], updateEnabled: true }),
    quiet ? Promise.resolve(null) : brevo('smtp/email', {
      sender: { name: 'Dan Heale', email: 'info@danheale.com' },
      replyTo: { name: 'Dan Heale', email: 'info@danheale.com' },
      to: [{ email }],
      tags: ['free-chain'],
      ...emailFor(chain, link),
    }),
  ]);
  for (const [what, r] of [['contact', added], ['email', sent]]) {
    if (r.status === 'rejected') console.error(`Chain ${what} failed:`, r.reason?.message);
    else if (r.value && !r.value.ok) console.error(`Chain ${what} failed:`, r.value.status, (await r.value.text()).slice(0, 300));
  }
  const emailed = sent.status === 'fulfilled' && !!sent.value?.ok;
  return res.status(200).json({ url: link, emailed });
}
