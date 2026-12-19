const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { handleApi, parseRoster } = require('../../apps-script/Core.js');
const { createFileStore } = require('../../dev/store.js');

const ROSTER = {
  headers: ['Student ID', 'First Name', 'Last Name', 'Grade', 'Teacher'],
  rows: [
    [1, 'Avery', 'Example', 'K', 'Ms. Rivera'],
    [2, 'Jordan', 'Sample', '3', 'Mr. Chen'],
    [3, 'Riley', 'Test', '3', 'Mr. Chen'],
  ],
};

const NOW = Date.parse('2026-10-09T12:00:00.000Z') / 1000;
const CLIENT_ID = 'client-123.apps.googleusercontent.com';

// Claims Google's tokeninfo would return for each fake ID token.
const TOKENS = {
  organizer: { aud: CLIENT_ID, iss: 'https://accounts.google.com', exp: String(NOW + 3000), email: 'Organizer@Example.com', email_verified: 'true' },
  stranger: { aud: CLIENT_ID, iss: 'accounts.google.com', exp: String(NOW + 3000), email: 'parent@example.com', email_verified: 'true' },
  otherApp: { aud: 'someone-else', iss: 'accounts.google.com', exp: String(NOW + 3000), email: 'organizer@example.com', email_verified: 'true' },
  expired: { aud: CLIENT_ID, iss: 'accounts.google.com', exp: String(NOW - 10), email: 'organizer@example.com', email_verified: 'true' },
  unverified: { aud: CLIENT_ID, iss: 'accounts.google.com', exp: String(NOW + 3000), email: 'organizer@example.com', email_verified: 'false' },
  badIssuer: { aud: CLIENT_ID, iss: 'evil.example', exp: String(NOW + 3000), email: 'organizer@example.com', email_verified: 'true' },
};
const ADMIN = { idToken: 'organizer' };

function setup(today = '2026-10-09', rosterIn = ROSTER) {
  const roster = JSON.parse(JSON.stringify(rosterIn));
  const store = createFileStore(null, roster, ['organizer@example.com', 'cochair@example.com']);
  const outbox = [];
  const env = {
    today: () => today,
    now: () => '2026-10-09T12:00:00.000Z',
    randomBytes: (n) => [...crypto.randomBytes(n)],
    googleClientId: CLIENT_ID,
    verifyGoogleIdToken: (t) => TOKENS[t] || null,
    sendEmail: (msg) => {
      if (msg.to.startsWith('bounce')) throw new Error('Invalid email');
      outbox.push(msg);
    },
    emailQuota: () => env.quota - outbox.length,
    quota: 100,
    // Fake Stripe: lists `sessions` (set by tests) two per page, newest first.
    stripeGet: (path, q) => {
      env.stripeCalls.push(q);
      if (env.stripeError) throw new Error(env.stripeError);
      assert.strictEqual(path, '/v1/checkout/sessions');
      assert.strictEqual(q.payment_link, undefined); // all sessions: the link's and the embedded form's
      assert.strictEqual(q.status, 'complete');
      // Like Stripe, honors created[gte] when env.stripeIgnoresCreated isn't set.
      const list = env.sessions.filter((x) => env.stripeIgnoresCreated || !q['created[gte]'] || x.created >= q['created[gte]']);
      const start = q.starting_after ? list.findIndex((x) => x.id === q.starting_after) + 1 : 0;
      return { data: list.slice(start, start + 2), has_more: start + 2 < list.length };
    },
    stripePaymentLinkId: 'plink_test',
    donationLinkUrl: 'https://donate.stripe.com/test_abc123',
    stripeCalls: [],
    sessions: [],
    log: () => {},
  };
  const call = (action, params) => handleApi(store, env, { action, ...params });
  const ok = (action, params) => {
    const r = call(action, params);
    assert.ok(r.ok, `${action} failed: ${r.error}`);
    return r.data;
  };
  ok('admin.saveSettings', { ...ADMIN, settings: { startDate: '2026-10-05', endDate: '2026-10-15' } });
  ok('admin.syncRoster', ADMIN);
  const students = ok('admin.overview', ADMIN).students;
  // Family emails live only in the roster: puts these addresses in the student's roster row
  // (replacing any there) and syncs. weeklyUpdates, when given, is set in the Contacts tab
  // (organizers can edit that column; families can't opt in from the site).
  const setContacts = (studentId, contacts) => {
    roster.headers.forEach((h, i) => {
      if (/email/i.test(h)) roster.rows.forEach((row) => { if (String(row[0]) === String(studentId)) row[i] = ''; });
    });
    contacts.forEach((_, i) => { if (!roster.headers.includes('Email ' + (i + 1))) roster.headers.push('Email ' + (i + 1)); });
    const row = roster.rows.find((r) => String(r[0]) === String(studentId));
    contacts.forEach((c, i) => { row[roster.headers.indexOf('Email ' + (i + 1))] = c.email; });
    const r = ok('admin.syncRoster', ADMIN);
    const t = store.db.tables.Contacts;
    const col = (name) => t.headers.indexOf(name);
    contacts.forEach((c) => {
      if (!('weeklyUpdates' in c)) return;
      const hit = t.rows.find((x) => String(x[col('studentId')]) === String(studentId) && x[col('email')] === c.email.trim().toLowerCase());
      if (hit) hit[col('weeklyUpdates')] = c.weeklyUpdates;
    });
    return r;
  };
  return { store, env, call, ok, students, outbox, setContacts };
}

test('sync gives each student a unique token and short code', () => {
  const { students } = setup();
  assert.strictEqual(students.length, 3);
  const tokens = new Set(students.map((s) => s.token));
  const codes = new Set(students.map((s) => s.code));
  assert.strictEqual(tokens.size, 3);
  assert.strictEqual(codes.size, 3);
  students.forEach((s) => {
    assert.match(s.token, /^[A-Za-z0-9]{8}$/);
    assert.match(s.code, /^[A-Z2-9]{6}$/);
  });
});

test('sync is idempotent', () => {
  const { ok, students } = setup();
  const r = ok('admin.syncRoster', ADMIN);
  assert.strictEqual(r.created, 0);
  const again = ok('admin.overview', ADMIN).students;
  assert.deepStrictEqual(again.map((s) => s.token), students.map((s) => s.token));
});

