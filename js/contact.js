/* ============================================
   INSIDE LEADS — contact.js
   Contact form -> /api/contact (Vercel function, emails the lead via Resend)
   + URL param pre-fill (?service=, ?url=, ?intent=audit)
   + redirect to /thank-you on success
   ============================================ */

(function () {

  const CONTACT_FN_URL = '/api/contact';

  /* ---- Pre-fill from URL params (?url=...&service=seo) ---- */
  const params = new URLSearchParams(window.location.search);
  const preService = params.get('service');
  const preUrl     = params.get('url');

  if (preService) {
    const serviceEl = document.getElementById('service');
    if (serviceEl) {
      const map = {
        seo:    'SEO',
        ppc:    'PPC',
        web:    'Web Development',
        social: 'Social Media',
        local:  'Local SEO',
        ai:     'AI Consulting',
        analytics: 'Google Analytics',
        ga4:    'Google Analytics',
        multiple: 'Multiple',
      };
      const val = map[preService.toLowerCase()] || preService;
      for (let i = 0; i < serviceEl.options.length; i++) {
        if (serviceEl.options[i].value === val) {
          serviceEl.selectedIndex = i;
          break;
        }
      }
    }
  }

  /* ---- Free SEO Audit intent (?intent=audit) ---- */
  if ((params.get('intent') || '').toLowerCase() === 'audit') {
    const title = document.getElementById('contact-title');
    const sub = document.getElementById('contact-sub');
    if (title) title.innerHTML = 'GET YOUR FREE<br><em>SEO AUDIT</em>';
    if (sub) sub.textContent = 'Tell us about your business and your website. John will review your site and walk you through what is holding it back in search, on a free consult call.';
    document.title = 'Free SEO Audit | Inside Leads';
  }

  if (preUrl) {
    const websiteEl = document.getElementById('website');
    if (websiteEl) websiteEl.value = decodeURIComponent(preUrl);
  }

  /* ---- Form submit ---- */
  const form = document.getElementById('contact-form');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const btn = form.querySelector('[type="submit"]');
    const msg = form.querySelector('.form-message');

    const originalHtml = btn.innerHTML;
    btn.innerHTML = 'Sending… <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
    btn.disabled = true;
    if (msg) msg.className = 'form-message';

    const payload = {
      service:     (document.getElementById('service')?.value     || '').trim(),
      budget:      (document.getElementById('budget')?.value      || '').trim(),
      name:        (document.getElementById('name')?.value        || '').trim(),
      company:     (document.getElementById('company')?.value     || '').trim(),
      email:       (document.getElementById('email')?.value       || '').trim(),
      phone:       (document.getElementById('phone')?.value       || '').trim(),
      website:     (document.getElementById('website')?.value     || '').trim(),
      description: (document.getElementById('description')?.value || '').trim(),
      notes:       (document.getElementById('notes')?.value       || '').trim(),
      source:      (params.get('intent') || '').toLowerCase() === 'audit' ? 'free_seo_audit' : 'contact_page',
      type:        'lead',
      company_site: (form.querySelector('[name="company_site"]')?.value || ''),
    };

    try {
      const res = await fetch(CONTACT_FN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();

      if (!res.ok || json.error) {
        throw new Error(json.error || 'Submission failed');
      }

      // Hand off to the thank-you page, which records the lead in GA4.
      // Only non-personal fields are stored, and only for this browser tab.
      try {
        sessionStorage.setItem('il_lead', JSON.stringify({
          service: payload.service || '(not set)',
          budget: payload.budget || '(not set)',
          has_website: !!payload.website,
          source: payload.source,
        }));
      } catch (e) {}
      window.location.href = '/thank-you';
      return;

    } catch (err) {
      console.error('Contact form error:', err);
      if (window.ilTrackLead) window.ilTrackLead(false);
      if (msg) {
        msg.className = 'form-message error';
        msg.textContent = 'Sorry, something went wrong. Please try again or email us at john@getinsideleads.com.';
      }
    } finally {
      btn.innerHTML = originalHtml;
      btn.disabled = false;
    }
  });

})();
