/* ============================================
   INSIDE LEADS: /api/seo-audit (Vercel serverless function)
   Free SEO audit for one public web page.

   POST { "url": "example.com" }  ->  { "data": AuditResult }  or  { "error": "..." }

   Categories: on_page, technical, local, ai_search, speed
   No database: nothing about the visitor is stored. Rate limiting is
   best-effort per server instance.
   ============================================ */

const dns = require('node:dns').promises;
const net = require('node:net');

const UA = 'InsideLeads-SEO-Audit/2.0 (+https://www.getinsideleads.com/free-seo-audit)';
const MAX_BYTES = 2.5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const RATE_LIMIT = 8; // audits per IP per hour, per instance
const hits = new Map();

const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'ClaudeBot', 'Claude-SearchBot', 'Google-Extended'];
const LOCAL_TYPES = /"@type"\s*:\s*\[?[^\]}]*"(LocalBusiness|ProfessionalService|HomeAndConstructionBusiness|HVACBusiness|Plumber|Electrician|RoofingContractor|GeneralContractor|HousePainter|Locksmith|MovingCompany|AutoRepair|LegalService|Attorney|Dentist|MedicalBusiness|MedicalClinic|Physician|RealEstateAgent|Restaurant|Store|AutomotiveBusiness|EmergencyService|FinancialService|HealthAndBeautyBusiness|DaySpa|BeautySalon|HairSalon|ChildCare|CleaningService|PestControl|LandscapingBusiness)"/i;

/* ---------------- URL safety ---------------- */

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

async function assertPublic(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { throw userError('Please enter a valid website address.'); }
  if (!/^https?:$/.test(u.protocol)) throw userError('Only http and https websites can be audited.');
  if (u.port && !['80', '443'].includes(u.port)) throw userError('Please enter a standard public website address.');
  const host = u.hostname;
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost') {
    throw userError('Please enter a public website address.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw userError('Please enter a public website address.');
    return u;
  }
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); } catch { throw userError('We could not find that website. Check the address and try again.'); }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw userError('Please enter a public website address.');
  return u;
}

function userError(message, status = 422) {
  const e = new Error(message);
  e.userFacing = true;
  e.status = status;
  return e;
}

function normalizeUrl(raw) {
  const t = String(raw || '').trim();
  if (!t) return '';
  return /^https?:\/\//i.test(t) ? t : 'https://' + t;
}

/* ---------------- Fetching ---------------- */

async function fetchSafe(urlStr, { timeout = 12000, accept = 'text/html,application/xhtml+xml', maxBytes = MAX_BYTES } = {}) {
  let current = urlStr;
  const chain = [];
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    await assertPublic(current);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await fetch(current, {
        redirect: 'manual',
        signal: ctrl.signal,
        headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en-US,en;q=0.9' },
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      chain.push({ from: current, status: res.status });
      current = new URL(res.headers.get('location'), current).toString();
      continue;
    }
    const body = await readLimited(res, maxBytes);
    return { res, body, finalUrl: current, redirects: chain };
  }
  throw userError('That website redirects too many times.');
}

async function readLimited(res, maxBytes) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { await reader.cancel(); break; }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

async function fetchText(urlStr, timeout = 5000) {
  try {
    const { res, body } = await fetchSafe(urlStr, { timeout, accept: '*/*', maxBytes: 512 * 1024 });
    return { ok: res.status === 200, status: res.status, type: res.headers.get('content-type') || '', body };
  } catch {
    return { ok: false, status: 0, type: '', body: '' };
  }
}

/* ---------------- HTML helpers ---------------- */

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const strip = (s) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function metaContent(html, attr, value) {
  const re1 = new RegExp(`<meta[^>]+${attr}=["']${value}["'][^>]*content=["']([^"']*)["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*${attr}=["']${value}["']`, 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? decode(m[1]).trim() : null;
}

function visibleText(html) {
  return strip(html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(nav|footer|header)[\s\S]*?<\/\1>/gi, ' '));
}