test('sync replaces log links of an older length (12 or 24 characters), and the old ones stop working', () => {
  const { store, ok, call, students, outbox, setContacts } = setup();
  const s = students[0];
  setContacts(s.studentId, [{ email: 'mom@example.com' }]);
  ok('admin.emailLinks', ADMIN);
  assert.strictEqual(outbox.length, 1);

  // Simulate a link issued before log links were shortened.
  const t = store.db.tables.Students;
  const oldToken = 'A'.repeat(12);
  t.rows.find((r) => String(r[t.headers.indexOf('studentId')]) === s.studentId)[t.headers.indexOf('token')] = oldToken;
  const older = students[1];
  t.rows.find((r) => String(r[t.headers.indexOf('studentId')]) === older.studentId)[t.headers.indexOf('token')] = 'B'.repeat(24);

  const r = ok('admin.syncRoster', ADMIN);
  assert.strictEqual(r.reissued, 2);
  assert.strictEqual(call('student.get', { token: oldToken }).status, 404);
  const after = ok('admin.overview', ADMIN).students;
  const fresh = after.find((x) => x.studentId === s.studentId);
  assert.match(fresh.token, /^[A-Za-z0-9]{8}$/);
  ok('student.get', { token: fresh.token });
  assert.strictEqual(call('student.get', { token: 'B'.repeat(24) }).status, 404);
  assert.match(after.find((x) => x.studentId === older.studentId).token, /^[A-Za-z0-9]{8}$/);
  // Students already on 8 characters keep their links.
  assert.deepStrictEqual(after.slice(2).map((x) => x.token), students.slice(2).map((x) => x.token));
  // The family is due the new link.
  assert.strictEqual(fresh.contacts[0].linksSentAt, '');
  ok('admin.emailLinks', ADMIN);
  assert.strictEqual(outbox.length, 2);
  assert.ok(outbox[1].body.includes('/s/' + fresh.token));
  assert.strictEqual(ok('admin.syncRoster', ADMIN).reissued, 0);
});

test('sync makes the Contacts tab match the roster\'s family email columns, without emailing', () => {
  const roster = {
    headers: [...ROSTER.headers, 'Email 1', 'Email 2', 'Parent Email 3'],
    rows: ROSTER.rows.map((r, i) => [...r, ...(i === 0 ? ['Mom@Example.com', 'not-an-email', 'dad@example.com; aunt@example.com'] : ['', '', ''])]),
  };
  const { ok, store, outbox, students, setContacts } = setup('2026-10-09', roster);
  const a = students[0];
  assert.deepStrictEqual(a.contacts.map((c) => [c.email, c.weeklyUpdates, c.linksSentAt]),
    [['mom@example.com', false, ''], ['dad@example.com', false, ''], ['aunt@example.com', false, '']]);
  assert.ok(students.slice(1).every((s) => !s.contacts.length));
  assert.strictEqual(outbox.length, 0); // sync never emails

  let r = ok('admin.syncRoster', ADMIN);
  assert.deepStrictEqual([r.contactsAdded, r.contactsRemoved], [0, 0]); // nothing twice

  // Rows typed into the Contacts tab for addresses not in the roster are ignored, then removed by a sync.
  store.appendRows('Contacts', [[a.studentId, 'pasted@example.com', 'TRUE', '', '', '', '']]);
  assert.deepStrictEqual(ok('admin.overview', ADMIN).students[0].contacts.map((c) => c.email),
    ['mom@example.com', 'dad@example.com', 'aunt@example.com']);
  assert.strictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'links' }).emails, 3);
  setContacts(a.studentId, [{ email: 'mom@example.com', weeklyUpdates: true }, { email: 'dad@example.com' }, { email: 'aunt@example.com' }]);
  ok('admin.emailLinks', ADMIN);

  // An address's opt-in and sent state survive a sync; addresses dropped from the roster are removed.
  r = setContacts(a.studentId, [{ email: 'gran@example.com' }, { email: 'mom@example.com' }]);
  assert.deepStrictEqual([r.contactsAdded, r.contactsRemoved], [1, 2]);
  assert.deepStrictEqual(ok('admin.overview', ADMIN).students[0].contacts.map((c) => [c.email, c.weeklyUpdates, !!c.linksSentAt]),
    [['gran@example.com', false, false], ['mom@example.com', true, true]]);
  assert.strictEqual(store.db.tables.Contacts.rows.length, 2);
  assert.strictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'links' }).emails, 1); // only gran is due links
});

test('student logs minutes for today and past days, totals add up', () => {
  const { ok, students } = setup();
  const [, jordan, riley] = students;
  ok('student.setMinutes', { token: jordan.token, date: '2026-10-09', minutes: 30 });
  ok('student.setMinutes', { token: jordan.token, date: '2026-10-06', minutes: 20 });
  const r = ok('student.setMinutes', { token: jordan.token, date: '2026-10-09', minutes: 45 }); // update, not add
  assert.strictEqual(r.totalMinutes, 65);
  ok('student.setMinutes', { token: riley.token, date: '2026-10-08', minutes: 10 });
  const view = ok('student.get', { token: jordan.token });
  assert.strictEqual(view.totalMinutes, 65);
  assert.strictEqual(view.daysRead, 2);
  assert.strictEqual(view.classMinutes, 75); // Mr. Chen's class
  assert.strictEqual(view.days.length, 5); // Oct 5..9
  assert.strictEqual(view.days.find((d) => d.date === '2026-10-06').minutes, 20);
});

test('minutes are rejected for future days, outside the range, bad values, or when locked', () => {
  const { call, ok, students } = setup();
  const t = students[0].token;
  assert.ok(!call('student.setMinutes', { token: t, date: '2026-10-10', minutes: 10 }).ok);
  assert.ok(!call('student.setMinutes', { token: t, date: '2026-10-01', minutes: 10 }).ok);
  assert.ok(!call('student.setMinutes', { token: t, date: '2026-10-09', minutes: -5 }).ok);
  assert.ok(!call('student.setMinutes', { token: t, date: '2026-10-09', minutes: 2.5 }).ok);
  assert.ok(!call('student.setMinutes', { token: t, date: '2026-10-09', minutes: 9999 }).ok);
  ok('admin.saveSettings', { ...ADMIN, settings: { editsLocked: true } });
  const r = call('student.setMinutes', { token: t, date: '2026-10-09', minutes: 10 });
  assert.ok(!r.ok);
  assert.match(r.error, /locked/);
});

test('unknown tokens and codes are not found', () => {
  const { call } = setup();
  assert.strictEqual(call('student.get', { token: 'x'.repeat(24) }).status, 404);
  assert.strictEqual(call('student.get', { token: '' }).status, 404);
  assert.strictEqual(call('donation.get', { code: 'ZZZZZZ' }).status, 404);
});

test('donation page respects the student privacy toggles', () => {
  const { ok, students } = setup();
  const s = students[1];
  ok('student.setMinutes', { token: s.token, date: '2026-10-09', minutes: 30 });
  ok('student.addBook', { token: s.token, title: 'Charlotte\'s Web', author: 'E. B. White', status: 'finished' });

  let d = ok('donation.get', { code: s.code.toLowerCase() });
  assert.strictEqual(d.student.name, 'Jordan S.');
  assert.strictEqual(d.totalMinutes, 30);
  assert.strictEqual(d.classMinutes, 30);
  assert.strictEqual(d.books.length, 1);
  assert.ok(!('token' in d.student));

  ok('student.setPrefs', { token: s.token, showReadingList: false, showTotalMinutes: false, showClassMinutes: false });
  d = ok('donation.get', { code: s.code });
  assert.strictEqual(d.totalMinutes, undefined);
  assert.strictEqual(d.classMinutes, undefined);
  assert.strictEqual(d.books, undefined);
});

