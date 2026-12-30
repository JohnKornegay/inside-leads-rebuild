#!/usr/bin/env node
/**
 * Builds Insights posts written in Sanity into static pages, at Vercel build time.
 *
 * - Reads PUBLISHED posts whose publish date has passed from the public Sanity
 *   dataset (no token needed; drafts are never readable here).
 * - Writes blog/<slug>/index.html in the same layout as the hand-built posts.
 *   A hand-built post folder always wins: a page is only written or overwritten
 *   if it does not exist yet or carries the GENERATED marker below.
 * - Adds a card for each post to blog/index.html between the sanity-posts markers.
 * - Adds each post to sitemap.xml (lastmod = the post's last update in Sanity).
 *
 * Usage:
 *   node scripts/build-sanity-posts.mjs                  (fetch from Sanity)
 *   node scripts/build-sanity-posts.mjs --fixture f.json (local test with raw documents)
 * Fails (exit 1) if Sanity can't be reached, so Vercel keeps the last good deploy.
 * Generated pages are build output: don't commit them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE = 'https://www.getinsideleads.com';
const PROJECT_ID = 'sl6ajbk0'; // public identifier, not a secret
const DATASET = 'production';
const API_VERSION = '2025-01-01';
const GENERATED = '<!-- generated from Sanity by scripts/build-sanity-posts.mjs: edit the post in Sanity, not here -->';
const CARDS_START = '<!-- sanity-posts:start -->';
const CARDS_END = '<!-- sanity-posts:end -->';

const CATEGORIES = {
  seo: 'SEO',
  ppc: 'PPC',
  social: 'Social Media',
  branding: 'Brand Strategy',
  local: 'Local Marketing',
  ai: 'AI Consulting',
};

// ---------- helpers ----------

const esc = (s = '') =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const jsonLd = (obj) => JSON.stringify(obj, null, 2).replace(/</g, '\\u003c');

/** image-<id>-<w>x<h>-<ext> -> { url, width, height } on Sanity's CDN */
function imageInfo(image) {
  const ref = image?.asset?._ref;
  const m = /^image-([a-f0-9]+)-(\d+)x(\d+)-(\w+)$/.exec(ref || '');
  if (!m) return null;
  const [, id, w, h, ext] = m;
  return {
    url: `https://cdn.sanity.io/images/${PROJECT_ID}/${DATASET}/${id}-${w}x${h}.${ext}`,
    width: Number(w),
    height: Number(h),
  };
}
const sized = (url, w) => `${url}?auto=format&fit=max&w=${w}`;

const slugify = (s) =>
  s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

function formatDate(iso) {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/New_York',
  });
}
const isoDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

const plainText = (block) => (block.children || []).map((c) => c.text || '').join('');

// ---------- Portable Text -> HTML ----------

function spans(block) {
  const defs = Object.fromEntries((block.markDefs || []).map((d) => [d._key, d]));
  return (block.children || [])
    .map((span) => {
      let html = esc(span.text || '').replace(/\n/g, '<br>');
      for (const mark of span.marks || []) {
        if (mark === 'strong') html = `<strong>${html}</strong>`;
        else if (mark === 'em') html = `<em>${html}</em>`;
        else if (defs[mark]?._type === 'link') {
          const href = defs[mark].href || '#';
          const external = /^https?:\/\//.test(href) && !href.startsWith(SITE);
          html = `<a href="${esc(href)}"${external ? ' target="_blank" rel="noopener"' : ''}>${html}</a>`;
        }
      }
      return html;
    })
    .join('');
}

