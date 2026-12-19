// Organizer dashboard: /admin
(function () {
  var TOKEN_STORAGE = 'readathon.idToken';
  var config = window.READATHON_CONFIG || {};
  var idToken = '';
  var data = null;

  function $(id) { return document.getElementById(id); }
  function getStored() { try { return sessionStorage.getItem(TOKEN_STORAGE) || ''; } catch (e) { return ''; } }
  function setStored(v) { try { v ? sessionStorage.setItem(TOKEN_STORAGE, v) : sessionStorage.removeItem(TOKEN_STORAGE); } catch (e) { /* ignore */ } }
  async function adminApi(action, params) {
    try {
      return await RA.api(action, Object.assign({ idToken: idToken }, params || {}));
    } catch (err) {
      // Google ID tokens last about an hour; ask the organizer to sign in again.
      if (err.status === 401) showLogin(err.message);
      throw err;
    }
  }
  function setStatus(el, text, ok) {
    el.textContent = text;
    el.className = 'status ' + (ok ? 'ok' : 'err');
  }
  function studentUrl(s) { return location.origin + '/s/' + s.token; }
  function donateUrl(s) { return location.origin + '/d/' + s.code; }

  // --- Sign in ------------------------------------------------------------
  // Organizers sign in with Google. The server checks Google's ID token and
  // that the account can edit the readathon data spreadsheet.

  function showLogin(message) {
    idToken = '';
    setStored('');
    $('login').hidden = false;
    $('dash').hidden = true;
    $('logout').hidden = true;
    $('who').textContent = 'Organizer';
    setStatus($('login-status'), message || '', false);
    setupSignInButton();
  }

  var buttonReady = false;
  function setupSignInButton() {
    if (buttonReady) return;
    buttonReady = true;
    if (config.devSignIn) {
      $('dev-signin').hidden = false;
      $('dev-signin').onsubmit = function (e) {
        e.preventDefault();
        signIn('dev:' + $('dev-email').value.trim());
      };
      return;
    }
    if (!config.googleClientId || /REPLACE_WITH/.test(config.googleClientId)) {
      setStatus($('login-status'), 'Google sign-in is not set up yet: add googleClientId to config.js.', false);
      return;
    }
    var script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = function () {
      google.accounts.id.initialize({
        client_id: config.googleClientId,
        callback: function (response) { signIn(response.credential); },
        auto_select: true,
      });
      google.accounts.id.renderButton($('google-button'), { theme: 'filled_blue', size: 'large', text: 'signin_with' });
      google.accounts.id.prompt(); // One Tap: returning organizers may be signed straight back in
    };
    script.onerror = function () { setStatus($('login-status'), 'Could not load Google sign-in. Check your connection.', false); };
    document.head.appendChild(script);
  }

  $('logout').onclick = function () {
    if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
    setStored('');
    location.reload();
  };

  async function signIn(token) {
    idToken = token;
    setStatus($('login-status'), '', true);
    try {
      await load();
      setStored(token);
      $('login').hidden = true;
      $('dash').hidden = false;
      $('logout').hidden = false;
      $('who').textContent = data.adminEmail;
    } catch (err) {
      showLogin(err.message);
    }
  }

  var stored = getStored();
  if (stored) signIn(stored); else showLogin('');

  async function load() {
    data = await adminApi('admin.overview');
    $('site-title').textContent = data.settings.readathonTitle;
    renderSheetLinks();
    renderOverview();
    renderStudents();
    renderSettings();
    renderQuota();
  }

  function renderSheetLinks() {
    var sheets = data.spreadsheets || {};
    var links = [['roster', 'Open roster spreadsheet ↗'], ['data', 'Open data spreadsheet ↗']].filter(function (l) { return sheets[l[0]]; });
    $('sheet-links').hidden = !links.length;
    $('sheet-links').innerHTML = links.map(function (l) {
      return '<a target="_blank" rel="noopener" href="' + RA.esc(sheets[l[0]]) + '">' + RA.esc(l[1]) + '</a>';
    }).join('');
  }

  // --- Tabs ----------------------------------------------------------------

  // Each tab has a URL fragment (/admin#overview, #students, #settings), so a reload stays on the
  // tab and links can open one. Switching tabs replaces the URL rather than adding history, so
  // Back leaves the page. A missing or unknown fragment shows Overview.
  var TABS = Array.prototype.map.call(document.querySelectorAll('[data-tab]'), function (b) { return b.dataset.tab; });

  function showTab(name) {
    if (TABS.indexOf(name) < 0) name = TABS[0];
    document.querySelectorAll('[data-tab]').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); });
    document.querySelectorAll('[data-panel]').forEach(function (p) { p.hidden = p.dataset.panel !== name; });
  }

  document.querySelectorAll('[data-tab]').forEach(function (btn) {
    btn.onclick = function () {
      showTab(btn.dataset.tab);
      try { history.replaceState(null, '', '#' + btn.dataset.tab); } catch (e) { location.hash = btn.dataset.tab; }
    };
  });
  window.addEventListener('hashchange', function () { showTab(location.hash.slice(1)); });
  showTab(location.hash.slice(1));

  // --- Overview ------------------------------------------------------------

  function renderOverview() {
    var total = 0, readers = 0, books = 0;
    data.students.forEach(function (s) {
      total += s.minutes;
      books += s.books;
      if (s.minutes > 0) readers++;
    });
    var tiles = [
      [RA.fmt(total), 'total minutes'],
      [RA.fmt(readers) + ' / ' + RA.fmt(data.students.length), 'students reading'],
      [RA.fmt(books), 'books logged'],
      [data.settings.schoolGoalMinutes ? RA.percent(total, data.settings.schoolGoalMinutes) + '%' : '—', 'of school goal'],
      [RA.money(data.donations.total), RA.fmt(data.donations.count) + ' donation(s)'],
    ];
    $('overview-stats').innerHTML = tiles.map(function (t) {
      return '<div class="stat"><div class="value">' + RA.esc(t[0]) + '</div><div class="label">' + RA.esc(t[1]) + '</div></div>';
    }).join('');
    // Rows with no teacher (gaps in the roster) are left out, as on the home page; the tiles above still count those students.
    $('class-rows').innerHTML = data.classes.filter(function (c) { return String(c.teacher || '').trim(); }).map(function (c) {
      return '<tr><td>' + RA.esc(c.grade) + '</td><td>' + RA.esc(c.teacher) + '</td><td class="num">' + RA.fmt(c.students) +
        '</td><td class="num">' + RA.fmt(c.readers) + '</td><td class="num">' + RA.fmt(c.minutes) +
        '</td><td class="num">' + (c.readers ? RA.fmt(Math.round(c.minutes / c.readers)) : '—') +
        '</td><td class="num">' + RA.money(c.raised) + '</td></tr>';
    }).join('');
    renderDonationStatus();
  }

  function renderDonationStatus() {
    var d = data.donations;
    var el = $('donation-status');
    var link = $('donation-link-status');
    link.className = d.linkMode === 'live' ? 'small muted' : 'small status err';
    link.textContent = d.linkMode === 'live' ? 'Donate buttons use your live Stripe Payment Link.'
      : d.linkMode === 'test' ? 'Donate buttons use a Stripe test-mode link: donors can only pay with test cards. ' +
        'Set STRIPE_PAYMENT_LINK_URL to your live link before the readathon.'
      : 'Donation pages have no donate button: set STRIPE_PAYMENT_LINK_URL in Apps Script (see the README).';
    if (!d.stripeConfigured) {
      el.className = 'small muted';
      el.textContent = 'Stripe isn\'t connected yet: set STRIPE_API_KEY and STRIPE_PAYMENT_LINK_ID in Apps Script (see the README).';
    } else if (d.syncError) {
      el.className = 'small status err';
      el.textContent = d.syncError;
    } else {
      el.className = 'small muted';
      el.textContent = (d.syncedAt ? 'Last synced ' + new Date(d.syncedAt).toLocaleString() + '. ' +
        (data.settings.showDonationTotals ? 'Totals are shown on the site.' : 'Totals are hidden from the site (Settings).')
        : 'Not synced yet.') +
        (d.since ? ' Counting donations made since ' + RA.formatDate(d.since, { month: 'long', day: 'numeric', year: 'numeric' }) +
          (d.sinceReset ? ', when a new readathon was started.' : ', the start of this readathon\'s school year.') : '');
    }
    $('sync-donations').hidden = !d.stripeConfigured;
  }

  $('sync-donations').onclick = async function () {
    var btn = $('sync-donations');
    btn.disabled = true;
    btn.textContent = 'Syncing…';
    try {
      await adminApi('admin.syncDonations');
      await load();
    } catch (err) {
      setStatus($('donation-status'), err.message, false);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sync donations now';
    }
  };

  // --- Students --------------------------------------------------------------

  function className(s) { return [s.grade, s.teacher].filter(Boolean).join(' · '); }

  function renderStudents() {
    var select = $('student-class');
    var current = select.value;
    var classes = [];
    data.students.slice().sort(byClass).forEach(function (s) { if (classes.indexOf(className(s)) < 0) classes.push(className(s)); });
    select.innerHTML = '<option value="">All classes</option>' + classes.map(function (c) {
      return '<option>' + RA.esc(c) + '</option>';
    }).join('');
    select.value = current;
    $('sync-notice').innerHTML = data.unlinked
      ? '<div class="notice" style="margin:1rem 0 0">' + data.unlinked + ' student(s) in the roster don\'t have links yet. Click <strong>Sync roster</strong>.</div>'
      : '';
    filterStudents();
  }

  function text(a, b) { return String(a || '').localeCompare(String(b || ''), undefined, { sensitivity: 'base', numeric: true }); }
  function byName(a, b) { return text(a.lastName, b.lastName) || text(a.firstName, b.firstName); }
  function byClass(a, b) { return RA.compareGrades(a.grade, b.grade) || text(a.teacher, b.teacher); }
  // Ties fall back to the class, then the name, so each class's slips print together in name order.
  var SORTS = {
    class: function (a, b) { return byClass(a, b) || byName(a, b); },
    teacher: function (a, b) { return text(a.teacher, b.teacher) || byClass(a, b) || byName(a, b); },
    last: function (a, b) { return byName(a, b) || byClass(a, b); },
    first: function (a, b) { return text(a.firstName, b.firstName) || text(a.lastName, b.lastName) || byClass(a, b); },
    minutes: function (a, b) { return b.minutes - a.minutes || byClass(a, b) || byName(a, b); },
    raised: function (a, b) { return b.raised - a.raised || byClass(a, b) || byName(a, b); },
  };

  /** The students the search and class filters show, in the chosen order (the table, slips and CSV). */
  function visibleStudents() {
    var q = $('student-search').value.trim().toLowerCase();
    var cls = $('student-class').value;
    var needTeacher = $('student-has-teacher').checked;
    var rows = data.students.filter(function (s) {
      if (cls && className(s) !== cls) return false;
      if (needTeacher && !String(s.teacher || '').trim()) return false;
      if (!q) return true;
      return [s.firstName, s.lastName, s.grade, s.teacher, s.code, s.studentId].concat(s.contacts.map(function (c) { return c.email; }))
        .join(' ').toLowerCase().indexOf(q) >= 0;
    });
    var sort = SORTS[$('student-sort').value];
    return sort ? rows.sort(sort) : rows;
  }

  function filterStudents() {
    var rows = visibleStudents();
    var body = $('student-rows');
    body.innerHTML = '';
    rows.forEach(function (s) {
      var tr = document.createElement('tr');
      tr.dataset.studentId = s.studentId;
      tr.innerHTML = '<td>' + RA.esc(s.firstName + ' ' + s.lastName) + '</td><td>' + RA.esc(s.grade) + '</td><td>' + RA.esc(s.teacher) +
        '</td><td class="num">' + RA.fmt(s.minutes) + '</td><td class="num">' + RA.fmt(s.books) + '</td><td class="num">' + RA.money(s.raised) + '</td><td><code>' + RA.esc(s.code || '—') + '</code></td><td></td><td></td>';
      var emailCell = tr.children[7];
      if (s.token) {
        var toggle = document.createElement('button');
        toggle.className = 'btn btn-small';
        toggle.textContent = 'Emails (' + s.contacts.length + ')';
        toggle.title = s.contacts.map(function (c) { return c.email; }).join(', ');
        toggle.onclick = function () { toggleContacts(s, tr); };
        emailCell.appendChild(toggle);
      }
      var cell = tr.lastChild;
      if (s.token) {
        cell.innerHTML = '<div class="row">' +
          '<button class="btn btn-small" data-act="copy-log">Copy log link</button>' +
          '<button class="btn btn-small" data-act="copy-donate">Copy donation link</button>' +
          '<a class="btn btn-small btn-ghost" target="_blank" rel="noopener" href="' + RA.esc(studentUrl(s)) + '">Open log</a>' +
          '<button class="btn btn-small btn-danger" data-act="regen" title="Use if the private link was shared by mistake">New log link</button></div>';
        cell.querySelector('[data-act=copy-log]').onclick = function (e) { RA.copyText(studentUrl(s), e.target); };
        cell.querySelector('[data-act=copy-donate]').onclick = function (e) { RA.copyText(donateUrl(s), e.target); };
        cell.querySelector('[data-act=regen]').onclick = function (e) { regenerate(s, e.target); };
      } else {
        cell.innerHTML = '<span class="muted small">Sync roster to create</span>';
      }
      body.appendChild(tr);
    });
    if (!rows.length) body.innerHTML = '<tr><td colspan="9" class="muted">No students match.</td></tr>';
  }

  // Row under a student listing their family emails. They come from the roster; change them there, then Sync roster.
  function toggleContacts(s, tr) {
    var next = tr.nextElementSibling;
    if (next && next.classList.contains('contacts-editor')) return next.remove();
    var row = document.createElement('tr');
    row.className = 'contacts-editor';
    var td = document.createElement('td');
    td.colSpan = 9;
    var html = '<p class="small muted" style="margin:0 0 .5rem">Family emails for <strong>' + RA.esc(s.firstName + ' ' + s.lastName) +
      '</strong>, from the roster. They get the log and donation links by email' +
      (data.settings.weeklyUpdatesEnabled ? ', and weekly updates if opted in' : '') +
      '. To change them, edit the roster spreadsheet, then click <strong>Sync roster</strong>.</p>';
    html += s.contacts.length ? '<ul class="contact-list">' + s.contacts.map(function (c) {
      return '<li><span class="contact-email">' + RA.esc(c.email) + '</span> <span class="muted small">' +
        [c.linksSentAt ? 'links sent ' + RA.esc(c.linksSentAt.slice(0, 10)) : 'links not sent yet',
          data.settings.weeklyUpdatesEnabled ? (c.weeklyUpdates ? 'weekly updates on' : 'weekly updates off') : ''].filter(Boolean).join(' · ') +
        '</span></li>';
    }).join('') + '</ul>' : '<p class="small" style="margin:0 0 .5rem">No family emails in the roster for this student.</p>';
    html += '<div class="row">' + (s.contacts.length ? '<button class="btn btn-small" type="button" data-act="resend">Resend links to all</button>' : '') +
      '<span class="status" role="status"></span></div>';
    td.innerHTML = html;
    row.appendChild(td);
    tr.after(row);
    var status = td.querySelector('.status');
    var resend = td.querySelector('[data-act=resend]');
    if (resend) resend.onclick = function () {
      openPreview(resend, { kind: 'links', studentId: s.studentId }, status, async function () {
        var r = await adminApi('admin.emailLinks', { studentId: s.studentId });
        renderQuota(r.quotaLeft);
        setStatus(status, sendSummary(r).trim() || 'Nothing to send.', !r.failed.length && !r.remaining);
      });
    };
  }

  // --- Start a new readathon --------------------------------------------------
  // Archives the data spreadsheet and clears last year's data, after a preview and typing the title.

  var RESET_LABELS = {
    Students: 'student log links and donation codes',
    Minutes: 'days of logged minutes',
    Books: 'books on reading lists',
    Contacts: 'family email records (weekly opt-ins and when emails were sent)',
    Donations: 'donations copied from Stripe',
  };

  $('new-readathon').onclick = async function () {
    var btn = $('new-readathon');
    var dlg = $('reset-dialog');
    var go = $('rd-go');
    var cancel = $('rd-cancel');
    var input = $('rd-confirm');
    var done = busy(btn, 'Loading…');
    setStatus($('new-readathon-status'), '', true);
    setStatus($('rd-status'), '', true);
    $('rd-body').hidden = false;
    $('rd-result').hidden = true;
    go.hidden = false;
    go.disabled = true;
    cancel.textContent = 'Cancel';
    input.value = '';
    dlg.classList.add('ep-is-loading');
    dlg.returnValue = '';
    dlg.showModal();
    var p;
    try {
      p = await adminApi('admin.previewNewReadathon');
    } catch (err) {
      if (dlg.open) dlg.close();
      return setStatus($('new-readathon-status'), err.message, false);
    } finally {
      done();
    }
    if (!dlg.open) return; // cancelled while loading
    dlg.classList.remove('ep-is-loading');
    $('rd-archive').textContent = p.archiveName;
    $('rd-title').textContent = p.title;
    $('rd-counts').innerHTML = Object.keys(RESET_LABELS).map(function (k) {
      return '<li><strong>' + RA.fmt(p.counts[k] || 0) + '</strong> ' + RA.esc(RESET_LABELS[k]) + '</li>';
    }).join('');
    function matches() { return input.value.trim().toLowerCase() === String(p.title).trim().toLowerCase(); }
    input.oninput = function () { go.disabled = !matches(); };
    // Enter confirms when the title matches (the form's default button would cancel).
    input.onkeydown = function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (matches() && !go.disabled) run();
    };
    go.onclick = run;
    input.focus();

    async function run() {
      var restore = busy(go, 'Archiving and clearing…');
      cancel.disabled = true;
      input.disabled = true;
      try {
        var r = await adminApi('admin.startNewReadathon', { confirm: input.value });
        restore();
        go.hidden = true;
        cancel.textContent = 'Close';
        $('rd-body').hidden = true;
        var copy = r.archive.url
          ? '<a href="' + RA.esc(r.archive.url) + '" target="_blank" rel="noopener">' + RA.esc(r.archive.name) + ' ↗</a>'
          : '<strong>' + RA.esc(r.archive.name) + '</strong>';
        $('rd-result').innerHTML = '<p class="status ok">Done. The old data is saved in ' + copy +
          ' (in the Google Drive of the account that runs the app, shared with the organizers).</p>' +
          '<p>Cleared ' + RA.fmt(r.cleared.Students) + ' student link(s), ' + RA.fmt(r.cleared.Minutes) + ' day(s) of minutes, ' +
          RA.fmt(r.cleared.Books) + ' book(s), ' + RA.fmt(r.cleared.Contacts) + ' family email record(s) and ' +
          RA.fmt(r.cleared.Donations) + ' donation(s).</p><p><strong>Next:</strong></p><ol>' +
          '<li>Put this year\'s students and family emails in the roster spreadsheet.</li>' +
          '<li>Set the title, dates and goal under <strong>Settings</strong>, then <strong>Save settings</strong>.</li>' +
          '<li>Click <strong>Sync roster</strong> under Students &amp; links for new links.</li></ol>';
        $('rd-result').hidden = false;
        await load();
      } catch (err) {
        restore();
        setStatus($('rd-status'), err.message, false);
      } finally {
        cancel.disabled = false;
        input.disabled = false;
      }
    }
  };

  // --- Email quota -----------------------------------------------------------
  // Google limits how many emails the script's account can send per day, so
  // bulk sends show the count and ask first.

  function renderQuota(left) {
    if (left !== undefined && left !== null) data.emailQuotaLeft = left;
    var q = data.emailQuotaLeft;
    document.querySelectorAll('.quota').forEach(function (el) {
      el.hidden = q === null || q === undefined;
      el.textContent = 'Emails left today: ' + RA.fmt(q) + ' (Google\'s daily limit for the account that runs the app).';
    });
  }

  /** Shows a spinner on a button while something loads or sends. Returns a function that restores it. */
  function busy(btn, label) {
    var html = btn.innerHTML;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = '<span class="spinner btn-spinner" aria-hidden="true"></span>' + RA.esc(label || btn.textContent);
    var restored = false;
    return function () {
      if (restored) return;
      restored = true;
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.innerHTML = html;
    };
  }

  /**
   * Loads the preview for `params` (spinner on `btn`) and opens it. Emails go out only from the
   * preview's "Send all emails now", which runs `onSend`; its errors show in the preview.
   */
  async function openPreview(btn, params, statusEl, onSend) {
    var done = busy(btn, 'Loading preview…');
    var dlg = openPreviewLoading(params.kind);
    var p;
    try {
      p = await adminApi('admin.previewEmails', Object.assign({ anySample: true }, params));
    } catch (err) {
      if (dlg.open) dlg.close();
      return setStatus(statusEl, err.message, false);
    } finally {
      done();
    }
    if (!dlg.open) return; // cancelled while loading
    renderQuota(p.quotaLeft);
    if (!p.sample) {
      dlg.close();
      return setStatus(statusEl, 'Nothing to preview yet: sync the roster first.', false);
    }
    setStatus(statusEl, '', true);
    await showPreview(Object.assign({ anySample: true }, params), p, { onSend: onSend });
  }

  /**
   * The preview window: how many emails, every recipient, the exact email any one of them gets,
   * a test send to any address, and "Send all emails now" (disabled when nobody is due one).
   * opts.onSend: async, does the sending; opts.sendLabel: that button's text.
   * Resolves 'sent' after a successful send, or 'cancel'.
   */
  function previewTitle(kind) {
    return kind === 'weekly' ? 'Preview this week\'s updates' : 'Preview link emails';
  }

  /** Opens the preview window at once with a spinner, so a slow load shows; Cancel still works. */
  function openPreviewLoading(kind) {
    var dlg = $('email-preview');
    $('ep-title').textContent = previewTitle(kind);
    setStatus($('ep-send-status'), '', true);
    dlg.classList.add('ep-is-loading');
    dlg.returnValue = '';
    if (!dlg.open) dlg.showModal();
    return dlg;
  }

  function showPreview(params, p, opts) {
    var dlg = $('email-preview');
    $('ep-title').textContent = previewTitle(params.kind);
    var pick = $('ep-pick');
    var sendBtn = $('ep-send');
    var sendOne = $('ep-send-one');
    setStatus($('ep-one-status'), '', true);
    fill(p);

    // The counts, recipients and buttons for preview `p` (again after a send to one address).
    function fill(p) {
      var summary = p.emails ? RA.fmt(p.emails) + ' email(s) to the families of ' + RA.fmt(p.students) + ' student(s).'
        : (p.skipped || 'Nobody is due one right now.');
      if (p.sampleOnly) summary += ' Showing a sample' + (p.recipients[0] === 'family@example.com' ? ' (no family emails on file yet).' : ' for families on file.');
      $('ep-summary').textContent = summary;
      var quota = '';
      if (p.quotaLeft !== null) {
        quota = 'Emails left today: ' + RA.fmt(p.quotaLeft) + '.';
        if (p.emails > p.quotaLeft) {
          quota += ' Only ' + RA.fmt(p.quotaLeft) + ' can go out today. Send again tomorrow for the rest; ' +
            'families who already got theirs are skipped.';
        }
      }
      $('ep-quota').textContent = quota;
      $('ep-quota').className = 'small' + (p.quotaLeft !== null && p.emails > p.quotaLeft ? ' status err' : ' muted');

      pick.innerHTML = p.recipients.slice().sort().map(function (e) { return '<option>' + RA.esc(e) + '</option>'; }).join('');
      showSample(p.sample);
      // The placeholder sample (no family emails yet) can't be sent for real.
      sendOne.hidden = !!(p.sampleOnly && p.recipients[0] === 'family@example.com');
      sendBtn.disabled = !p.emails;
      sendBtn.title = p.emails ? 'Send ' + RA.fmt(p.emails) + ' email(s) now' : 'Nobody is due this email right now';
    }

    pick.onchange = async function () {
      var email = pick.value;
      setStatus($('ep-one-status'), '', true);
      $('ep-loading').hidden = false;
      $('ep-frame').classList.add('is-loading');
      try {
        var q = await adminApi('admin.previewEmails', Object.assign({}, params, { sampleEmail: email }));
        if (pick.value === email && q.sample) showSample(q.sample);
      } catch (err) {
        $('ep-subject').textContent = err.message;
      } finally {
        if (pick.value === email) {
          $('ep-loading').hidden = true;
          $('ep-frame').classList.remove('is-loading');
        }
      }
    };

    var testTo = $('ep-test-to');
    if (!testTo.value) testTo.value = data.adminEmail || '';
    setStatus($('ep-test-status'), '', true);
    var sendTest = async function () {
      var to = testTo.value.trim();
      if (!to) return setStatus($('ep-test-status'), 'Enter an email address.', false);
      var done = busy($('ep-test-send'), 'Sending test…');
      try {
        var r = await adminApi('admin.sendTestEmail', Object.assign({}, params, { sampleEmail: pick.value, to: to }));
        renderQuota(r.quotaLeft);
        setStatus($('ep-test-status'), 'Test sent to ' + r.to + ' ✓', true);
      } catch (err) {
        setStatus($('ep-test-status'), err.message, false);
      } finally {
        done();
      }
    };
    $('ep-test-send').onclick = sendTest;
    // Enter in the address box sends the test (the form's default button would close the window).
    testTo.onkeydown = function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (!$('ep-test-send').disabled) sendTest();
    };

    // The real email, to the address picked above only; it then counts as sent for that address.
    sendOne.onclick = async function () {
      var email = pick.value;
      var done = busy(sendOne, 'Sending…');
      try {
        var r = await adminApi('admin.sendToOne', Object.assign({}, params, { email: email }));
        renderQuota(r.quotaLeft);
        if (r.failed.length || !r.sent) throw new Error('Could not send to ' + email + '. Try again later.');
        var q = await adminApi('admin.previewEmails', Object.assign({}, params, { sampleEmail: email }));
        fill(q);
        if (q.recipients.indexOf(email) >= 0) pick.value = email;
        setStatus($('ep-one-status'), 'Sent to ' + email + ' ✓', true);
      } catch (err) {
        setStatus($('ep-one-status'), err.message, false);
      } finally {
        done();
      }
    };

    sendBtn.textContent = opts.sendLabel || 'Send all emails now';
    setStatus($('ep-send-status'), '', true);
    var result = 'cancel';
    sendBtn.onclick = async function () {
      var done = busy(sendBtn, 'Sending…');
      $('ep-cancel').disabled = true;
      try {
        await opts.onSend();
        result = 'sent';
        dlg.close();
      } catch (err) {
        setStatus($('ep-send-status'), err.message, false);
      } finally {
        done();
        $('ep-cancel').disabled = false;
      }
    };
    dlg.classList.remove('ep-is-loading');
    if (!dlg.open) {
      dlg.returnValue = '';
      dlg.showModal();
    }
    return new Promise(function (resolve) {
      dlg.addEventListener('close', function () { resolve(result); }, { once: true });
    });
  }

  function showSample(sample) {
    if (!sample) return;
    $('ep-pick').value = sample.to;
    $('ep-subject').textContent = sample.subject;
    // Sandboxed (no scripts); links open in a new tab.
    $('ep-frame').setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
    $('ep-frame').srcdoc = '<!doctype html><meta charset="utf-8"><base target="_blank"><body style="margin:12px;background:#fff">' + sample.htmlBody;
  }

  function sendSummary(r) {
    var parts = [];
    if (r.sent) parts.push(r.sent + ' email(s) sent');
    if (r.failed.length) parts.push('could not send to ' + r.failed.join(', '));
    if (r.remaining) parts.push(r.remaining + ' not sent yet (daily email limit or time limit reached; try again later)');
    return parts.length ? ' ' + parts.join('; ') + '.' : '';
  }

  $('email-links').onclick = function () {
    var status = $('links-status');
    openPreview($('email-links'), { kind: 'links' }, status, async function () {
      var r = await adminApi('admin.emailLinks');
      await load();
      renderQuota(r.quotaLeft);
      setStatus(status, r.sent || r.failed.length || r.remaining ? sendSummary(r).trim() : 'Every family email has already been sent its links.',
        !r.failed.length && !r.remaining);
    });
  };

  $('student-search').oninput = filterStudents;
  $('student-class').onchange = filterStudents;
  try { $('student-has-teacher').checked = localStorage.getItem('readathon.studentHasTeacher') === '1'; } catch (e) { /* storage blocked */ }
  $('student-has-teacher').onchange = function () {
    try { localStorage.setItem('readathon.studentHasTeacher', $('student-has-teacher').checked ? '1' : ''); } catch (e) { /* storage blocked */ }
    filterStudents();
  };
  // Remembered on this browser, so the slips print in the same order next time.
  try { $('student-sort').value = localStorage.getItem('readathon.studentSort') || ''; } catch (e) { /* storage blocked */ }
  $('student-sort').onchange = function () {
    try { localStorage.setItem('readathon.studentSort', $('student-sort').value); } catch (e) { /* storage blocked */ }
    filterStudents();
  };

  async function regenerate(s, btn) {
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.textContent = 'Old link stops working — confirm?';
      setTimeout(function () { delete btn.dataset.armed; btn.textContent = 'New log link'; }, 4000);
      return;
    }
    try {
      var r = await adminApi('admin.regenerateToken', { studentId: s.studentId });
      s.token = r.token;
      filterStudents();
    } catch (err) {
      btn.textContent = err.message;
    }
  }

  $('sync').onclick = async function () {
    var btn = $('sync');
    btn.disabled = true;
    btn.textContent = 'Syncing…';
    try {
      var r = await adminApi('admin.syncRoster');
      await load();
      $('sync-notice').innerHTML = '<div class="notice" style="margin:1rem 0 0">Roster synced: ' + r.total + ' students, ' +
        r.created + ' new link(s) created' +
        (r.reissued ? ', ' + r.reissued + ' old long log link(s) replaced with short ones (the old links no longer work; use <strong>Settings → Preview link emails</strong> to send the new ones)' : '') +
        (r.orphaned ? ', ' + r.orphaned + ' student(s) no longer in the roster (their data is kept)' : '') + '.' +
        (r.contactsAdded ? ' ' + r.contactsAdded + ' family email(s) added from the roster; use <strong>Settings → Preview link emails</strong> to send them their links.' : '') +
        (r.contactsRemoved ? ' ' + r.contactsRemoved + ' family email(s) no longer in the roster were removed; they get no more emails.' : '') +
        '</div>';
    } catch (err) {
      $('sync-notice').innerHTML = '<div class="notice error" style="margin:1rem 0 0">' + RA.esc(err.message) + '</div>';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sync roster';
    }
  };

  $('export').onclick = function () {
    var head = ['Student ID', 'First Name', 'Last Name', 'Grade', 'Teacher', 'Minutes', 'Books', 'Raised', 'Donation Code', 'Private Log Link', 'Donation Link', 'Family Emails'];
    var lines = [head].concat(visibleStudents().map(function (s) {
      return [s.studentId, s.firstName, s.lastName, s.grade, s.teacher, s.minutes, s.books, (s.raised / 100).toFixed(2), s.code,
        s.token ? studentUrl(s) : '', s.code ? donateUrl(s) : '', s.contacts.map(function (c) { return c.email; }).join('; ')];
    }));
    var csv = lines.map(function (r) {
      return r.map(function (v) {
        v = String(v === null || v === undefined ? '' : v);
        if (/^[=+\-@]/.test(v)) v = "'" + v; // keep spreadsheets from treating values as formulas
        return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(',');
    }).join('\r\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'readathon-links.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  $('print').onclick = function () {
    var title = data.settings.readathonTitle;
    $('slips').innerHTML = '<div class="slips">' + visibleStudents().filter(function (s) { return s.token; }).map(function (s) {
      return '<div class="slip"><strong>' + RA.esc(title) + '</strong><div class="slip-name">' + RA.esc(s.firstName + ' ' + s.lastName) +
        '</div><div class="muted small">' + RA.esc(className(s)) + '</div>' +
        '<div class="small"><b>My reading log (keep private):</b><br>' + RA.esc(studentUrl(s)) + '</div>' +
        '<div class="small"><b>My donation page (share this!):</b><br>' + RA.esc(donateUrl(s)) + '</div></div>';
    }).join('') + '</div>';
    window.print();
  };

  // --- Settings --------------------------------------------------------------

  function renderSettings() {
    var form = $('settings-form');
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || !(el.name in data.settings)) return;
      if (el.type === 'checkbox') el.checked = !!data.settings[el.name];
      else el.value = data.settings[el.name];
    });
    renderNewReadathon();
    syncRaisedBreakdowns();
  }

  // The by-grade and by-class options only matter while money raised is shown at all.
  function syncRaisedBreakdowns() {
    var on = $('settings-form').elements.showDonationTotals.checked;
    $('raised-breakdowns').classList.toggle('is-off', !on);
    ['showRaisedByGrade', 'showRaisedByClass'].forEach(function (n) { $('settings-form').elements[n].disabled = !on; });
  }
  $('settings-form').elements.showDonationTotals.addEventListener('change', syncRaisedBreakdowns);

  function longDate(d) { return RA.formatDate(d, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); }
  function nextDay(d) {
    var x = new Date(d + 'T00:00:00Z');
    x.setUTCDate(x.getUTCDate() + 1);
    return x.toISOString().slice(0, 10);
  }

  // "Start a new readathon" is only for after the end date, and only when there's data to clear.
  // The server sends the state (newReadathonStatus) and refuses the reset in the same cases.
  function renderNewReadathon() {
    var st = data.newReadathon || { state: 'available' };
    var msg = $('new-readathon-state');
    var html = '';
    if (st.state === 'ready') {
      html = '<strong>✓ Ready for a new readathon.</strong> There are no student links, minutes, books, family-email records or donations to clear. ' +
        'Next: put this year\'s students in the roster, set the dates above and click <strong>Save settings</strong>, then click <strong>Sync roster</strong>.';
    } else if (st.state === 'noEndDate') {
      html = '<strong>Not available: the current readathon has no end date.</strong> Set the end date above and click <strong>Save settings</strong>. ' +
        'You can start a new readathon the day after that date.';
    } else if (st.state === 'notEnded') {
      html = '<strong>Not available until ' + RA.esc(longDate(nextDay(st.endDate))) + '.</strong> The current readathon ends on ' +
        RA.esc(longDate(st.endDate)) + ', and starting a new one clears its data, so it waits until the readathon is over.';
    }
    msg.innerHTML = html;
    msg.hidden = !html;
    msg.className = 'new-readathon-state' + (st.state === 'ready' ? ' is-ready' : '');
    $('new-readathon').disabled = st.state !== 'available';
    document.querySelector('.new-readathon').classList.toggle('is-disabled', st.state !== 'available');
  }

  $('settings-form').onsubmit = async function (e) {
    e.preventDefault();
    var settings = {};
    Array.prototype.forEach.call(e.target.elements, function (el) {
      if (!el.name) return;
      settings[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    try {
      var r = await adminApi('admin.saveSettings', { settings: settings });
      data.settings = r.settings;
      setStatus($('settings-status'), 'Saved ✓', true);
      await load();
    } catch (err) {
      setStatus($('settings-status'), err.message, false);
    }
  };

  $('send-weekly').onclick = function () {
    var status = $('weekly-status');
    openPreview($('send-weekly'), { kind: 'weekly' }, status, async function () {
      var r = await adminApi('admin.sendWeeklyUpdates');
      renderQuota(r.quotaLeft);
      setStatus(status, r.skipped || sendSummary(r).trim() ||
        'Nothing to send: everyone subscribed has already had this week\'s update.', !r.failed.length && !r.remaining);
    });
  };
})();