test('books: one current book, finish it, delete it, other students cannot touch it', () => {
  const { ok, call, students } = setup();
  const [a, b] = students;
  ok('student.addBook', { token: a.token, title: 'Book One', status: 'reading', coverId: '12345' });
  let r = ok('student.addBook', { token: a.token, title: 'Book Two', status: 'reading' });
  assert.deepStrictEqual(r.books.map((x) => x.title), ['Book Two']);
  const id = r.books[0].bookId;
  assert.ok(!call('student.deleteBook', { token: b.token, bookId: id }).ok);
  r = ok('student.updateBook', { token: a.token, bookId: id, status: 'finished' });
  assert.strictEqual(r.books[0].status, 'finished');
  r = ok('student.deleteBook', { token: a.token, bookId: id });
  assert.strictEqual(r.books.length, 0);
  assert.ok(!call('student.addBook', { token: a.token, title: '   ' }).ok);
});

test('the donate button is the Stripe link from Script Properties, tagged with the student code', () => {
  const { ok, env, students } = setup();
  const code = students[0].code;
  assert.strictEqual(ok('donation.get', { code }).donateUrl, 'https://donate.stripe.com/test_abc123?client_reference_id=' + code);
  assert.strictEqual(ok('admin.overview', ADMIN).donations.linkMode, 'test');
  env.donationLinkUrl = 'https://donate.stripe.com/live9XYZ';
  assert.strictEqual(ok('admin.overview', ADMIN).donations.linkMode, 'live');
  // The PTO's custom Stripe domain.
  env.donationLinkUrl = 'https://pay.bishopschoolpto.com/b/3cI14ngABdWBf2J3Jm93y00';
  assert.strictEqual(ok('donation.get', { code }).donateUrl, 'https://pay.bishopschoolpto.com/b/3cI14ngABdWBf2J3Jm93y00?client_reference_id=' + code);
  assert.strictEqual(ok('admin.overview', ADMIN).donations.linkMode, 'live');
  // Anything that isn't a Stripe-hosted Payment Link is ignored.
  for (const bad of ['', 'https://evil.example/pay', 'https://donate.stripe.com.evil.example/x', 'http://donate.stripe.com/x',
    'https://pay.bishopschoolpto.com.evil.example/b/x', 'https://evil.bishopschoolpto.com/b/x', 'https://pay.bishopschoolpto.com/x',
    'https://pay.bishopschoolpto.com/b/x/../y', 'http://pay.bishopschoolpto.com/b/x',
    'https://donate.stripe.com/x?client_reference_id=1', 'javascript:alert(1)//https://donate.stripe.com/x']) {
    env.donationLinkUrl = bad;
    assert.strictEqual(ok('donation.get', { code }).donateUrl, '', bad);
  }
  assert.strictEqual(ok('admin.overview', ADMIN).donations.linkMode, '');
});

test('organizers cannot change where email links point or send replies off the PTO domain', () => {
  const { ok, call, store, students, outbox, setContacts } = setup();
  // Old settings that used to be editable are ignored, whether saved or typed into the sheet.
  ok('admin.saveSettings', { ...ADMIN, settings: { siteUrl: 'https://evil.example', donationWidgetHtml: '<script>x</script>' } });
  store.appendRows('Settings', [['siteUrl', 'https://evil.example']]);
  assert.strictEqual(ok('admin.overview', ADMIN).settings.siteUrl, 'https://readathon.bishopschoolpto.com');
  assert.ok(!('donationWidgetHtml' in ok('admin.overview', ADMIN).settings));

  assert.match(call('admin.saveSettings', { ...ADMIN, settings: { emailReplyTo: 'someone@gmail.com' } }).error, /@bishopschoolpto\.com/);
  assert.match(call('admin.saveSettings', { ...ADMIN, settings: { emailReplyTo: 'x@bishopschoolpto.com.evil.example' } }).error, /@bishopschoolpto/);
  ok('admin.saveSettings', { ...ADMIN, settings: { emailReplyTo: 'Readathon@BishopSchoolPTO.com' } });
  assert.strictEqual(ok('admin.overview', ADMIN).settings.emailReplyTo, 'readathon@bishopschoolpto.com');
  ok('admin.saveSettings', { ...ADMIN, settings: { emailReplyTo: '' } });
  store.appendRows('Settings', [['emailReplyTo', 'thief@gmail.com']]);
  assert.strictEqual(ok('admin.overview', ADMIN).settings.emailReplyTo, '');

  setContacts(students[0].studentId, [{ email: 'mom@example.com' }]);
  ok('admin.emailLinks', ADMIN);
  assert.strictEqual(outbox.length, 1);
  assert.strictEqual(outbox[0].replyTo, undefined);
  assert.ok(outbox[0].body.includes('https://readathon.bishopschoolpto.com/s/'));
  assert.ok(!outbox[0].body.includes('evil'));
});