function renderBody(body = []) {
  const out = [];
  const toc = [];
  const usedIds = new Set();
  let firstParagraph = true;
  let i = 0;
  while (i < body.length) {
    const b = body[i];
    if (b._type === 'block' && b.listItem) {
      const tag = b.listItem === 'number' ? 'ol' : 'ul';
      const items = [];
      while (i < body.length && body[i]._type === 'block' && body[i].listItem === b.listItem) {
        items.push(`          <li>${spans(body[i])}</li>`);
        i++;
      }
      out.push(`        <${tag}>\n${items.join('\n')}\n        </${tag}>`);
      continue;
    }
    if (b._type === 'block') {
      const style = b.style || 'normal';
      const inner = spans(b);
      if (/^h[2-4]$/.test(style)) {
        let id = slugify(plainText(b)) || `section-${i}`;
        while (usedIds.has(id)) id += '-2';
        usedIds.add(id);
        if (style === 'h2') toc.push({ id, text: plainText(b) });
        out.push(`        <${style} id="${id}">${inner}</${style}>`);
      } else if (style === 'blockquote') {
        out.push(`        <blockquote>\n          <p>${inner}</p>\n        </blockquote>`);
      } else if (inner.trim()) {
        out.push(firstParagraph ? `        <p class="article-intro">${inner}</p>` : `        <p>${inner}</p>`);
        firstParagraph = false;
      }
    } else if (b._type === 'image') {
      const img = imageInfo(b);
      if (img) {
        const w = Math.min(1200, img.width);
        const h = Math.round((img.height * w) / img.width);
        const tag = `<img src="${esc(sized(img.url, 1200))}" alt="${esc(b.alt || '')}" loading="lazy" style="width:100%;height:auto;border-radius:var(--radius);margin:1.5rem 0;" width="${w}" height="${h}" />`;
        out.push(b.caption
          ? `        <figure style="margin:1.5rem 0;">\n          ${tag}\n          <figcaption style="font-size:.8rem;color:var(--muted);">${esc(b.caption)}</figcaption>\n        </figure>`
          : `        ${tag}`);
      }
    } else if (b._type === 'table') {
      const [head, ...rows] = (b.rows || []).map((r) => r.cells || []);
      if (head) {
        out.push([
          '        <div class="cs-table-wrap">',
          '          <table>',
          b.caption ? `            <caption>${esc(b.caption)}</caption>` : null,
          `            <thead><tr>${head.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>`,
          '            <tbody>',
          ...rows.map((r) => `              <tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`),
          '            </tbody>',
          '          </table>',
          '        </div>',
        ].filter(Boolean).join('\n'));
      }
    }
    i++;
  }
  return { html: out.join('\n\n'), toc };
}

function readMinutes(body = []) {
  const words = body
    .flatMap((b) => (b._type === 'block' ? [plainText(b)] : b._type === 'table' ? (b.rows || []).flatMap((r) => r.cells || []) : []))
    .join(' ')
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}

// ---------- page template (mirrors blog/local-seo-raleigh/index.html) ----------

const GTAG = `  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-BJC4NNX5FJ');
    (function () {
      var loaded = false;
      function loadGtag() {
        if (loaded) return;
        loaded = true;
        var s = document.createElement('script');
        s.async = true;
        s.src = 'https://www.googletagmanager.com/gtag/js?id=G-BJC4NNX5FJ';
        document.head.appendChild(s);
      }
      ['scroll', 'pointerdown', 'keydown', 'touchstart'].forEach(function (e) {
        window.addEventListener(e, loadGtag, { once: true, passive: true });
      });
      window.addEventListener('load', function () { setTimeout(loadGtag, 2500); });
    })();
  </script>`;

const ARROW = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';