/** Is a user-agent group in robots.txt fully disallowed ("Disallow: /")? */
function robotsBlocks(robots, bot) {
  const groups = [];
  let cur = null;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [k, ...rest] = line.split(':');
    const key = k.trim().toLowerCase();
    const val = rest.join(':').trim();
    if (key === 'user-agent') {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
    } else if (cur && (key === 'disallow' || key === 'allow')) {
      cur.rules.push({ key, val });
    }
  }
  const pick = groups.find((g) => g.agents.includes(bot.toLowerCase())) || groups.find((g) => g.agents.includes('*'));
  if (!pick) return false;
  const allowRoot = pick.rules.some((r) => r.key === 'allow' && r.val === '/');
  return !allowRoot && pick.rules.some((r) => r.key === 'disallow' && r.val === '/');
}

/* ---------------- Audit ---------------- */

function scoreCategory(checks, category) {
  const cat = checks.filter((c) => c.category === category);
  if (!cat.length) return 100;
  const w = { critical: 4, high: 3, medium: 2, low: 1 };
  let total = 0, penalty = 0;
  for (const c of cat) {
    total += w[c.priority];
    if (c.status === 'fail') penalty += w[c.priority];
    else if (c.status === 'warn') penalty += w[c.priority] * 0.4;
  }
  return Math.round(Math.max(0, (1 - penalty / total) * 100));
}