test('admin actions require a Google sign-in from a spreadsheet editor', () => {
  const { call, ok } = setup();
  assert.strictEqual(ok('admin.login', ADMIN).email, 'organizer@example.com'); // case-insensitive match
  assert.strictEqual(call('admin.overview', {}).status, 401);
  assert.strictEqual(call('admin.overview', { idToken: 'forged' }).status, 401);
  assert.strictEqual(call('admin.overview', { idToken: 'otherApp' }).status, 401);
  assert.strictEqual(call('admin.overview', { idToken: 'expired' }).status, 401);
  assert.strictEqual(call('admin.overview', { idToken: 'unverified' }).status, 401);
  assert.strictEqual(call('admin.overview', { idToken: 'badIssuer' }).status, 401);
  const r = call('admin.syncRoster', { idToken: 'stranger' });
  assert.strictEqual(r.status, 403);
  assert.match(r.error, /parent@example\.com doesn't have edit access/);
  assert.ok(!call('admin.saveSettings', { ...ADMIN, settings: { startDate: '2026-10-20', endDate: '2026-10-01' } }).ok);
});

test('regenerating a token invalidates the old link but keeps the donation code', () => {
  const { ok, call, students } = setup();
  const s = students[0];
  const r = ok('admin.regenerateToken', { ...ADMIN, studentId: s.studentId });
  assert.notStrictEqual(r.token, s.token);
  assert.strictEqual(call('student.get', { token: s.token }).status, 404);
  assert.strictEqual(ok('student.get', { token: r.token }).student.code, s.code);
});

test('roster parsing tolerates header variants and "Last, First" names', () => {
  const r = parseRoster({
    headers: ['ID', 'Student Name', 'Grade Level', 'Homeroom Teacher'],
    rows: [['7', 'Lopez, Maya', '2', 'Ms. Lee'], ['8', 'Leo Kim', '2', 'Ms. Lee'], ['', 'No Id', '2', 'x']],
  });
  assert.deepStrictEqual(r.list.map((s) => [s.studentId, s.firstName, s.lastName, s.teacher]), [
    ['7', 'Maya', 'Lopez', 'Ms. Lee'],
    ['8', 'Leo', 'Kim', 'Ms. Lee'],
  ]);
});

test('admin sign-in fails closed when GOOGLE_CLIENT_ID is not configured', () => {
  const { store, env } = setup();
  const r = handleApi(store, { ...env, googleClientId: '' }, { action: 'admin.overview', ...ADMIN });
  assert.strictEqual(r.status, 500);
  assert.match(r.error, /GOOGLE_CLIENT_ID/);
});

test('family emails come from the roster: the student page shows them read-only, and they get the links', () => {
  const { ok, call, students, outbox, setContacts } = setup();
  const s = students[1];
  setContacts(s.studentId, [{ email: ' Mom@Example.com ', weeklyUpdates: true }, { email: 'dad@example.com' }]);
  assert.deepStrictEqual(ok('student.get', { token: s.token }).contacts.map((c) => [c.email, c.weeklyUpdates]),
    [['mom@example.com', true], ['dad@example.com', false]]);
  // Nobody can add or change addresses through the site.
  assert.match(call('student.setContacts', { token: s.token, contacts: [{ email: 'x@example.com' }] }).error, /Unknown action/);
  assert.match(call('admin.setContacts', { ...ADMIN, studentId: s.studentId, contacts: [] }).error, /Unknown action/);
  assert.strictEqual(ok('donation.get', { code: s.code }).contacts, undefined);

  assert.strictEqual(ok('admin.emailLinks', ADMIN).sent, 2);
  assert.deepStrictEqual(outbox.map((m) => m.to), ['mom@example.com', 'dad@example.com']);
  const mail = outbox[0];
  assert.match(mail.subject, /^Jordan's Bishop Readathon links$/);
  assert.ok(mail.body.includes('https://readathon.bishopschoolpto.com/s/' + s.token));
  assert.ok(mail.htmlBody.includes('https://readathon.bishopschoolpto.com/d/' + s.code));
  assert.match(mail.body, /unsubscribe\.html\?k=[A-Za-z0-9]{24}/); // subscribed to weekly updates
  assert.doesNotMatch(outbox[1].body, /unsubscribe/);
  assert.ok(ok('student.get', { token: s.token }).contacts.every((c) => c.linksSentAt));
});

test('organizers (re)send link emails, only to the roster\'s family emails', () => {
  const { ok, call, store, students, outbox, setContacts } = setup();
  const [a, b] = students;
  setContacts(a.studentId, [{ email: 'p@example.com' }]);
  // Invalid roster entries are dropped.
  setContacts(b.studentId, [{ email: 'Q@example.com', weeklyUpdates: true }, { email: 'bounce@example.com' }, { email: 'junk' }, { email: 'r@example.com' }]);
  // A row typed into the Contacts tab for an address not in the roster gets nothing.
  store.appendRows('Contacts', [[b.studentId, 'extra@example.com', '', '', '', '', '']]);
  const r = ok('admin.emailLinks', ADMIN); // everyone not emailed yet
  assert.strictEqual(r.sent, 3);
  assert.deepStrictEqual(r.failed, ['bounce@example.com']);
  assert.deepStrictEqual(outbox.map((m) => m.to).sort(), ['p@example.com', 'q@example.com', 'r@example.com']);
  assert.match(outbox.find((m) => m.to === 'q@example.com').body, /unsubscribe\.html\?k=[A-Za-z0-9]{24}/);
  assert.strictEqual(ok('admin.emailLinks', ADMIN).sent, 0); // only the bounced one is left, and it fails again
  assert.strictEqual(ok('admin.emailLinks', { ...ADMIN, studentId: a.studentId }).sent, 1); // explicit resend
  assert.strictEqual(call('admin.emailLinks', { idToken: 'stranger' }).status, 403);
});

test('weekly updates: one email per address, skipped if sent this week, final summary after the end', () => {
  const { ok, call, store, env, students, outbox, setContacts } = setup('2026-10-11');
  const [a, b, c] = students;
  ok('student.setMinutes', { token: b.token, date: '2026-10-06', minutes: 30 });
  ok('student.setMinutes', { token: b.token, date: '2026-10-10', minutes: 20 });
  ok('student.setMinutes', { token: c.token, date: '2026-10-09', minutes: 15 });
  ok('student.addBook', { token: b.token, title: 'Frog and Toad', status: 'finished' });
  ok('student.setPrefs', { token: b.token, goalMinutes: 100 });
  setContacts(b.studentId, [{ email: 'fam@example.com', weeklyUpdates: true }]);
  setContacts(c.studentId, [{ email: 'FAM@example.com', weeklyUpdates: true }]);
  setContacts(a.studentId, [{ email: 'quiet@example.com' }]);

  let r = ok('admin.sendWeeklyUpdates', ADMIN);
  assert.strictEqual(r.sent, 1);
  assert.strictEqual(outbox.length, 1);
  const mail = outbox[0];
  assert.strictEqual(mail.to, 'fam@example.com');
  assert.strictEqual(mail.subject, 'Jordan and Riley\'s reading this week 📚');
  assert.match(mail.body, /Jordan Sample\n- 50 minutes this week\n- 50 minutes in total, on 2 days \(50% of a 100-minute goal\)\n- Finished this week: Frog and Toad/);
  assert.match(mail.body, /Riley Test\n- 15 minutes this week/);
  assert.ok(mail.body.includes('/s/' + b.token) && mail.body.includes('/d/' + c.code));

  assert.strictEqual(ok('admin.sendWeeklyUpdates', ADMIN).sent, 0); // already sent this week

  // A week later, after the readathon ended on the 15th: one final summary, then nothing.
  const later = (today) => (action, params) => handleApi(store, { ...env, today: () => today }, { action, ...params });
  r = later('2026-10-18')('admin.sendWeeklyUpdates', ADMIN).data;
  assert.strictEqual(r.sent, 1);
  assert.match(outbox[1].subject, /results/);
  assert.match(outbox[1].body, /is over/);
  assert.strictEqual(later('2026-10-22')('admin.sendWeeklyUpdates', ADMIN).data.sent, 0);
  assert.match(later('2026-10-30')('admin.sendWeeklyUpdates', ADMIN).data.skipped, /ended/);

  // Unsubscribe turns off weekly updates for that address across students.
  const key = /unsubscribe\.html\?k=([A-Za-z0-9]+)/.exec(mail.body)[1];
  assert.strictEqual(ok('contact.unsubscribe', { key }).email, 'fam@example.com');
  assert.ok(ok('admin.overview', ADMIN).students.every((s) => s.contacts.every((x) => !x.weeklyUpdates)));
  assert.strictEqual(call('contact.unsubscribe', { key: 'x'.repeat(24) }).status, 404);
});

test('weekly updates wait for the readathon to start and can be turned off', () => {
  const { ok, students, setContacts } = setup('2026-10-01');
  setContacts(students[0].studentId, [{ email: 'x@example.com', weeklyUpdates: true }]);
  assert.match(ok('admin.sendWeeklyUpdates', ADMIN).skipped, /hasn't started/);
  ok('admin.saveSettings', { ...ADMIN, settings: { weeklyUpdatesEnabled: false } });
  assert.match(ok('admin.sendWeeklyUpdates', ADMIN).skipped, /turned off/);
});

function session(id, code, cents, extra = {}) {
  return { id, client_reference_id: code, amount_total: cents, currency: 'usd', payment_status: 'paid', created: 1791500000,
    payment_link: 'plink_test', metadata: {}, ...extra };
}

test('donations sync from Stripe: refunds, unpaid and foreign-currency payments, totals by student, grade and class', () => {
  const { ok, env, students } = setup();
  const [avery, jordan, riley] = students; // K/Ms. Rivera, 3/Mr. Chen, 3/Mr. Chen
  env.sessions = [
    session('cs_1', jordan.code, 2500),
    session('cs_2', jordan.code.toLowerCase(), 5000),
    session('cs_3', riley.code, 1000, { payment_intent: { latest_charge: { amount: 1000, amount_refunded: 400 } } }),
    session('cs_4', avery.code, 3000, { payment_status: 'unpaid' }), // bank payment not cleared yet
    session('cs_5', null, 2000), // no student: still counts school-wide
    session('cs_6', avery.code, 920, { currency: 'eur', currency_conversion: { source_currency: 'usd', amount_total: 1000 } }),
    session('cs_7', avery.code, 4000, { payment_intent: { latest_charge: { amount: 4000, amount_refunded: 4000 } } }),
  ];
  const r = ok('admin.syncDonations', ADMIN);
  assert.strictEqual(r.sessions, 7);
  assert.strictEqual(r.total, 2500 + 5000 + 600 + 2000 + 1000);
  assert.strictEqual(r.donations, 5);
  assert.strictEqual(env.stripeCalls.length, 4); // paged
  assert.strictEqual(env.stripeCalls[1].starting_after, 'cs_2');

  const o = ok('admin.overview', ADMIN);
  assert.deepStrictEqual(o.students.map((x) => x.raised), [1000, 7500, 600]);
  assert.deepStrictEqual(o.classes.map((c) => [c.teacher, c.raised]), [['Ms. Rivera', 1000], ['Mr. Chen', 8100]]);
  assert.strictEqual(o.donations.total, 11100);
  assert.ok(o.donations.syncedAt && o.donations.stripeConfigured);

  const home = ok('home', {});
  assert.strictEqual(home.donations.total, 11100);
  assert.deepStrictEqual(home.donations.grades, [{ grade: 'K', raised: 1000 }, { grade: '3', raised: 8100 }]);
  assert.deepStrictEqual(home.donations.classes.map((c) => [c.teacher, c.raised]), [['Mr. Chen', 8100], ['Ms. Rivera', 1000]]);

  // A refund made later is picked up by the next sync.
  env.sessions[0].payment_intent = { latest_charge: { amount: 2500, amount_refunded: 2500 } };
  assert.strictEqual(ok('admin.syncDonations', ADMIN).total, 8600);
});

test('donation sync counts only this school year\'s payments, which starts September 1', () => {
  const { ok, env, students } = setup(); // readathon starts 2026-10-05
  const s = students[1];
  const at = (iso) => Date.parse(iso) / 1000;
  env.sessions = [
    session('cs_this_year', s.code, 2500, { created: at('2026-09-01T00:00:00Z') }),
    session('cs_last_year', s.code, 9900, { created: at('2026-08-31T23:59:59Z') }),
    session('cs_long_ago', s.code, 7700, { created: at('2025-10-10T12:00:00Z') }),
  ];
  let r = ok('admin.syncDonations', ADMIN);
  assert.deepStrictEqual([r.sessions, r.total, r.since], [1, 2500, '2026-09-01']);
  assert.strictEqual(env.stripeCalls[0]['created[gte]'], at('2026-09-01T00:00:00Z'));
  assert.strictEqual(ok('admin.overview', ADMIN).donations.since, '2026-09-01');
  // Checked again in case Stripe returns older sessions anyway.
  env.stripeIgnoresCreated = true;
  assert.strictEqual(ok('admin.syncDonations', ADMIN).total, 2500);

  // The school year follows the readathon's start date: a spring readathon counts from the September before.
  ok('admin.saveSettings', { ...ADMIN, settings: { startDate: '2027-03-01', endDate: '2027-03-14' } });
  assert.strictEqual(ok('admin.syncDonations', ADMIN).since, '2026-09-01');
  ok('admin.saveSettings', { ...ADMIN, settings: { startDate: '2027-09-20', endDate: '2027-10-01' } });
  r = ok('admin.syncDonations', ADMIN);
  assert.deepStrictEqual([r.since, r.total], ['2027-09-01', 0]); // a new school year starts from zero
});

test('donation sync counts the embedded form\'s sessions and skips the account\'s other payments', () => {
  const { ok, env, students } = setup();
  const s = students[1];
  env.sessions = [
    session('cs_link', s.code, 2500),
    session('cs_embedded', s.code, 4000, { payment_link: null, metadata: { app: 'readathon.bishopschoolpto.com', source: 'embedded' } }),
    session('cs_other_link', s.code, 9900, { payment_link: 'plink_other' }),
    session('cs_untagged', s.code, 7700, { payment_link: null }),
    session('cs_other_app', s.code, 6600, { payment_link: null, metadata: { app: 'bake-sale' } }),
  ];
  const r = ok('admin.syncDonations', ADMIN);
  assert.strictEqual(r.sessions, 2);
  assert.strictEqual(r.total, 6500);
  assert.strictEqual(ok('student.get', { token: s.token }).raised, 6500);
});

test('donation totals: hidden until synced, organizers can turn them off, per-student amounts are opt-in', () => {
  const { ok, env, students } = setup();
  const s = students[1];
  env.sessions = [session('cs_1', s.code, 2500)];
  assert.strictEqual(ok('home', {}).donations, null); // never synced
  ok('admin.syncDonations', ADMIN);

  let home = ok('home', {});
  assert.strictEqual(home.donations.total, 2500);
  assert.ok(home.grades.every((g) => !('raised' in g)));
  let view = ok('student.get', { token: s.token });
  assert.strictEqual(view.raised, 2500);
  assert.strictEqual(view.prefs.showRaised, false); // off by default
  assert.strictEqual(ok('donation.get', { code: s.code }).raised, undefined);

  ok('student.setPrefs', { token: s.token, showRaised: true });
  const d = ok('donation.get', { code: s.code });
  assert.strictEqual(d.raised, 2500);
  assert.strictEqual(d.donationCount, 1);

  // Each breakdown can be hidden on its own; the school total stays.
  assert.ok(home.donations.grades.length && home.donations.classes.length);
  ok('admin.saveSettings', { ...ADMIN, settings: { showRaisedByGrade: false } });
  home = ok('home', {});
  assert.deepStrictEqual([home.donations.total, home.donations.grades, home.donations.classes.length > 0], [2500, null, true]);
  ok('admin.saveSettings', { ...ADMIN, settings: { showRaisedByGrade: true, showRaisedByClass: false } });
  home = ok('home', {});
  assert.deepStrictEqual([home.donations.total, home.donations.grades.length > 0, home.donations.classes], [2500, true, null]);
  ok('admin.saveSettings', { ...ADMIN, settings: { showRaisedByGrade: false } });
  assert.deepStrictEqual([ok('home', {}).donations.grades, ok('home', {}).donations.classes, ok('home', {}).donations.total], [null, null, 2500]);

  ok('admin.saveSettings', { ...ADMIN, settings: { showDonationTotals: false } });
  home = ok('home', {});
  assert.strictEqual(home.donations, null);
  assert.ok((home.classes || []).every((c) => !('raised' in c)));
  assert.strictEqual(ok('donation.get', { code: s.code }).raised, undefined);
  view = ok('student.get', { token: s.token });
  assert.strictEqual(view.raised, undefined);
  assert.strictEqual(view.donationTotalsEnabled, false);
  assert.strictEqual(ok('admin.overview', ADMIN).donations.total, 2500); // organizers still see it
});

test('donation sync reports Stripe problems and needs Stripe settings', () => {
  const { ok, call, store, env } = setup();
  env.stripeError = 'Invalid API Key provided';
  const r = call('admin.syncDonations', ADMIN);
  assert.strictEqual(r.status, 502);
  assert.match(r.error, /Invalid API Key/);
  assert.match(ok('admin.overview', ADMIN).donations.syncError, /Invalid API Key/);
  env.stripeError = null;
  ok('admin.syncDonations', ADMIN);
  assert.strictEqual(ok('admin.overview', ADMIN).donations.syncError, '');

  const noStripe = handleApi(store, { ...env, stripeGet: null }, { action: 'admin.syncDonations', ...ADMIN });
  assert.match(noStripe.error, /STRIPE_API_KEY/);
  assert.strictEqual(call('admin.syncDonations', { idToken: 'stranger' }).status, 403);
});

test('donation page leaves off minutes and books until the student has entered some', () => {
  const { ok, students } = setup();
  const s = students[0];
  ok('student.setPrefs', { token: s.token, goalMinutes: 300 });
  let d = ok('donation.get', { code: s.code });
  assert.strictEqual(d.totalMinutes, undefined);
  assert.strictEqual(d.goalMinutes, undefined);
  assert.strictEqual(d.books, undefined);
  assert.strictEqual(d.classMinutes, 0); // class totals aren't the student's own data

  ok('student.setMinutes', { token: s.token, date: '2026-10-09', minutes: 20 });
  ok('student.addBook', { token: s.token, title: 'Frog and Toad', status: 'reading' });
  d = ok('donation.get', { code: s.code });
  assert.strictEqual(d.totalMinutes, 20);
  assert.strictEqual(d.goalMinutes, 300);
  assert.strictEqual(d.books.length, 1);
});

test('links emails: one per address, listing every student that address follows', () => {
  const { ok, students, outbox, setContacts } = setup();
  const [a, b, c] = students;
  const add = (st, contacts) => setContacts(st.studentId, contacts);
  add(a, [{ email: 'parent@example.com', weeklyUpdates: true }, { email: 'grandma@example.com' }]);
  add(b, [{ email: 'parent@example.com' }]);
  add(c, [{ email: 'other@example.com' }]);

  const preview = ok('admin.previewEmails', { ...ADMIN, kind: 'links' });
  assert.deepStrictEqual([preview.emails, preview.students, preview.quotaLeft], [3, 3, 100]);
  // Alphabetical, and the first address is the one shown by default.
  assert.deepStrictEqual(preview.recipients, ['grandma@example.com', 'other@example.com', 'parent@example.com']);
  assert.strictEqual(preview.sample.to, 'grandma@example.com');
  const parent = ok('admin.previewEmails', { ...ADMIN, kind: 'links', sampleEmail: 'parent@example.com' }).sample;
  assert.strictEqual(parent.subject, 'Avery and Jordan\'s Bishop Readathon links');
  assert.ok(parent.htmlBody.includes('/s/' + a.token));
  const other = ok('admin.previewEmails', { ...ADMIN, kind: 'links', sampleEmail: 'OTHER@example.com' }).sample;
  assert.strictEqual(other.to, 'other@example.com');
  assert.ok(other.body.includes('/s/' + c.token));
  assert.strictEqual(outbox.length, 0); // previews send nothing
  const r = ok('admin.emailLinks', ADMIN);
  assert.strictEqual(r.sent, 3);
  assert.strictEqual(r.quotaLeft, 97);
  const mail = outbox.find((m) => m.to === 'parent@example.com');
  assert.strictEqual(mail.htmlBody, parent.htmlBody.replace(/k=preview/, mail.htmlBody.match(/k=\w+/)[0])); // the preview is the real email
  assert.strictEqual(mail.subject, 'Avery and Jordan\'s Bishop Readathon links');
  assert.match(mail.body, /contact for Avery Example and Jordan Sample/);
  assert.ok(mail.body.includes('/s/' + a.token) && mail.body.includes('/s/' + b.token));
  assert.ok(mail.body.includes('/d/' + a.code) && mail.body.includes('/d/' + b.code));
  assert.match(mail.body, /weekly update on Avery's reading/); // only Avery's contact row is subscribed
  assert.ok(ok('admin.overview', ADMIN).students.every((s) => s.contacts.every((x) => x.linksSentAt)));
  const none = ok('admin.previewEmails', { ...ADMIN, kind: 'links' });
  assert.deepStrictEqual([none.emails, none.students, none.quotaLeft, none.sample], [0, 0, 97, null]);
  assert.strictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'links', studentId: a.studentId }).emails, 2); // resend
});

test('bulk sends stop at the daily quota and pick up the rest later', () => {
  const { ok, env, students, outbox, setContacts } = setup();
  students.forEach((st, i) => setContacts(st.studentId, [{ email: `fam${i}@example.com`, weeklyUpdates: true }]));
  env.quota = 2;
  let r = ok('admin.emailLinks', ADMIN);
  assert.deepStrictEqual([r.sent, r.remaining, r.quotaLeft], [2, 1, 0]);
  assert.strictEqual(ok('admin.overview', ADMIN).emailQuotaLeft, 0);
  env.quota = 10; // "tomorrow"
  r = ok('admin.emailLinks', ADMIN);
  assert.deepStrictEqual([r.sent, r.remaining], [1, 0]);
  assert.deepStrictEqual(outbox.map((m) => m.to), ['fam0@example.com', 'fam1@example.com', 'fam2@example.com']);

  const weekly = ok('admin.previewEmails', { ...ADMIN, kind: 'weekly' });
  assert.deepStrictEqual([weekly.emails, weekly.students, weekly.quotaLeft], [3, 3, 7]);
  assert.strictEqual(weekly.sample.to, 'fam0@example.com');
  assert.match(weekly.sample.subject, /reading this week/);
  assert.match(weekly.sample.body, /Unsubscribe: .*unsubscribe\.html\?k=\w+/);
  env.quota = outbox.length + 1;
  r = ok('admin.sendWeeklyUpdates', ADMIN);
  assert.deepStrictEqual([r.sent, r.remaining, r.quotaLeft], [1, 2, 0]);
  assert.strictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'weekly' }).emails, 2);

  ok('admin.saveSettings', { ...ADMIN, settings: { weeklyUpdatesEnabled: false } });
  assert.match(ok('admin.previewEmails', { ...ADMIN, kind: 'weekly' }).skipped, /turned off/);
});