function renderPage(post) {
  const url = `${SITE}/blog/${post.slug.current}`;
  const title = post.title;
  const seoTitle = post.seoTitle || `${title} | Inside Leads`;
  const description = post.metaDescription || post.excerpt || '';
  const cat = CATEGORIES[post.category] || 'Insights';
  const cover = imageInfo(post.mainImage);
  const coverUrl = cover ? sized(cover.url, 1400) : `${SITE}/images/logo.png`;
  const { html, toc } = renderBody(post.body);
  const minutes = readMinutes(post.body);
  const published = isoDay(post.publishedAt);
  const modified = isoDay(post._updatedAt || post.publishedAt);
  const enc = encodeURIComponent;

  const article = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: title,
    description,
    author: {
      '@type': 'Person',
      '@id': `${SITE}/team#john-kornegay`,
      name: 'John Kornegay',
      url: `${SITE}/team`,
      jobTitle: 'Founder & Digital Marketing Director',
    },
    publisher: {
      '@type': 'ProfessionalService',
      '@id': `${SITE}/#organization`,
      name: 'Inside Leads',
      url: `${SITE}/`,
      logo: { '@type': 'ImageObject', url: `${SITE}/images/logo.png`, width: 512, height: 512 },
    },
    datePublished: published,
    dateModified: modified,
    image: coverUrl,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
  };
  const breadcrumbs = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
      { '@type': 'ListItem', position: 2, name: 'Insights', item: `${SITE}/blog` },
      { '@type': 'ListItem', position: 3, name: title, item: url },
    ],
  };

  const coverHtml = cover
    ? `<div class="article-cover">
  <img src="${esc(sized(cover.url, 1400))}"
    srcset="${esc(sized(cover.url, 800))} 800w, ${esc(sized(cover.url, 1400))} 1400w"
    sizes="(max-width: 900px) 100vw, 1200px"
    alt="${esc(post.mainImage.alt || '')}"
    width="1400" height="${Math.round((cover.height * 1400) / cover.width)}" fetchpriority="high" decoding="async" />
</div>${post.mainImage.caption ? `\n<p class="container" style="font-size:.75rem;color:var(--muted);margin-top:.5rem;">${esc(post.mainImage.caption)}</p>` : ''}
`
    : '';

  const tocHtml = toc.length
    ? `        <div class="toc">
          <h4 class="toc-title">In This Article</h4>
          <ul class="toc-list">
${toc.map((t) => `            <li><a href="#${t.id}" class="toc-link">${esc(t.text)}</a></li>`).join('\n')}
          </ul>
        </div>
`
    : '';

  return `<!DOCTYPE html>
${GENERATED}
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(seoTitle)}</title>
  <meta name="description" content="${esc(description)}" />
  <link rel="canonical" href="${url}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${url}" />
  <meta property="og:site_name" content="Inside Leads" />
  <meta property="og:image" content="${esc(coverUrl)}" />
  <meta property="article:published_time" content="${published}" />
  <meta property="article:modified_time" content="${modified}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:image" content="${esc(coverUrl)}" />
  <meta name="twitter:title" content="${esc(seoTitle)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <script type="application/ld+json">
${jsonLd(article)}
  </script>
  <script type="application/ld+json">
${jsonLd(breadcrumbs)}
  </script>
  <link rel="preload" href="/fonts/space-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin />
  <link rel="stylesheet" href="/css/style.css" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="icon" type="image/x-icon" href="/favicon.ico" />

  <!-- Google tag (gtag.js), loaded after first interaction or shortly after page load -->
${GTAG}
</head>
<body>

<div class="reading-progress" id="reading-progress"></div>

<!-- NAV -->
<nav class="nav">
  <div class="nav-inner">
    <a href="/" class="nav-logo"><span>INSIDE</span><span class="thin">&nbsp;LEADS</span></a>
    <ul class="nav-links">
      <li><a href="/services">Services</a></li>
      <li><a href="/tools">Free Tools</a></li>
      <li><a href="/blog" class="active">Insights</a></li>
      <li><a href="/team">Team</a></li>
      <li><a href="/contact">Contact</a></li>
    </ul>
    <a href="/contact" class="nav-cta">Book a Consult</a>
    <button class="nav-toggle" aria-label="Toggle menu" aria-controls="mobile-nav" aria-expanded="false"><span></span><span></span><span></span></button>
  </div>
</nav>
<div class="nav-mobile" id="mobile-nav">
  <a href="/services">Services</a>
  <a href="/blog">Insights</a>
  <a href="/team">Team</a>
  <a href="/contact">Contact</a>
  <a href="/contact" class="btn btn-primary">Book a Consult</a>
</div>

<!-- ARTICLE HERO -->
<header class="article-hero">
  <div class="container">
    <nav class="article-breadcrumb" aria-label="Breadcrumb">
      <a href="/">Home</a>
      <span>›</span>
      <a href="/blog">Insights</a>
      <span>›</span>
      <span>${esc(cat)}</span>
    </nav>
    <div class="article-eyebrow">
      <span class="article-cat">${esc(cat)}</span>
      <span class="article-read">• ${minutes} min read</span>
    </div>
    <h1 class="article-title">${esc(title)}</h1>
    <div class="article-meta-row">
      <div class="article-author-meta">
        <img class="article-avatar" src="/images/john-kornegay-160.webp" alt="John Kornegay" width="160" height="200" />
        <div>
          <span class="article-author-name">John Kornegay</span>
          <span class="article-date">${formatDate(post.publishedAt)}</span>
        </div>
      </div>
      <div class="article-share">
        <span class="article-share-label">Share</span>
        <a href="https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}" target="_blank" rel="noopener" aria-label="Share on LinkedIn" class="article-share-btn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z"/><rect x="2" y="9" width="4" height="12"/><circle cx="4" cy="4" r="2"/></svg>
        </a>
        <a href="https://twitter.com/intent/tweet?url=${enc(url)}&amp;text=${enc(title)}" target="_blank" rel="noopener" aria-label="Share on X/Twitter" class="article-share-btn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="4" y1="4" x2="20" y2="20"/><line x1="20" y1="4" x2="4" y2="20"/></svg>
        </a>
      </div>
    </div>
    <div class="article-hero-cta"><a href="/contact" class="btn btn-ghost">Book a Free Consult</a></div>
  </div>
</header>

${coverHtml}
<section class="article-section">
  <div class="container">
    <div class="article-layout">

      <article class="article-body" id="article-body">

${html}

      </article>

      <aside class="article-sidebar">

${tocHtml}
        <div class="sidebar-author">
          <img class="sidebar-author-img" src="/images/john-kornegay-160.webp" alt="John Kornegay" width="160" height="200" />
          <div>
            <span class="sidebar-author-label">Written by</span>
            <span class="sidebar-author-name">John Kornegay</span>
            <p class="sidebar-author-bio">Founder of Inside Leads. 20+ years in digital marketing specializing in local SEO, PPC, and AI strategy for Raleigh, NC and Detroit, MI businesses.</p>
          </div>
        </div>

        <div class="sidebar-newsletter">
          <span class="section-label" style="font-size:.58rem;">Stay Sharp</span>
          <h4>Get Insights Weekly</h4>
          <p>Digital marketing and AI strategy tips — straight to your inbox. No spam.</p>
          <form class="newsletter-form" data-location="blog_sidebar" novalidate style="position:relative;">
            <label for="newsletter-email" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);">Email address</label>
            <input id="newsletter-email" type="email" name="email" required autocomplete="email" placeholder="you@company.com" class="form-input" style="margin-bottom:.75rem;padding:.7rem 1rem;" />
            <input type="text" name="company_site" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;" />
            <button type="submit" class="btn btn-primary" style="width:100%;justify-content:center;font-size:.7rem;">Subscribe</button>
          </form>
          <div class="form-message newsletter-message" role="status"></div>
        </div>

      </aside>
    </div>
  </div>
</section>

<footer class="footer">
  <div class="container">
    <div class="footer-grid">
      <div>
        <div class="footer-brand-logo">INSIDE<span style="font-weight:300"> LEADS</span></div>
        <p class="footer-brand-desc">A full-service digital marketing &amp; AI consulting agency based in Raleigh, NC, dedicated to helping businesses grow and succeed online.</p>
      </div>
      <div class="footer-col">
        <h4>Services</h4>
        <ul>
          <li><a href="/services#seo">SEO Strategy</a></li><li><a href="/services/ai-search-optimization">AI Search Optimization</a></li>
          <li><a href="/services/google-ads-management">PPC Advertising</a></li>
          <li><a href="/services#social">Social Media</a></li>
          <li><a href="/services/local-seo">Local SEO</a></li>
          <li><a href="/services#web">Web Development</a></li>
          <li><a href="/services#ai-consulting">AI Consulting <span class="footer-new">NEW</span></a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h4>Locations</h4>
        <ul>
          <li><a href="/locations/raleigh">Digital Marketing Raleigh, NC</a></li>
          <li><a href="/locations/detroit">Digital Marketing Detroit, MI</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h4>Company</h4>
        <ul>
          <li><a href="/team">Meet the Founder</a></li>
          <li><a href="/case-studies">Example Engagements</a></li>
          <li><a href="/blog">Insights</a></li>
          <li><a href="/contact">Contact</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h4>Contact</h4>
        <ul>
          <li><a href="mailto:john@getinsideleads.com">john@getinsideleads.com</a></li>
          <li><a href="tel:+13137825835">(313) 782-5835</a></li>
          <li>Raleigh, NC</li>
          <li>Detroit, MI</li>
        </ul>
      </div>
    </div>
    <div class="footer-bottom">
      <span class="footer-copy">&copy; ${new Date().getFullYear()} Inside Leads. All rights reserved.</span>
      <nav class="footer-legal" aria-label="Legal"><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav>
      <div class="footer-social">
        <a href="https://www.instagram.com/insideleads" aria-label="Instagram" target="_blank" rel="noopener"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/></svg></a>
      </div>
    </div>
  </div>
</footer>

<script src="/js/main.js" defer></script>
<script src="/js/tracking.js" defer></script>
<script src="/js/newsletter.js" defer></script>
</body>
</html>
`;
}

