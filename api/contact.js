/* ============================================
   INSIDE LEADS: /api/contact (Vercel serverless function)
   Emails contact form leads and newsletter signups to John via Resend.

   POST JSON:
     { type: "lead", service, budget, name, company, email, phone,
       website, description, notes, source, company_site (honeypot) }
     { type: "newsletter", email, source, page, company_site }

   Environment variables (Vercel > Project > Settings > Environment Variables):
     RESEND_API_KEY  required. From resend.com > API Keys.
     CONTACT_TO      optional. Inbox for notifications. Default john@getinsideleads.com
                     (before a domain is verified in Resend, this must be the
                     email address the Resend account was created with).
     CONTACT_FROM    optional. Default "Inside Leads Website <onboarding@resend.dev>".
                     After verifying getinsideleads.com in Resend, use e.g.
                     "Inside Leads Website <leads@getinsideleads.com>".
   ============================================ */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LIMITS = { name: 120, company: 160, email: 200, phone: 40, website: 300, service: 60, budget: 40, description: 5000, notes: 3000, source: 60, page: 300 };
const RATE_LIMIT = 6; // submissions per IP per 10 minutes, per instance
const hits = new Map();

const clean = (v, max) => String(v == null ? '' : v).replace(/\r/g, '').trim().slice(0, max);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 600e3);
  if (list.length >= RATE_LIMIT) { hits.set(ip, list); return true; }
  list.push(now);
  hits.set(ip, list);
  return false;
}

function buildEmail(kind, f, meta) {
  if (kind === 'newsletter') {
    return {
      subject: `New newsletter signup: ${f.email}`,
      text: `New blog newsletter signup\n\nEmail: ${f.email}\nPage: ${f.page || '(unknown)'}\nTime: ${meta.when}\n`,
      html: `<h2 style="font-family:Arial,sans-serif">New newsletter signup</h2>
<p style="font-family:Arial,sans-serif"><strong>Email:</strong> <a href="mailto:${esc(f.email)}">${esc(f.email)}</a><br>
<strong>Page:</strong> ${esc(f.page || '(unknown)')}<br><strong>Time:</strong> ${esc(meta.when)}</p>`,
    };
  }
  const rows = [
    ['Name', f.name], ['Email', f.email], ['Phone', f.phone], ['Company', f.company], ['Website', f.website],
    ['Service', f.service], ['Budget', f.budget], ['Source', f.source], ['Submitted', meta.when],
  ];
  const label = f.source === 'free_seo_audit' ? 'Free SEO audit request' : 'New lead';
  const subject = `${label}: ${f.name}${f.company ? ` (${f.company})` : ''} | ${f.service || 'General'}${f.budget ? `, ${f.budget}` : ''}`;
  const text = `${label} from getinsideleads.com\n\n` +
    rows.map(([k, v]) => `${k}: ${v || '-'}`).join('\n') +
    `\n\nProject description:\n${f.description || '(none)'}\n\nAdditional notes:\n${f.notes || '(none)'}\n\nReply to this email to answer ${f.name} directly.\n`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:620px">
<h2 style="margin:0 0 12px">${esc(label)}</h2>
<table cellpadding="6" style="border-collapse:collapse;font-size:14px">
${rows.map(([k, v]) => `<tr><td style="color:#666;vertical-align:top;white-space:nowrap"><strong>${esc(k)}</strong></td><td>${
    k === 'Email' && v ? `<a href="mailto:${esc(v)}">${esc(v)}</a>`
    : k === 'Phone' && v ? `<a href="tel:${esc(v.replace(/[^\d+]/g, ''))}">${esc(v)}</a>`
    : esc(v || '-')}</td></tr>`).join('\n')}
</table>
<h3 style="margin:20px 0 6px">Project description</h3>
<p style="white-space:pre-wrap;margin:0">${esc(f.description || '(none)')}</p>
<h3 style="margin:20px 0 6px">Additional notes</h3>
<p style="white-space:pre-wrap;margin:0">${esc(f.notes || '(none)')}</p>
<p style="color:#888;font-size:12px;margin-top:24px">Reply to this email to answer ${esc(f.name)} directly.</p>
</div>`;
  return { subject, text, html };
}

async function sendEmail({ subject, text, html, replyTo }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw Object.assign(new Error('RESEND_API_KEY is not set'), { config: true });
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.CONTACT_FROM || 'Inside Leads Website <onboarding@resend.dev>',
      to: [process.env.CONTACT_TO || 'john@getinsideleads.com'],
      reply_to: replyTo,
      subject,
      text,
      html,
    }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};

  // Honeypot: bots fill hidden fields. Pretend success, send nothing.
  if (body.company_site) return res.status(200).json({ success: true });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) return res.status(429).json({ error: 'Too many submissions. Please wait a few minutes and try again.' });

  const kind = body.type === 'newsletter' ? 'newsletter' : 'lead';
  const f = {};
  for (const k of Object.keys(LIMITS)) f[k] = clean(body[k], LIMITS[k]);

  if (!EMAIL_RE.test(f.email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (kind === 'lead' && (!f.name || !f.service)) return res.status(400).json({ error: 'Please fill in your name and the service you need.' });

  const when = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) + ' ET';
  const email = buildEmail(kind, f, { when });

  try {
    await sendEmail({ ...email, replyTo: f.email });
    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('contact email failed:', e.message, '| lead:', JSON.stringify({ kind, ...f }));
    return res.status(502).json({ error: 'We could not send your message. Please email john@getinsideleads.com.' });
  }
};

module.exports.buildEmail = buildEmail;