test('previews: samples when nobody is due an email', () => {
  const { ok, students, outbox, setContacts } = setup();
  const [a] = students;
  // Nothing on file: a placeholder family, never a real send.
  let p = ok('admin.previewEmails', { ...ADMIN, kind: 'links', anySample: true });
  assert.deepStrictEqual([p.emails, p.sampleOnly, p.recipients], [0, true, ['family@example.com']]);
  assert.ok(p.sample.body.includes('/s/' + a.token));
  assert.strictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'links' }).sample, null); // without anySample, as before

  setContacts(a.studentId, [{ email: 'mom@example.com' }]);

  // Weekly updates turned off: still previewable on request.
  ok('admin.emailLinks', ADMIN);
  ok('admin.saveSettings', { ...ADMIN, settings: { weeklyUpdatesEnabled: false } });
  p = ok('admin.previewEmails', { ...ADMIN, kind: 'weekly', anySample: true });
  assert.match(p.skipped, /turned off/);
  assert.deepStrictEqual([p.emails, p.sampleOnly, p.sample.to], [0, true, 'mom@example.com']);
  assert.match(p.sample.subject, /reading this week/);
  assert.strictEqual(outbox.length, 1); // only the real links send above
});

test('a test send delivers the previewed email to any address, marked, without recording a send', () => {
  const { ok, call, students, outbox, setContacts } = setup();
  const [a] = students;
  setContacts(a.studentId, [{ email: 'mom@example.com' }]);
  const r = ok('admin.sendTestEmail', { ...ADMIN, kind: 'links', sampleEmail: 'mom@example.com', to: 'Organizer@Example.com' });
  assert.strictEqual(r.to, 'organizer@example.com');
  assert.strictEqual(outbox.length, 1);
  const mail = outbox[0];
  assert.strictEqual(mail.to, 'organizer@example.com');
  assert.match(mail.subject, /^\[Test\] Avery's Bishop Readathon links$/);
  assert.match(mail.body, /^Test: this is the email mom@example\.com would get/);
  assert.ok(mail.body.includes('/s/' + a.token));
  // The family is still due its links.
  assert.strictEqual(ok('admin.overview', ADMIN).students[0].contacts[0].linksSentAt, '');
  assert.strictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'links' }).emails, 1);
  // Weekly samples can be tested too.
  ok('admin.sendTestEmail', { ...ADMIN, kind: 'weekly', to: 'o@example.com' });
  assert.match(outbox[1].subject, /^\[Test\] .*reading this week/);
  // Bad input and non-organizers are refused.
  assert.match(call('admin.sendTestEmail', { ...ADMIN, kind: 'links', to: 'nope' }).error, /email address/);
  assert.ok(!call('admin.sendTestEmail', { idToken: 'stranger', kind: 'links', to: 'o@example.com' }).ok);
  assert.strictEqual(outbox.length, 2);
});