function renderCard(post) {
  const cat = CATEGORIES[post.category] || 'Insights';
  const excerpt = post.excerpt || post.metaDescription || '';
  const cover = imageInfo(post.mainImage);
  const img = cover
    ? `\n        <div class="blog-card-img">\n          <img src="${esc(sized(cover.url, 800))}" alt="${esc(post.mainImage.alt || '')}" loading="lazy" width="800" height="${Math.round((cover.height * 800) / cover.width)}" />\n        </div>`
    : '';
  return `
      <a href="/blog/${esc(post.slug.current)}"
         class="blog-card"
         data-category="${esc(post.category || '')}"
         data-title="${esc(post.title.toLowerCase())}"
         data-excerpt="${esc(excerpt.toLowerCase())}">${img}
        <div class="blog-card-body">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span class="blog-card-cat">${esc(cat)}</span>
            <span class="blog-card-read">${readMinutes(post.body)} min read</span>
          </div>
          <h3 class="blog-card-title">${esc(post.title)}</h3>
          <p class="blog-card-excerpt">${esc(excerpt)}</p>
          <span class="blog-card-link">Read Post ${ARROW}</span>
        </div>
      </a>`;
}

// ---------- main ----------

async function fetchPosts() {
  const query = '*[_type == "post" && defined(slug.current) && defined(publishedAt) && publishedAt <= now()] | order(publishedAt desc)';
  const url = `https://${PROJECT_ID}.apicdn.sanity.io/v${API_VERSION}/data/query/${DATASET}?perspective=published&query=${encodeURIComponent(query)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Sanity query failed: HTTP ${res.status}`);
  return (await res.json()).result || [];
}

