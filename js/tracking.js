/*
 * Inside Leads: GA4 event tracking
 * Load on every page AFTER the gtag snippet and main.js:
 *   <script src="/js/tracking.js" defer></script>
 * Event names and parameters match the "Inside Leads GA4 Tracking Plan" sheet.
 * Leads are recorded on /thank-you from data contact.js leaves in sessionStorage.
 */
(function () {
  'use strict';
  if (typeof window.gtag !== 'function') return;

  var path = location.pathname.replace(/\/+$/, '') || '/';

  // ---------- page_type ----------
  function getPageType(p) {
    if (p === '/') return 'home';
    if (p === '/services') return 'service';
    if (p.indexOf('/services/') === 0) return 'service_detail';
    if (p === '/case-studies') return 'case_study_index';
    if (p.indexOf('/case-studies/') === 0) return 'case_study';
    if (p === '/blog') return 'blog_index';
    if (p.indexOf('/blog/') === 0) return 'blog_post';
    if (p === '/tools') return 'tools';
    if (p === '/free-seo-audit') return 'seo_audit';
    if (p.indexOf('/locations/') === 0) return 'location';
    if (p === '/team') return 'team';
    if (p === '/contact') return 'contact';
    if (p === '/thank-you') return 'thank_you';
    if (p === '/privacy' || p === '/terms') return 'legal';
    return 'other';
  }
  var PAGE_TYPE = getPageType(path);
  var CONTENT_TYPE = { blog_post: 'blog_post', case_study: 'case_study', service_detail: 'service_detail', location: 'location' }[PAGE_TYPE];

  // Applies page_type to every event sent from this page.
  // Also add page_type to the gtag('config', ...) call in your template so page_view carries it.
  gtag('set', { page_type: PAGE_TYPE });

  function send(name, params) {
    gtag('event', name, params || {});
  }
  function clean(t) {
    return (t || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  }
  function slugFrom(href, prefix) {
    return href.split('#')[0].split('?')[0].replace(prefix, '').replace(/\/+$/, '') || 'index';
  }
  function zone(el) {
    if (el.closest('header, nav')) return 'header';
    if (el.closest('footer')) return 'footer';
    if (el.closest('article, .post-content, .article-body')) return 'article_inline';
    var sec = el.closest('section');
    if (sec && sec === document.querySelector('main section, body > section')) return 'hero';
    if (sec) return sectionName(sec);
    return 'body';
  }

  // Sections on this site have no ids, so name them from their heading.
  function sectionName(sec) {
    if (sec.id) return sec.id;
    if (sec === document.querySelector('main section, body > section')) return 'hero';
    var h = sec.querySelector('h2, h1');
    return h ? clean(h.innerText).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) : 'section';
  }

  // Remember the page and CTA that sent someone to /contact.
  try {
    if (PAGE_TYPE !== 'contact' && PAGE_TYPE !== 'thank_you') sessionStorage.setItem('il_last_page', path);
  } catch (e) {}
  function ctaSource() {
    try { return sessionStorage.getItem('il_last_page') || '(direct)'; } catch (e) { return '(unknown)'; }
  }

  // ---------- 404 ----------
  if (/not found|404/i.test(document.title)) {
    send('page_not_found', { page_path: path, page_referrer: document.referrer || '(none)' });
  }

  // ---------- Click delegation ----------
  document.addEventListener('click', function (e) {
    var el = e.target.closest('a, button');
    if (!el) return;
    var href = el.getAttribute('href') || '';
    var text = clean(el.innerText || el.getAttribute('aria-label'));
    var where = zone(el);

    // Phone and email (key events)
    if (href.indexOf('tel:') === 0) return send('phone_click', { link_location: PAGE_TYPE === 'contact' && where !== 'footer' ? 'contact_page' : where });
    if (href.indexOf('mailto:') === 0) return send('email_click', { link_location: PAGE_TYPE === 'contact' && where !== 'footer' ? 'contact_page' : where });

    // Mobile menu
    if (el.tagName === 'BUTTON' && /toggle menu/i.test(el.getAttribute('aria-label') || text)) {
      return send('menu_toggle', { menu_state: el.getAttribute('aria-expanded') === 'true' ? 'close' : 'open' });
    }

    // Social
    if (/instagram\.com|linkedin\.com\/in\//.test(href)) {
      return send('social_click', { platform: /instagram/.test(href) ? 'instagram' : 'linkedin', link_location: where });
    }

    // LinkedIn share on posts
    if (/linkedin\.com\/sharing/.test(href)) {
      return send('share', { method: 'linkedin', content_type: CONTENT_TYPE || PAGE_TYPE, item_id: path });
    }

    // Primary CTAs to /contact
    if (/^\/contact(\?|#|$)/.test(href) && !/^contact$/i.test(text)) {
      send('cta_click', { cta_text: text, cta_location: where });
    }

    // Header navigation
    if (el.closest('header, nav') && href.charAt(0) === '/' && !/book/i.test(text)) {
      send('nav_click', { nav_item: text || href, nav_type: window.innerWidth < 900 ? 'mobile' : 'desktop' });
    }

    // Footer links
    if (el.closest('footer') && href && href !== '#') {
      send('footer_click', { link_text: text, link_url: href });
    }

    // Case studies, services, blog posts
    if (href.indexOf('/case-studies/') === 0) {
      send('case_study_click', { case_study_name: slugFrom(href, '/case-studies/'), click_location: where });
    } else if (href.indexOf('/services') === 0 && !el.closest('header, nav, footer')) {
      var svc = href.indexOf('#') > -1 ? href.split('#')[1] : (href === '/services' ? 'all_services' : slugFrom(href, '/services/'));
      send('service_click', { service_name: svc, click_location: where });
    } else if (href.indexOf('/blog/') === 0) {
      var cat = el.querySelector('[class*="cat"], [class*="tag"]');
      send('blog_post_click', { post_slug: slugFrom(href, '/blog/'), post_category: cat ? clean(cat.innerText) : '(not set)', click_location: where });
    }

    // Table of contents jumps
    if (href.charAt(0) === '#' && href.length > 1 && CONTENT_TYPE) {
      send('toc_click', { toc_item: href.slice(1), content_type: CONTENT_TYPE });
    }

    // In-body internal links on content pages
    if (CONTENT_TYPE && href.charAt(0) === '/' && el.closest('article, main p, main li') && !/^\/contact/.test(href)) {
      send('internal_link_click', { link_text: text, link_url: href, content_type: CONTENT_TYPE });
    }

    // Filter buttons
    if (el.tagName === 'BUTTON' && !el.closest('form, header, nav')) {
      if (PAGE_TYPE === 'service' && el.closest('[class*="filter"], [role="tablist"]') ) send('service_filter', { filter_name: text });
      if (PAGE_TYPE === 'blog_index' && el.closest('[class*="filter"], [class*="topic"], [role="tablist"]')) send('blog_filter', { filter_name: text });
      if (PAGE_TYPE === 'tools' && /\(\d+\)$/.test(text)) send('tool_filter', { filter_name: text.replace(/\s*\(\d+\)$/, '') });
    }
    if (PAGE_TYPE === 'blog_index' && /clear filters/i.test(text)) send('blog_filter', { filter_name: 'clear' });

    // Tools page: outbound tool links and Review Link Generator
    if (PAGE_TYPE === 'tools') {
      if (/^https?:\/\//.test(href) && el.closest('main')) {
        var card = el.closest('article, li, [class*="card"]');
        var nameEl = card && card.querySelector('h3, h4, strong');
        var group = el.closest('section');
        var groupTitle = group && group.querySelector('h2');
        send('tool_outbound_click', {
          tool_name: nameEl ? clean(nameEl.innerText) : new URL(href).hostname,
          tool_category: groupTitle ? clean(groupTitle.innerText) : '(not set)',
          link_url: href
        });
      }
      if (el.closest('#review-link-generator')) {
        if (/generate/i.test(text)) send('tool_complete', { tool_name: 'review_link_generator', tool_action: 'generate' });
        if (el.id === 'copy-review-btn' || /^copy$/i.test(text)) send('tool_complete', { tool_name: 'review_link_generator', tool_action: 'copy' });
      }
    }

    // FAQ accordions
    if (el.closest('#faq, [class*="faq"]') && (el.tagName === 'BUTTON' || el.tagName === 'SUMMARY')) {
      send('faq_open', { faq_question: text });
    }
  }, true);

  // <details> based FAQs
  document.querySelectorAll('details').forEach(function (d) {
    d.addEventListener('toggle', function () {
      if (d.open) send('faq_open', { faq_question: clean((d.querySelector('summary') || d).innerText) });
    });
  });

  // ---------- Tools: first use ----------
  if (PAGE_TYPE === 'tools') {
    ['serp-simulator', 'word-counter', 'review-link-generator'].forEach(function (id) {
      var box = document.getElementById(id);
      if (!box) return;
      box.addEventListener('input', function once() {
        send('tool_use', { tool_name: id.replace(/-/g, '_') });
        box.removeEventListener('input', once);
      });
    });
  }

  // ---------- Contact form ----------
  var form = document.getElementById('contact-form');
  if (form) {
    var STEP_NAMES = ['service_budget', 'contact_info', 'project_details'];
    var started = false;
    function currentStep() {
      var panels = form.querySelectorAll('.form-panel');
      for (var i = 0; i < panels.length; i++) {
        if (panels[i].classList.contains('active')) return i + 1;
      }
      return 1;
    }
    function val(name) {
      var f = form.elements[name];
      return f && f.value ? f.value : '(not set)';
    }
    function startOnce() {
      if (started) return;
      started = true;
      send('form_start', { form_id: 'contact-form', cta_source: ctaSource() });
    }
    form.addEventListener('focusin', startOnce);
    form.addEventListener('change', startOnce);

    form.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      var label = clean(b.innerText);
      var before = currentStep();
      if (/^continue$/i.test(label)) {
        // Wait for contact.js to validate and switch panels
        setTimeout(function () {
          var after = currentStep();
          if (after > before) {
            send('form_step', { form_step_number: before, step_name: STEP_NAMES[before - 1], service: val('service'), budget: val('budget') });
          } else {
            send('form_error', { form_step_number: before, error_type: 'validation' });
          }
        }, 150);
      } else if (/^back$/i.test(label)) {
        send('form_step_back', { form_step_number: before });
      }
    }, true); // capture phase: read the step before main.js switches panels

    form.addEventListener('invalid', function (e) {
      send('form_error', { form_step_number: currentStep(), error_type: (e.target.type === 'email' ? 'invalid_email' : 'required_missing') + ':' + (e.target.name || '') });
    }, true);

    // Called from contact.js when the submit request fails.
    // Successful leads are recorded on /thank-you (see below).
    window.ilTrackLead = function (ok) {
      if (!ok) send('form_error', { form_step_number: currentStep(), error_type: 'submit_failed' });
    };
  }

  // ---------- Lead recorded on the thank-you page ----------
  // contact.js stores service/budget in sessionStorage, then redirects here.
  // Firing here (not before the redirect) means the lead is never lost,
  // and a direct visit to /thank-you records nothing.
  if (PAGE_TYPE === 'thank_you') {
    var lead = null;
    try {
      lead = JSON.parse(sessionStorage.getItem('il_lead') || 'null');
      sessionStorage.removeItem('il_lead');
    } catch (e) {}
    if (lead) {
      send('form_step', { form_step_number: 3, step_name: 'project_details', service: lead.service, budget: lead.budget });
      send('generate_lead', {
        form_id: 'contact-form',
        service: lead.service,
        budget: lead.budget,
        has_website: !!lead.has_website,
        lead_source: lead.source || 'contact_page',
        cta_source: ctaSource()
      });
      // Qualified lead: monthly budget of $3,000 or more
      if (/^(3k-7k|7k-plus)$/.test(lead.budget)) {
        send('high_value_lead', { service: lead.service, budget: lead.budget });
      }
    }
  }

  // ---------- Section views (homepage, services, locations) ----------
  if ('IntersectionObserver' in window && /^(home|service|location)$/.test(PAGE_TYPE)) {
    var sections = Array.prototype.slice.call(document.querySelectorAll('main section, body > section'));
    var timers = new WeakMap();
    var seen = new WeakSet();
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var s = en.target;
        if (seen.has(s)) return;
        if (en.isIntersecting) {
          timers.set(s, setTimeout(function () {
            seen.add(s);
            io.unobserve(s);
            send('section_view', {
              section_name: sectionName(s),
              section_index: sections.indexOf(s) + 1
            });
          }, 1000));
        } else {
          clearTimeout(timers.get(s));
        }
      });
    }, { threshold: 0.5 });
    sections.forEach(function (s) { io.observe(s); });
  }

  // ---------- Scroll depth and read complete (content pages) ----------
  if (CONTENT_TYPE) {
    var marks = [25, 50, 75, 90];
    var hit = {};
    var t0 = Date.now();
    var done = false;
    window.addEventListener('scroll', function () {
      var h = document.documentElement;
      var pct = ((h.scrollTop + window.innerHeight) / h.scrollHeight) * 100;
      marks.forEach(function (m) {
        if (pct >= m && !hit[m]) {
          hit[m] = true;
          send('scroll_depth', { percent_scrolled: m, content_type: CONTENT_TYPE });
        }
      });
      if (!done && (PAGE_TYPE === 'blog_post' || PAGE_TYPE === 'case_study')) {
        var end = document.querySelector('#conclusion, #fit, #insight');
        var secs = Math.round((Date.now() - t0) / 1000);
        if (end && end.getBoundingClientRect().top < window.innerHeight && secs >= 30) {
          done = true;
          var h1 = document.querySelector('h1');
          send('read_complete', { content_type: CONTENT_TYPE, content_title: h1 ? clean(h1.innerText) : document.title, engagement_seconds: secs });
        }
      }
    }, { passive: true });
  }
})();
