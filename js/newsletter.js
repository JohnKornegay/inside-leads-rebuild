/* ============================================
   INSIDE LEADS: newsletter.js
   Blog email signup (form.newsletter-form)

   INTERIM: signups are saved through the existing contact-submission
   edge function (contact_submissions table, source = 'blog_newsletter')
   until a newsletter platform is chosen. To switch platforms later,
   change only the subscribe() function below.
   ============================================ */

(function () {
  var SUPABASE_URL = 'https://bptitvefvfdgnpwgrymb.supabase.co';
  var SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJwdGl0dmVmdmZkZ25wd2dyeW1iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA2MTUwOTgsImV4cCI6MjA5NjE5MTA5OH0.aEw9K9zTIqlVqvGyvJAWfnzsUFdk2uUb1mKgOBftKis';
  var FN_URL = SUPABASE_URL + '/functions/v1/contact-submission';
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function subscribe(email) {
    return fetch(FN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
        'Apikey': SUPABASE_ANON_KEY
      },
      body: JSON.stringify({
        service: 'Newsletter',
        name: 'Newsletter subscriber',
        email: email,
        description: 'Blog newsletter signup',
        notes: 'Signed up on ' + location.pathname,
        source: 'blog_newsletter'
      })
    }).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok || json.error) throw new Error(json.error || 'Signup failed');
      });
    });
  }

  function track(name, params) {
    if (typeof window.gtag === 'function') window.gtag('event', name, params);
  }

  document.querySelectorAll('form.newsletter-form').forEach(function (form) {
    var input = form.querySelector('input[type="email"]');
    var trap = form.querySelector('input[name="company_site"]'); // honeypot, hidden from people
    var btn = form.querySelector('button[type="submit"]');
    var msg = form.parentElement.querySelector('.newsletter-message');

    function show(kind, text) {
      if (!msg) return;
      msg.className = 'form-message newsletter-message ' + kind;
      msg.textContent = text;
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (trap && trap.value) return; // bot
      var email = (input.value || '').trim();
      if (!EMAIL_RE.test(email)) {
        show('error', 'Please enter a valid email address.');
        track('form_error', { form_id: 'newsletter', error_type: 'invalid_email' });
        return;
      }
      btn.disabled = true;
      var label = btn.textContent;
      btn.textContent = 'Subscribing...';
      subscribe(email).then(function () {
        form.reset();
        show('success', "You're in. Fresh insights are headed your way.");
        track('sign_up', { method: 'newsletter', form_location: form.getAttribute('data-location') || 'blog' });
      }).catch(function () {
        show('error', 'Something went wrong. Please try again in a moment.');
        track('form_error', { form_id: 'newsletter', error_type: 'submit_failed' });
      }).then(function () {
        btn.disabled = false;
        btn.textContent = label;
      });
    });
  });
})();