test('sending to one address from the preview: the real email, recorded as sent', () => {
  const { ok, call, students, outbox, setContacts } = setup('2026-10-11');
  const [a, b] = students;
  setContacts(a.studentId, [{ email: 'mom@example.com', weeklyUpdates: true }, { email: 'dad@example.com' }]);
  setContacts(b.studentId, [{ email: 'mom@example.com', weeklyUpdates: true }]);
  // Links: only that address, covering every student it follows; the others stay due.
  let r = ok('admin.sendToOne', { ...ADMIN, kind: 'links', email: 'Mom@Example.com' });
  assert.deepStrictEqual([r.sent, r.failed, typeof r.quotaLeft], [1, [], 'number']);
  assert.deepStrictEqual(outbox.map((m) => m.to), ['mom@example.com']);
  assert.strictEqual(outbox[0].subject, 'Avery and Jordan\'s Bishop Readathon links');
  assert.deepStrictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'links' }).recipients, ['dad@example.com']);
  // A resend for one student sends only that student's links, even though already sent.
  ok('admin.sendToOne', { ...ADMIN, kind: 'links', studentId: b.studentId, email: 'mom@example.com' });
  assert.strictEqual(outbox[1].subject, 'Jordan\'s Bishop Readathon links');
  // Weekly: this week's update, recorded so the Sunday run skips the address.
  r = ok('admin.sendToOne', { ...ADMIN, kind: 'weekly', email: 'mom@example.com' });
  assert.strictEqual(r.sent, 1);
  assert.strictEqual(outbox[2].subject, 'Avery and Jordan\'s reading this week 📚');
  assert.strictEqual(ok('admin.previewEmails', { ...ADMIN, kind: 'weekly' }).emails, 0);
  // Refused: an address that hasn't opted in, one not in the roster, and non-organizers.
  assert.match(call('admin.sendToOne', { ...ADMIN, kind: 'weekly', email: 'dad@example.com' }).error, /opted in/);
  assert.match(call('admin.sendToOne', { ...ADMIN, kind: 'links', email: 'family@example.com' }).error, /not a family email in the roster/);
  assert.strictEqual(call('admin.sendToOne', { idToken: 'stranger', kind: 'links', email: 'mom@example.com' }).status, 403);
  assert.strictEqual(outbox.length, 3);
});