function buildAudit({ html, finalUrl, responseMs, httpRedirectsToHttps, robots, sitemapOk, llmsOk }) {
  const checks = [];
  const add = (c) => checks.push(c);
  const u = new URL(finalUrl);
  const head = (html.match(/<head[\s\S]*?<\/head>/i) || [html])[0];
  const text = visibleText(html);
  const words = text ? text.split(' ').length : 0;
  const jsonLd = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');

  /* ---- On-page ---- */
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleM ? strip(titleM[1]) : '';
  add({
    id: 'title', category: 'on_page', priority: 'critical', title: 'Page title',
    description: 'The title is the clickable headline in Google results.',
    status: !title ? 'fail' : title.length < 25 || title.length > 65 ? 'warn' : 'pass',
    detail: !title ? 'No <title> tag found. Add one that names your service and city.'
      : `"${title.slice(0, 90)}" is ${title.length} characters.${title.length > 65 ? ' Google cuts titles off after about 60 characters.' : title.length < 25 ? ' Short titles miss chances to name your service and city.' : ''}`,
  });

  const desc = metaContent(head, 'name', 'description');
  add({
    id: 'meta_description', category: 'on_page', priority: 'high', title: 'Meta description',
    description: 'The short summary under your title in search results. It drives clicks.',
    status: !desc ? 'fail' : desc.length < 70 || desc.length > 165 ? 'warn' : 'pass',
    detail: !desc ? 'No meta description found. Write 120 to 160 characters that sell the click.'
      : `${desc.length} characters.${desc.length > 165 ? ' It will be cut off in results.' : desc.length < 70 ? ' Short descriptions often get replaced by Google.' : ''}`,
  });

  const h1s = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => strip(m[1])).filter(Boolean);
  add({
    id: 'h1', category: 'on_page', priority: 'high', title: 'Main heading (H1)',
    description: 'One clear H1 tells search engines and visitors what the page is about.',
    status: h1s.length === 1 ? 'pass' : h1s.length === 0 ? 'fail' : 'warn',
    detail: h1s.length === 0 ? 'No H1 heading found.' : h1s.length === 1 ? `"${h1s[0].slice(0, 90)}"` : `${h1s.length} H1 headings found. Use one.`,
  });

  const h2Count = (html.match(/<h2[\s>]/gi) || []).length;
  add({
    id: 'h2', category: 'on_page', priority: 'medium', title: 'Section headings (H2)',
    description: 'Subheadings organize content and help pages rank for related searches.',
    status: h2Count >= 2 ? 'pass' : h2Count === 1 ? 'warn' : 'fail',
    detail: `${h2Count} H2 heading${h2Count === 1 ? '' : 's'} found.`,
  });

  add({
    id: 'content_depth', category: 'on_page', priority: 'medium', title: 'Content depth',
    description: 'Thin pages rarely rank. Service pages usually need 300+ words of real content.',
    status: words >= 300 ? 'pass' : words >= 150 ? 'warn' : 'fail',
    detail: `About ${words} words of body content (navigation and footer excluded).`,
  });

  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const noAlt = imgs.filter((t) => !/\balt\s*=\s*["'][^"']+["']/i.test(t) && !/\balt\s*=\s*["']["']/i.test(t)).length;
  add({
    id: 'img_alt', category: 'on_page', priority: 'medium', title: 'Image alt text',
    description: 'Alt text helps image search, accessibility and context for search engines.',
    status: !imgs.length || noAlt === 0 ? 'pass' : noAlt / imgs.length > 0.3 ? 'fail' : 'warn',
    detail: !imgs.length ? 'No images on the page.' : `${imgs.length - noAlt} of ${imgs.length} images have alt text.`,
  });

  const og = metaContent(head, 'property', 'og:title') && metaContent(head, 'property', 'og:image');
  add({
    id: 'open_graph', category: 'on_page', priority: 'low', title: 'Social sharing tags',
    description: 'Open Graph tags control the preview when your link is shared on Facebook, LinkedIn or text.',
    status: og ? 'pass' : 'warn',
    detail: og ? 'og:title and og:image are set.' : 'Add og:title, og:description and og:image.',
  });

  /* ---- Technical ---- */
  const https = u.protocol === 'https:';
  add({
    id: 'https', category: 'technical', priority: 'critical', title: 'Secure connection (HTTPS)',
    description: 'Browsers flag non-HTTPS sites as "Not secure" and Google favors HTTPS.',
    status: https ? 'pass' : 'fail',
    detail: https ? 'The page loads over HTTPS.' : 'The page loads over plain HTTP. Install an SSL certificate.',
  });
  if (https) {
    add({
      id: 'http_redirect', category: 'technical', priority: 'medium', title: 'HTTP redirects to HTTPS',
      description: 'Visitors who type the http:// address should land on the secure version.',
      status: httpRedirectsToHttps === true ? 'pass' : httpRedirectsToHttps === false ? 'warn' : 'pass',
      detail: httpRedirectsToHttps === false ? 'http:// does not redirect to https://.' : 'http:// redirects to https://.',
    });
  }

  const noindex = /noindex/i.test(metaContent(head, 'name', 'robots') || '');
  add({
    id: 'indexable', category: 'technical', priority: 'critical', title: 'Allowed in Google',
    description: 'A noindex tag removes the page from search results entirely.',
    status: noindex ? 'fail' : 'pass',
    detail: noindex ? 'This page has a noindex tag. Google will not show it.' : 'No noindex tag found.',
  });

  const canonical = (head.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || head.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i) || [])[1];
  add({
    id: 'canonical', category: 'technical', priority: 'medium', title: 'Canonical tag',
    description: 'Tells Google which version of a page is the main one and prevents duplicates.',
    status: canonical ? 'pass' : 'warn',
    detail: canonical ? `Points to ${canonical}` : 'No canonical tag found.',
  });

  add({
    id: 'robots_txt', category: 'technical', priority: 'medium', title: 'robots.txt file',
    description: 'Guides search engine crawlers around your site.',
    status: robots.ok ? 'pass' : 'warn',
    detail: robots.ok ? 'robots.txt found.' : 'No robots.txt found at the site root.',
  });

  add({
    id: 'sitemap', category: 'technical', priority: 'medium', title: 'XML sitemap',
    description: 'A sitemap helps Google find every page. Submit it in Search Console.',
    status: sitemapOk ? 'pass' : 'warn',
    detail: sitemapOk ? 'Sitemap found.' : 'No sitemap found at /sitemap.xml or in robots.txt.',
  });

  const lang = /<html[^>]*\blang=["'][a-z]/i.test(html);
  add({
    id: 'lang', category: 'technical', priority: 'low', title: 'Language declared',
    description: 'The lang attribute helps search engines and screen readers.',
    status: lang ? 'pass' : 'warn',
    detail: lang ? 'The page declares its language.' : 'Add lang="en" to the <html> tag.',
  });

  /* ---- Local ---- */
  const telLinks = (html.match(/href=["']tel:/gi) || []).length;
  const phoneText = /\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/.test(text + ' ' + html.slice(-20000));
  add({
    id: 'click_to_call', category: 'local', priority: 'high', title: 'Click-to-call phone number',
    description: 'Most local customers are on a phone. One tap to call should be easy.',
    status: telLinks ? 'pass' : phoneText ? 'warn' : 'fail',
    detail: telLinks ? 'Tappable phone link found.' : phoneText ? 'A phone number is shown but is not a tappable tel: link.' : 'No phone number found on the page.',
  });

  const localSchema = LOCAL_TYPES.test(jsonLd);
  add({
    id: 'local_schema', category: 'local', priority: 'high', title: 'Local business schema',
    description: 'LocalBusiness structured data tells Google your name, address, phone, hours and service area.',
    status: localSchema ? 'pass' : 'fail',
    detail: localSchema ? 'LocalBusiness-type schema found.' : 'No LocalBusiness (or similar) schema found.',
  });

  const address = /"streetAddress"|"addressLocality"/i.test(jsonLd) ||
    /\b\d{2,6}\s+[A-Za-z0-9.' ]{2,40}\s(St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Ct|Court|Pkwy|Parkway|Hwy|Highway)\b/.test(text) ||
    /\b[A-Z][a-zA-Z .]+,\s*[A-Z]{2}\s*\d{5}\b/.test(text);
  add({
    id: 'nap', category: 'local', priority: 'medium', title: 'Address or service area',
    description: 'Showing your city or address matches your Google Business Profile and builds local trust.',
    status: address ? 'pass' : 'warn',
    detail: address ? 'Address or city/state details found.' : 'No street address or "City, ST ZIP" found on the page.',
  });

  const maps = /google\.com\/maps|maps\.google\.|goo\.gl\/maps|maps\.app\.goo\.gl|g\.page\//i.test(html);
  add({
    id: 'maps_link', category: 'local', priority: 'low', title: 'Google Maps or Business Profile link',
    description: 'Linking to your map listing makes directions and reviews one tap away.',
    status: maps ? 'pass' : 'warn',
    detail: maps ? 'Map or Business Profile link found.' : 'No Google Maps embed or Business Profile link found.',
  });

  const hasForm = /<form\b/i.test(html);
  const ctaWords = /(get (a )?(free )?(quote|estimate)|book (now|online|a)|schedule|call (now|today)|contact us|request (a )?(quote|service))/i.test(text);
  add({
    id: 'lead_capture', category: 'local', priority: 'medium', title: 'Clear call to action',
    description: 'Visitors should see an obvious next step: call, book or request a quote.',
    status: hasForm || ctaWords ? 'pass' : 'warn',
    detail: hasForm ? 'A form is on the page.' : ctaWords ? 'Call-to-action wording found, but no form on this page.' : 'No form or clear call-to-action wording found.',
  });

  /* ---- AI search readiness ---- */
  const blocked = robots.ok ? AI_BOTS.filter((b) => robotsBlocks(robots.body, b)) : [];
  add({
    id: 'ai_crawlers', category: 'ai_search', priority: 'high', title: 'AI assistants can read your site',
    description: 'ChatGPT, Perplexity, Claude and Google AI need crawler access to recommend you.',
    status: blocked.length === 0 ? 'pass' : blocked.length >= 3 ? 'fail' : 'warn',
    detail: blocked.length ? `robots.txt blocks: ${blocked.join(', ')}.` : 'No major AI crawlers are blocked.',
  });

  const anySchema = jsonLd.trim().length > 0;
  add({
    id: 'structured_data', category: 'ai_search', priority: 'medium', title: 'Structured data',
    description: 'Schema markup gives search engines and AI tools facts they can quote with confidence.',
    status: anySchema ? 'pass' : 'fail',
    detail: anySchema ? 'JSON-LD structured data found.' : 'No JSON-LD structured data found.',
  });

  const faqSchema = /"FAQPage"/i.test(jsonLd);
  const questionHeads = [...html.matchAll(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/gi)].filter((m) => /\?\s*$/.test(strip(m[1]))).length;
  add({
    id: 'faq', category: 'ai_search', priority: 'medium', title: 'Answers real questions',
    description: 'AI answers pull from pages that ask and answer customer questions directly.',
    status: faqSchema || questionHeads >= 2 ? 'pass' : questionHeads === 1 ? 'warn' : 'fail',
    detail: faqSchema ? 'FAQ schema found.' : `${questionHeads} question-style heading${questionHeads === 1 ? '' : 's'} found.`,
  });

  add({
    id: 'llms_txt', category: 'ai_search', priority: 'low', title: 'llms.txt file',
    description: 'An emerging file that gives AI tools a plain summary of your business and key pages.',
    status: llmsOk ? 'pass' : 'warn',
    detail: llmsOk ? 'llms.txt found.' : 'No /llms.txt found. Optional, but an easy win.',
  });

  /* ---- Speed & mobile ---- */
  const viewport = /<meta[^>]+name=["']viewport["']/i.test(head);
  add({
    id: 'viewport', category: 'speed', priority: 'critical', title: 'Mobile friendly setup',
    description: 'Without a viewport tag, phones show a tiny desktop page.',
    status: viewport ? 'pass' : 'fail',
    detail: viewport ? 'Viewport meta tag found.' : 'No viewport meta tag found.',
  });

  add({
    id: 'response_time', category: 'speed', priority: 'high', title: 'Server response time',
    description: 'How long the server took to send the page. Under 0.8s is good.',
    status: responseMs <= 800 ? 'pass' : responseMs <= 1800 ? 'warn' : 'fail',
    detail: `${(responseMs / 1000).toFixed(2)} seconds.`,
  });

  const kb = Math.round(Buffer.byteLength(html, 'utf8') / 1024);
  add({
    id: 'html_size', category: 'speed', priority: 'medium', title: 'Page weight (HTML)',
    description: 'Heavy HTML slows the first paint, especially on mobile data.',
    status: kb <= 150 ? 'pass' : kb <= 400 ? 'warn' : 'fail',
    detail: `${kb} KB of HTML.`,
  });

  const blocking = [...head.matchAll(/<script\b[^>]*\bsrc=[^>]*>/gi)].filter((m) => !/\b(async|defer)\b|type=["']module["']/i.test(m[0])).length;
  add({
    id: 'render_blocking', category: 'speed', priority: 'medium', title: 'Render-blocking scripts',
    description: 'Scripts in the head without async or defer make visitors wait before anything shows.',
    status: blocking === 0 ? 'pass' : blocking <= 2 ? 'warn' : 'fail',
    detail: `${blocking} blocking script${blocking === 1 ? '' : 's'} in the <head>.`,
  });

  const lazy = imgs.filter((t) => /loading=["']lazy["']/i.test(t)).length;
  const modern = imgs.filter((t) => /\.(webp|avif)\b/i.test(t)).length + (html.match(/<source[^>]+type=["']image\/(webp|avif)/gi) || []).length;
  add({
    id: 'images', category: 'speed', priority: 'low', title: 'Image optimization',
    description: 'Lazy loading and WebP or AVIF images cut load time on image-heavy pages.',
    status: imgs.length <= 3 || lazy > 0 || modern > 0 ? 'pass' : 'warn',
    detail: !imgs.length ? 'No images on the page.' : `${lazy} of ${imgs.length} images lazy-load; ${modern} use WebP or AVIF.`,
  });

  /* ---- Scores ---- */
  const categories = {
    on_page: scoreCategory(checks, 'on_page'),
    technical: scoreCategory(checks, 'technical'),
    local: scoreCategory(checks, 'local'),
    ai_search: scoreCategory(checks, 'ai_search'),
    speed: scoreCategory(checks, 'speed'),
  };
  const overall_score = Math.round(
    categories.on_page * 0.25 + categories.technical * 0.25 + categories.local * 0.2 +
    categories.ai_search * 0.15 + categories.speed * 0.15
  );
  return {
    url: finalUrl,
    domain: u.hostname.replace(/^www\./, ''),
    overall_score,
    response_time_ms: responseMs,
    categories,
    checks,
    summary: {
      passed: checks.filter((c) => c.status === 'pass').length,
      warnings: checks.filter((c) => c.status === 'warn').length,
      failed: checks.filter((c) => c.status === 'fail').length,
      critical_issues: checks.filter((c) => c.status === 'fail' && c.priority === 'critical').map((c) => c.title),
    },
    audited_at: new Date().toISOString(),
  };
}

async function runAudit(rawUrl) {
  const start = normalizeUrl(rawUrl);
  if (!start || start.length > 2048) throw userError('Please enter a valid website address.', 400);

  const t0 = Date.now();
  let page;
  try {
    page = await fetchSafe(start);
  } catch (e) {
    if (e.userFacing) throw e;
    // https failed: try http before giving up
    if (start.startsWith('https://')) {
      try { page = await fetchSafe(start.replace(/^https:/, 'http:')); } catch (e2) { if (e2.userFacing) throw e2; }
    }
    if (!page) {
      throw userError(e.name === 'AbortError' ? 'The website took too long to respond. Please try again.' : 'We could not reach that website. Check the address and try again.');
    }
  }
  const responseMs = Date.now() - t0;
  const { res, body: html, finalUrl } = page;
  if (res.status >= 400) throw userError(`The website returned an error (HTTP ${res.status}).`);
  if (!/html/i.test(res.headers.get('content-type') || '')) throw userError('That address does not return a web page.');

  const origin = new URL(finalUrl).origin;
  const httpUrl = finalUrl.startsWith('https://') ? finalUrl.replace(/^https:/, 'http:') : null;
  const [robots, sitemapDirect, llms, httpCheck] = await Promise.all([
    fetchText(origin + '/robots.txt'),
    fetchText(origin + '/sitemap.xml'),
    fetchText(origin + '/llms.txt'),
    httpUrl ? fetchSafe(httpUrl, { timeout: 5000, maxBytes: 1024 }).catch(() => null) : Promise.resolve(null),
  ]);
  robots.ok = robots.ok && /text\/plain/i.test(robots.type) && !/<html/i.test(robots.body);
  const sitemapInRobots = robots.ok && /^\s*sitemap:/im.test(robots.body);
  const sitemapOk = sitemapInRobots || (sitemapDirect.ok && /<(urlset|sitemapindex)/i.test(sitemapDirect.body));
  const llmsOk = llms.ok && !/<html/i.test(llms.body) && llms.body.trim().length > 20;
  const httpRedirectsToHttps = httpCheck ? httpCheck.finalUrl.startsWith('https://') : null;

  return buildAudit({ html, finalUrl, responseMs, httpRedirectsToHttps, robots, sitemapOk, llmsOk });
}

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (list.length >= RATE_LIMIT) { hits.set(ip, list); return true; }
  list.push(now);
  hits.set(ip, list);
  return false;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ error: 'You have run several audits in the last hour. Please try again a little later.' });
  }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  try {
    const data = await runAudit(body && body.url);
    return res.status(200).json({ data });
  } catch (e) {
    if (e.userFacing) return res.status(e.status || 422).json({ error: e.message });
    console.error('seo-audit error:', e);
    return res.status(500).json({ error: 'Something went wrong running the audit. Please try again.' });
  }
};

module.exports.runAudit = runAudit;
module.exports.buildAudit = buildAudit;
module.exports.robotsBlocks = robotsBlocks;