async function main() {
  const fixtureIdx = process.argv.indexOf('--fixture');
  const posts = fixtureIdx > -1
    ? JSON.parse(readFileSync(process.argv[fixtureIdx + 1], 'utf8'))
    : await fetchPosts();

  const built = [];
  for (const post of posts) {
    const slug = post.slug?.current || '';
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
      console.warn(`skip "${post.title}": slug "${slug}" must be lowercase letters, numbers and hyphens`);
      continue;
    }
    const dir = join(ROOT, 'blog', slug);
    const file = join(dir, 'index.html');
    if (existsSync(file) && !readFileSync(file, 'utf8').includes(GENERATED)) {
      console.warn(`skip /blog/${slug}: a hand-built post already uses this address`);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, renderPage(post));
    built.push(post);
    console.log(`built /blog/${slug}`);
  }

  // Insights page cards
  const indexFile = join(ROOT, 'blog', 'index.html');
  const index = readFileSync(indexFile, 'utf8');
  const start = index.indexOf(CARDS_START);
  const end = index.indexOf(CARDS_END);
  if (start < 0 || end < start) throw new Error('blog/index.html is missing the sanity-posts markers');
  writeFileSync(indexFile, index.slice(0, start + CARDS_START.length) + built.map(renderCard).join('') + '\n      ' + index.slice(end));

  // Sitemap entries
  const sitemapFile = join(ROOT, 'sitemap.xml');
  let sitemap = readFileSync(sitemapFile, 'utf8');
  for (const post of built) {
    const loc = `${SITE}/blog/${post.slug.current}`;
    if (sitemap.includes(`<loc>${loc}</loc>`)) continue;
    const entry = `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${isoDay(post._updatedAt || post.publishedAt)}</lastmod>\n  </url>\n`;
    sitemap = sitemap.replace('</urlset>', `${entry}</urlset>`);
  }
  writeFileSync(sitemapFile, sitemap);

  console.log(`${built.length} Sanity post(s) built`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