test('organizers get links to the roster and data spreadsheets when the store knows them', () => {
  const { store, ok } = setup();
  assert.strictEqual(ok('admin.overview', ADMIN).spreadsheets, null);
  const urls = { roster: 'https://example.com/roster', data: 'https://example.com/data' };
  store.spreadsheetUrls = () => urls;
  assert.deepStrictEqual(ok('admin.overview', ADMIN).spreadsheets, urls);
});

test('groups without a teacher are left off the class leaderboards', () => {
  const roster = { ...ROSTER, rows: [...ROSTER.rows, [4, 'Casey', 'Nobody', '5', '']] };
  const { ok, env, students } = setup('2026-10-09', roster);
  const casey = students.find((s) => s.studentId === '4');
  env.sessions = [session('cs_1', casey.code, 1500)];
  ok('admin.syncDonations', ADMIN);

  const home = ok('home', {});
  assert.deepStrictEqual(home.classes.map((c) => c.teacher).sort(), ['Mr. Chen', 'Ms. Rivera']);
  assert.deepStrictEqual(home.donations.classes.map((c) => c.teacher).sort(), ['Mr. Chen', 'Ms. Rivera']);
  assert.ok(home.grades.some((g) => g.grade === '5')); // still counted by grade
  assert.strictEqual(home.donations.total, 1500); // and school-wide
});

test('starting a new readathon archives the data, clears last year\'s, and keeps settings', () => {
  const { ok, call, store, env, students, outbox, setContacts } = setup('2026-11-20');
  const [a] = students;
  ok('admin.saveSettings', { ...ADMIN, settings: { schoolGoalMinutes: 5000, editsLocked: true } });
  ok('admin.saveSettings', { ...ADMIN, settings: { editsLocked: false } });
  ok('student.setMinutes', { token: a.token, date: '2026-10-06', minutes: 30 });
  ok('student.addBook', { token: a.token, title: 'Frog and Toad', status: 'finished' });
  setContacts(a.studentId, [{ email: 'mom@example.com', weeklyUpdates: true }]);
  ok('admin.saveSettings', { ...ADMIN, settings: { editsLocked: true } });
  env.sessions = [session('cs_1', a.code, 2500)];
  ok('admin.syncDonations', ADMIN);

  // The preview counts what will go, and changes nothing.
  assert.deepStrictEqual(ok('admin.overview', ADMIN).newReadathon, { state: 'available', endDate: '2026-10-15' });
  const p = ok('admin.previewNewReadathon', ADMIN);
  assert.deepStrictEqual(p.counts, { Students: 3, Minutes: 1, Books: 1, Contacts: 1, Donations: 1 });
  assert.strictEqual(p.title, 'Bishop Readathon');
  assert.strictEqual(p.archiveName, 'Bishop Readathon data (archived 2026-11-20)');
  assert.strictEqual(p.canArchive, true);
  assert.strictEqual(store.archives.length, 0);

  // Organizers only, and only with the title typed.
  assert.strictEqual(call('admin.startNewReadathon', { idToken: 'stranger', confirm: 'Bishop Readathon' }).status, 403);
  assert.match(call('admin.startNewReadathon', { ...ADMIN, confirm: 'yes' }).error, /Type the readathon title/);
  assert.strictEqual(store.db.tables.Minutes.rows.length, 1);

  const r = ok('admin.startNewReadathon', { ...ADMIN, confirm: '  bishop readathon ' });
  assert.strictEqual(r.archive.name, 'Bishop Readathon data (archived 2026-11-20)');
  assert.deepStrictEqual(r.cleared, p.counts);
  // The archive is a full copy taken before clearing.
  assert.strictEqual(store.archives[0].db.tables.Minutes.rows.length, 1);
  assert.strictEqual(store.archives[0].db.tables.Students.rows.length, 3);
  ['Students', 'Minutes', 'Books', 'Contacts', 'Donations'].forEach((t) => {
    assert.strictEqual(store.db.tables[t].rows.length, 0, t);
    assert.ok(store.db.tables[t].headers.length, t); // headers stay
  });
  // Old links stop working; settings stay, except the dates and the lock.
  assert.strictEqual(call('student.get', { token: a.token }).status, 404);
  assert.strictEqual(call('donation.get', { code: a.code }).status, 404);
  const o = ok('admin.overview', ADMIN);
  assert.deepStrictEqual([o.settings.startDate, o.settings.endDate, o.settings.editsLocked, o.settings.schoolGoalMinutes], ['', '', false, 5000]);
  // Everything is clear: ready for a new readathon, and the reset won't run again.
  assert.deepStrictEqual(o.newReadathon, { state: 'ready', endDate: '' });
  const again = call('admin.startNewReadathon', { ...ADMIN, confirm: 'Bishop Readathon' });
  assert.deepStrictEqual([again.status, /already clear/.test(again.error)], [409, true]);
  assert.strictEqual(store.archives.length, 1);
  assert.ok(o.students.every((x) => !x.token && !x.minutes && !x.contacts.length));
  assert.strictEqual(o.donations.total, 0);
  // Donations count from today: this school year's earlier ones don't come back.
  assert.deepStrictEqual([o.donations.since, o.donations.sinceReset], ['2026-11-20', true]);
  assert.strictEqual(ok('admin.syncDonations', ADMIN).total, 0);
  env.sessions.push(session('cs_2', null, 1000, { created: Date.parse('2026-11-20T15:00:00Z') / 1000 }));
  assert.strictEqual(ok('admin.syncDonations', ADMIN).total, 1000);
  // Next September the school year takes over again.
  ok('admin.saveSettings', { ...ADMIN, settings: { startDate: '2027-10-04', endDate: '2027-10-15' } });
  assert.deepStrictEqual([ok('admin.overview', ADMIN).donations.since, ok('admin.overview', ADMIN).donations.sinceReset], ['2027-09-01', false]);
  // A sync then gives everyone new links.
  ok('admin.syncRoster', ADMIN);
  assert.ok(ok('admin.overview', ADMIN).students.every((x) => x.token && x.token !== a.token));
  assert.strictEqual(outbox.length, 0);
});

test('nothing is cleared if the archive copy fails', () => {
  const { ok, call, store, env, students } = setup();
  ok('student.setMinutes', { token: students[0].token, date: '2026-10-06', minutes: 30 });
  env.today = () => '2026-11-20'; // after the end date
  store.archiveCopy = () => { throw new Error('Drive is full'); };
  const r = call('admin.startNewReadathon', { ...ADMIN, confirm: 'Bishop Readathon' });
  assert.match(r.error, /nothing was cleared: Drive is full/);
  assert.strictEqual(store.db.tables.Minutes.rows.length, 1);
  assert.strictEqual(store.db.tables.Students.rows.length, 3);
  ok('student.get', { token: students[0].token });
});

test('a new readathon can start only after the end date, and only with data to clear', () => {
  const { ok, call, store, env } = setup(); // today 2026-10-09, readathon Oct 5-15
  const status = () => ok('admin.overview', ADMIN).newReadathon;
  const start = () => call('admin.startNewReadathon', { ...ADMIN, confirm: 'Bishop Readathon' });
  // Under way, and on the last day: not yet.
  assert.deepStrictEqual(status(), { state: 'notEnded', endDate: '2026-10-15' });
  env.today = () => '2026-10-15';
  assert.strictEqual(status().state, 'notEnded');
  let r = start();
  assert.deepStrictEqual([r.status, /hasn't ended yet/.test(r.error)], [409, true]);
  assert.strictEqual(ok('admin.previewNewReadathon', ADMIN).status.state, 'notEnded');
  // No end date: refused, whatever the day.
  ok('admin.saveSettings', { ...ADMIN, settings: { endDate: '' } });
  assert.deepStrictEqual(status(), { state: 'noEndDate', endDate: '' });
  r = start();
  assert.deepStrictEqual([r.status, /no end date/.test(r.error)], [409, true]);
  // The day after the end date: allowed.
  ok('admin.saveSettings', { ...ADMIN, settings: { endDate: '2026-10-15' } });
  env.today = () => '2026-10-16';
  assert.strictEqual(status().state, 'available');
  ok('admin.startNewReadathon', { ...ADMIN, confirm: 'Bishop Readathon' });
  assert.strictEqual(status().state, 'ready');
  // A new roster sync fills the records again; without dates it waits for an end date.
  ok('admin.syncRoster', ADMIN);
  assert.strictEqual(status().state, 'noEndDate');
  assert.strictEqual(store.archives.length, 1);
});
