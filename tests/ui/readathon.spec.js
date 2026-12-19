// End-to-end flows against the dev server (fresh in-memory data, today = 2026-10-09).
const { test, expect } = require('@playwright/test');

// Tiny 2x3 PNG so cover images "load" without hitting Open Library
// (the app ignores 1x1 images, which Open Library returns for missing covers).
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGMQ1vQGIgYUCgAf/gMrQrmzIAAAAABJRU5ErkJggg==', 'base64');

async function stubOpenLibrary(page) {
  await page.route('https://openlibrary.org/search.json**', (route) => route.fulfill({
    json: { docs: [{ title: 'Charlotte\'s Web', author_name: ['E. B. White'], cover_i: 8228691, isbn: ['9780064400558'] }] },
  }));
  await page.route('https://covers.openlibrary.org/**', (route) => route.fulfill({ body: PIXEL, contentType: 'image/png' }));
}

async function students(request) {
  const res = await request.post('/api', { data: { action: 'admin.overview', idToken: 'dev:organizer@example.com' } });
  return (await res.json()).data.students;
}

test.beforeEach(async ({ page }) => {
  await stubOpenLibrary(page);
});

test('student logs minutes, picks a book, and hides things from the donation page', async ({ page, request }) => {
  // The dev seed gives every other student demo minutes; use one without any.
  const s = (await students(request))[1];
  await page.goto('/s/' + s.token);
  await expect(page.getByRole('heading', { name: `Hi, ${s.firstName}!` })).toBeVisible();

  await page.getByLabel('Minutes read today').fill('25');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#today-status')).toHaveText('Saved ✓');
  await page.getByRole('button', { name: '+10' }).click();
  await expect(page.locator('#today-status')).toHaveText('Saved ✓');
  await expect(page.getByLabel('Minutes read on Thu, Oct 8')).toBeVisible();
  await page.getByLabel('Minutes read on Thu, Oct 8').fill('15');
  await page.getByLabel('Minutes read on Thu, Oct 8').press('Tab');
  await expect(page.locator('[data-bind=totalMinutes]')).toHaveText('50');
  await expect(page.getByLabel('Minutes read on Fri, Oct 9')).toHaveValue('35');

  await page.getByRole('button', { name: 'Add my book' }).click();
  await page.locator('#current-title').fill('charlotte');
  await page.getByRole('button', { name: /Charlotte's Web/ }).click();
  await expect(page.locator('#current-author')).toHaveValue('E. B. White');
  await page.getByRole('button', { name: 'Save book' }).click();
  await expect(page.locator('#current-book .title')).toHaveText("Charlotte's Web");
  await expect(page.locator('#current-book img.cover')).toBeVisible();

  await page.getByRole('button', { name: /I finished it/ }).click();
  await expect(page.locator('#finished-books .title')).toHaveText("Charlotte's Web");

  await page.getByLabel('My reading goal (minutes)').fill('300');
  await page.getByLabel('My reading goal (minutes)').press('Tab');
  await expect(page.locator('#prefs-status')).toHaveText('Saved ✓');

  // Donation page shows everything by default.
  const donate = await page.context().newPage();
  await stubOpenLibrary(donate);
  await donate.goto('/d/' + s.code);
  await expect(donate.getByRole('heading', { name: `Support ${s.firstName} ${s.lastName[0]}.'s reading!` })).toBeVisible();
  await expect(donate.locator('.stat').first()).toContainText('50');
  await expect(donate.locator('#shelf .title')).toHaveText("Charlotte's Web");
  await expect(donate.locator('#shelf img.cover')).toBeVisible();
  await expect(donate.locator('#goal-card')).toContainText('300 minutes');
  await expect(donate.locator('#donate-link')).toHaveText(`Donate in honor of ${s.firstName}`);
  await expect(donate.locator('#donate-link')).toHaveAttribute('href',
    `https://donate.stripe.com/test_00wbJ2ebP3zB8pObgZcjS00?client_reference_id=${s.code}`);
  await expect(donate.locator('.hero #donate-link')).toBeVisible(); // the call to action is in the banner
  await expect(donate.locator('#donate-card')).toBeHidden(); // that card is only for the embedded form
  // ...and again after the bookshelf, for donors who scroll.
  await expect(donate.locator('#donate-again-link')).toHaveText(`Donate in honor of ${s.firstName}`);
  await expect(donate.locator('#donate-again-link')).toHaveAttribute('href',
    `https://donate.stripe.com/test_00wbJ2ebP3zB8pObgZcjS00?client_reference_id=${s.code}`);

  // Hide the reading list and minutes, then check the donation page again.
  await page.getByLabel('Show my reading list').uncheck();
  await expect(page.locator('#prefs-status')).toHaveText('Saved ✓');
  await page.getByLabel("Show how many minutes I've read").uncheck();
  await expect(page.locator('#prefs-status')).toHaveText('Saved ✓');
  await donate.reload();
  await expect(donate.locator('#donate-link')).toBeVisible();
  await expect(donate.locator('#reading')).toBeHidden();
  await expect(donate.locator('#donate-again')).toBeHidden(); // no books, no second button
  await expect(donate.locator('#goal-card')).toBeHidden();
  await expect(donate.locator('.stat')).toHaveCount(1); // class minutes only
});

test('the student page hides the class minutes until the class has read', async ({ page, request }) => {
  const s = (await students(request))[0];
  await page.goto('/s/' + s.token);
  await expect(page.locator('#class-stat')).toBeVisible(); // the dev seed gives every class some minutes

  // A class with no minutes yet (faked: every seeded class has some).
  await page.route('**/api', async (route) => {
    const res = await route.fetch();
    const out = await res.json();
    if (route.request().postDataJSON().action === 'student.get') out.data.classMinutes = 0;
    return route.fulfill({ response: res, json: out });
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: `Hi, ${s.firstName}!` })).toBeVisible();
  await expect(page.locator('#class-stat')).toBeHidden();
});

test('the donation page hides the class minutes until the class has read', async ({ page, request }) => {
  const s = (await students(request))[0];
  await page.goto('/d/' + s.code);
  await expect(page.locator('.stat .label', { hasText: 'minutes read by' })).toHaveCount(1);

  await page.route('**/api', async (route) => {
    const res = await route.fetch();
    const out = await res.json();
    if (route.request().postDataJSON().action === 'donation.get') out.data.classMinutes = 0;
    return route.fulfill({ response: res, json: out });
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: `Support ${s.firstName} ${s.lastName[0]}.'s reading!` })).toBeVisible();
  await expect(page.locator('.stat .label', { hasText: 'minutes read by' })).toHaveCount(0);
  await expect(page.locator('.stat .label', { hasText: 'minutes read' })).not.toHaveCount(0); // the rest still show
});

test('organizer sorts students by grade and teacher, and the slips print in that order', async ({ page }) => {
  await page.addInitScript(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
  await page.goto('/admin');
  await page.getByLabel('Email', { exact: true }).fill('organizer@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('tab', { name: 'Students & links' }).click();
  await expect(page.locator('#student-rows tr').first()).toBeVisible();

  const rows = () => page.locator('#student-rows tr').evaluateAll((trs) =>
    trs.map((tr) => ({ name: tr.children[0].textContent, grade: tr.children[1].textContent, teacher: tr.children[2].textContent })));
  const rank = (g) => (g === 'K' ? 0 : Number(g));

  await page.getByLabel('Sort students').selectOption({ label: 'Sort by teacher' });
  let list = await rows();
  for (let i = 1; i < list.length; i++) expect(list[i - 1].teacher.localeCompare(list[i].teacher)).toBeLessThanOrEqual(0);

  await page.getByLabel('Sort students').selectOption({ label: 'Sort by grade, then teacher' });
  list = await rows();
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    expect(rank(a.grade) < rank(b.grade) || (a.grade === b.grade && a.teacher.localeCompare(b.teacher) <= 0)).toBe(true);
  }
  expect(list[0].grade).toBe('K');
  // Grade 3 has two classes: Mr. Chen's comes before Ms. Tanaka's.
  const third = list.filter((r) => r.grade === '3').map((r) => r.teacher);
  expect(third.indexOf('Ms. Tanaka')).toBeGreaterThan(third.lastIndexOf('Mr. Chen'));
  // The class menu is in grade order too.
  await expect(page.locator('#student-class option').nth(1)).toHaveText('K · Ms. Rivera');

  // The slips follow the table's order.
  await page.getByRole('button', { name: 'Print link slips' }).click();
  expect(await page.evaluate(() => window.__printed)).toBe(1);
  expect(await page.locator('.slip .slip-name').allTextContents()).toEqual(list.map((r) => r.name));

  // The choice is remembered.
  await page.reload();
  await page.getByRole('tab', { name: 'Students & links' }).click();
  await expect(page.getByLabel('Sort students')).toHaveValue('class');
});

test('organizer hides students without a teacher from the table, slips and CSV', async ({ page }) => {
  await page.addInitScript(() => { window.print = () => {}; });
  await page.goto('/admin');
  await page.getByLabel('Email', { exact: true }).fill('organizer@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The Overview class table always leaves out teacherless rows (the seed roster has one).
  await expect(page.locator('#class-rows tr').first()).toBeVisible();
  const classTeachers = await page.locator('#class-rows tr td:nth-child(2)').allTextContents();
  expect(classTeachers.length).toBeGreaterThan(0);
  expect(classTeachers.every((t) => t.trim())).toBe(true);

  await page.getByRole('tab', { name: 'Students & links' }).click();
  await expect(page.locator('#student-rows tr').first()).toBeVisible();

  const teachers = () => page.locator('#student-rows tr td:nth-child(3)').allTextContents();
  const all = (await teachers()).length;
  expect((await teachers()).filter((t) => !t.trim()).length).toBeGreaterThan(0);

  await page.getByLabel('Hide students without a teacher').check();
  const shown = await teachers();
  expect(shown.every((t) => t.trim())).toBe(true);
  expect(shown.length).toBeLessThan(all);

  // The slips follow the filter.
  await page.getByRole('button', { name: 'Print link slips' }).click();
  await expect(page.locator('.slip')).toHaveCount(shown.length);

  // The choice is remembered.
  await page.reload();
  await page.getByRole('tab', { name: 'Students & links' }).click();
  await expect(page.getByLabel('Hide students without a teacher')).toBeChecked();
  await expect(page.locator('#student-rows tr')).toHaveCount(shown.length);
});

test('bad links show a friendly error', async ({ page }) => {
  await page.goto('/s/notARealTokenAtAll1234');
  await expect(page.getByRole('alert')).toContainText('could not find');
  await page.goto('/d/NOPE99');
  await expect(page.getByRole('alert')).toContainText('could not find');
});

test('organizer signs in, sees the donation link status, and can only use a PTO reply-to', async ({ page, request }) => {
  const s = (await students(request))[2];
  await page.goto('/admin');
  // The dev server stands in for Google: only DEV_ADMINS count as spreadsheet editors.
  await page.getByLabel('Email', { exact: true }).fill('parent@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#login-status')).toContainText("doesn't have edit access");
  await page.getByLabel('Email', { exact: true }).fill('organizer@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#overview-stats')).toContainText('total minutes');
  await expect(page.locator('#who')).toHaveText('organizer@example.com');

  // The session survives a reload (sessionStorage) and ends on sign out.
  await page.reload();
  await expect(page.locator('#overview-stats')).toContainText('total minutes');

  await page.getByRole('tab', { name: 'Students & links' }).click();
  await page.getByPlaceholder(/Search by name/).fill(s.code);
  await expect(page.locator('#student-rows tr')).toHaveCount(1);

  // Donate buttons come from Script Properties; the dev server uses the test-mode link.
  await expect(page.locator('#donation-link-status')).toContainText('test-mode link');

  // Replies can only go to the PTO's own domain.
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByLabel(/Reply-to address/).fill('someone@gmail.com');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#settings-status')).toHaveText('The reply-to address must be an @bishopschoolpto.com email address.');
  await page.getByLabel(/Reply-to address/).fill('readathon@bishopschoolpto.com');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#settings-status')).toHaveText('Saved ✓');
  await expect(page.getByLabel(/Site URL/)).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Organizer sign in' })).toBeVisible();
});

test('home page shows school totals', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Bishop Readathon' })).toBeVisible();
  await expect(page.getByText('minutes read school-wide')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Class leaderboard' })).toBeVisible();
});

test('signage view: one full screen that pages through a long leaderboard', async ({ page }) => {
  await page.clock.install();
  // A school with 25 classes, to need two pages.
  await page.route('**/api', async (route) => {
    const j = await (await route.fetch()).json();
    j.data.classes = Array.from({ length: 25 }, (_, i) => ({ teacher: 'Teacher ' + (i + 1), grade: '3', minutes: 1000 - i }));
    route.fulfill({ json: j });
  });
  for (const [width, height] of [[1920, 1080], [1280, 720], [1024, 768], [1080, 1920]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/?display');
    await expect(page.locator('.sg-big')).toBeVisible();
    await expect(page.locator('.site-header')).toHaveCount(0); // no links to click on a TV
    await expect(page.locator('.sg-phase')).toHaveText('Day 6 of 15 · 9 days to go');
    const fits = await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('.sg-panel')].every((e) => e.scrollHeight <= e.clientHeight + 1));
    expect(fits, `fits ${width}x${height}`).toBe(true);
  }
  await expect(page.locator('.sg-row')).toHaveCount(20);
  await expect(page.locator('.sg-row').first()).toContainText('Teacher 1');
  await page.clock.runFor(13000);
  await expect(page.locator('.sg-row')).toHaveCount(5);
  await expect(page.locator('.sg-row').first()).toContainText('21');
  // The normal home page is unchanged.
  await page.goto('/');
  await expect(page.locator('.site-header')).toBeVisible();
  await expect(page.locator('.sg')).toHaveCount(0);
});

test('family emails come from the roster: shown read-only, organizers send the links, and weekly updates can be stopped', async ({ page, request }) => {
  const s = (await students(request))[3]; // the dev roster gives this student two family emails
  await page.goto('/s/' + s.token);
  // The student page lists them without any way to change them.
  await expect(page.locator('#contact-list li')).toHaveText(['mom@example.com · weekly updates', 'dad@example.com']);
  await expect(page.getByRole('button', { name: 'Save emails' })).toHaveCount(0);
  await expect(page.locator('input[type=email]')).toHaveCount(0);

  const outbox = async () => (await (await request.get('/dev/outbox')).json()).filter((m) => m.body.includes(s.token));
  const before = (await outbox()).length;

  // Organizer sees the emails and sends the links, after a preview of what goes out.
  await page.goto('/admin');
  await page.getByLabel('Email', { exact: true }).fill('organizer@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('tab', { name: 'Students & links' }).click();
  await expect(page.locator('[data-panel=students] .quota')).toContainText('Emails left today:');
  await page.getByPlaceholder(/Search by name/).fill('mom@example.com');
  await expect(page.locator('#student-rows > tr')).toHaveCount(1);
  await page.getByRole('button', { name: 'Emails (2)' }).click();
  const list = page.locator('.contacts-editor');
  await expect(list).toContainText('edit the roster spreadsheet');
  await expect(list.locator('li')).toHaveText([/^mom@example\.com links not sent yet · weekly updates on$/, /^dad@example\.com links not sent yet · weekly updates off$/]);
  await expect(list.locator('input')).toHaveCount(0);
  // Loading the preview shows a spinner on the button.
  let releasePreview;
  const previewGate = new Promise((r) => { releasePreview = r; });
  await page.route('**/api', async (route) => {
    if ((route.request().postData() || '').includes('admin.previewEmails')) await previewGate;
    route.fallback();
  });
  await page.getByRole('button', { name: 'Resend links to all' }).click();
  const resendBtn = page.locator('[data-act=resend]');
  await expect(resendBtn).toHaveAttribute('aria-busy', 'true');
  await expect(resendBtn).toBeDisabled();
  await expect(resendBtn.locator('.spinner')).toBeVisible();
  // The window opens at once with a loading spinner; only Cancel shows until the preview arrives.
  const preview = page.getByRole('dialog', { name: 'Preview link emails' });
  await expect(preview).toBeVisible();
  await expect(preview.getByText('Loading the preview…')).toBeVisible();
  await expect(preview.locator('.ep-wait .spinner')).toBeVisible();
  await expect(preview.getByRole('button', { name: 'Send all emails now' })).toBeHidden();
  await expect(preview.getByRole('button', { name: 'Cancel' })).toBeVisible();
  releasePreview();
  await page.unroute('**/api');
  await expect(preview.getByText('Loading the preview…')).toBeHidden();
  await expect(preview.getByRole('button', { name: 'Send all emails now' })).toBeVisible();
  await expect(resendBtn).not.toHaveAttribute('aria-busy', 'true');
  await expect(preview.locator('#ep-summary')).toHaveText('2 email(s) to the families of 1 student(s).');
  await expect(preview.locator('#ep-quota')).toHaveText(/^Emails left today: [\d,]+\.$/);
  await expect(preview.locator('#ep-pick option')).toHaveText(['dad@example.com', 'mom@example.com']);
  await expect(preview.locator('#ep-subject')).toContainText('links');
  await expect(preview.frameLocator('#ep-frame').locator('body')).toContainText('/s/' + s.token);
  await preview.getByLabel('Preview the email for').selectOption('dad@example.com');
  await expect(preview.getByLabel('Preview the email for')).toHaveValue('dad@example.com');
  // Cancel sends nothing.
  await preview.getByRole('button', { name: 'Cancel' }).click();
  await expect(preview).toBeHidden();
  expect((await outbox()).length).toBe(before);
  await page.getByRole('button', { name: 'Resend links to all' }).click();
  // A test goes to the address given (the organizer's, by default), marked as a test, and records nothing.
  await expect(preview.getByLabel('Send this email as a test to')).toHaveValue('organizer@example.com');
  await preview.getByLabel('Send this email as a test to').fill('me@example.com');
  await preview.getByRole('button', { name: 'Send test' }).click();
  await expect(preview.locator('#ep-test-status')).toHaveText('Test sent to me@example.com ✓');
  let test = (await outbox()).at(-1);
  expect(test.to).toBe('me@example.com');
  expect(test.subject).toMatch(/^\[Test\] /);
  expect(test.body).toContain('this is the email dad@example.com would get');
  // Enter in the address box sends another test instead of closing the window.
  await preview.getByLabel('Send this email as a test to').press('Enter');
  await expect(preview).toBeVisible();
  await expect.poll(async () => (await outbox()).length).toBe(before + 2);
  // The real email to just the address picked.
  await preview.getByLabel('Preview the email for').selectOption('mom@example.com');
  await preview.getByRole('button', { name: 'Send only to this address' }).click();
  await expect(preview.locator('#ep-one-status')).toHaveText('Sent to mom@example.com ✓');
  await expect(preview).toBeVisible();
  let sent = (await outbox()).at(-1);
  expect([sent.to, sent.subject]).toEqual(['mom@example.com', expect.stringMatching(/links$/)]);
  expect((await outbox()).length).toBe(before + 3);
  await preview.getByRole('button', { name: 'Send all emails now' }).click();
  await expect(preview).toBeHidden();
  await expect(page.locator('.contacts-editor .status')).toHaveText('2 email(s) sent.');
  expect((await outbox()).length).toBe(before + 5);

  // Bulk sends live under Settings, and only inside the preview.
  await expect(page.getByRole('button', { name: /Email links to families|Send this week/ })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByRole('link', { name: 'Open roster spreadsheet ↗' })).toHaveAttribute('href', 'https://example.com/roster-sheet');
  await expect(page.getByRole('link', { name: 'Open data spreadsheet ↗' })).toHaveAttribute('href', 'https://example.com/data-sheet');
  // Everyone with an address already has their links: the preview shows a sample, and sending is off.
  await page.getByRole('button', { name: 'Preview link emails' }).click();
  await expect(preview.locator('#ep-summary')).toHaveText('Nobody is due one right now. Showing a sample for families on file.');
  await expect(preview.locator('#ep-subject')).toContainText('links');
  await expect(preview.getByRole('button', { name: 'Send all emails now' })).toBeDisabled();
  await preview.getByRole('button', { name: 'Cancel' }).click();

  // The weekly update's unsubscribe link (dev seed: the readathon is under way).
  await page.getByRole('button', { name: "Preview this week's updates" }).click();
  const weekly = page.getByRole('dialog', { name: "Preview this week's updates" });
  await expect(weekly.locator('#ep-summary')).toHaveText(/^\d+ email\(s\) to the families of \d+ student\(s\)\.$/);
  await expect(weekly.frameLocator('#ep-frame').locator('body')).toContainText('Unsubscribe');
  await weekly.getByRole('button', { name: 'Send all emails now' }).click();
  await expect(page.locator('#weekly-status')).toContainText('email(s) sent');
  const mail = (await outbox()).find((m) => m.to === 'mom@example.com' && /this week/.test(m.subject));
  const link = /(\/unsubscribe\.html\?k=\w+)/.exec(mail.body)[1];
  await page.goto(link);
  await page.getByRole('button', { name: 'Stop weekly updates' }).click();
  await expect(page.locator('#status')).toContainText("mom@example.com won't get weekly updates");
  await page.goto('/s/' + s.token);
  await expect(page.locator('#contact-list li')).toHaveText(['mom@example.com', 'dad@example.com']);
});

test('money raised: school totals by grade and class, and per student only when the student opts in', async ({ page, request }) => {
  // Dev server's fake Stripe: $25 for the first student, a fully refunded gift, one unattributed $20...
  const s = (await students(request))[0];
  await page.goto('/');
  await expect(page.locator('.stat').filter({ hasText: 'raised for the PTO' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Raised by grade' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Raised by class' })).toBeVisible();
  await expect(page.locator('tr', { hasText: s.teacher }).last()).toContainText('$');

  // An organizer hides the by-class breakdown; the school total and by-grade table stay.
  const save = (settings) => request.post('/api', { data: { action: 'admin.saveSettings', idToken: 'dev:organizer@example.com', settings } });
  await save({ showRaisedByClass: false });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Raised by grade' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Raised by class' })).toHaveCount(0);
  await expect(page.locator('.stat').filter({ hasText: 'raised for the PTO' })).toBeVisible();
  // Both hidden: no breakdown section at all, but the total still shows.
  await save({ showRaisedByGrade: false });
  await page.reload();
  await expect(page.getByRole('heading', { name: /^Raised/ })).toHaveCount(0);
  await expect(page.locator('.stat').filter({ hasText: 'raised for the PTO' })).toBeVisible();
  await save({ showRaisedByGrade: true, showRaisedByClass: true });

  await page.goto('/d/' + s.code);
  await expect(page.locator('#donate-link')).toHaveAttribute('href', /donate\.stripe\.com\/.*client_reference_id=/);
  await expect(page.getByText(/raised for/)).toHaveCount(0); // off by default

  await page.goto('/s/' + s.token);
  await expect(page.locator('#raised-stat')).toContainText('$25');
  await page.getByLabel('Show how much money has been raised for me').check();
  await expect(page.locator('#prefs-status')).toHaveText('Saved ✓');
  await page.goto('/d/' + s.code);
  await expect(page.locator('.stat').first()).toContainText('$25');
  await expect(page.locator('.stat').first()).toContainText(`raised for ${s.firstName}'s readathon`);

  // Organizers can hide totals from the site.
  await page.goto('/admin');
  await page.getByLabel('Email', { exact: true }).fill('organizer@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#donation-status')).toContainText('Last synced');
  await expect(page.locator('#donation-status')).toContainText(/Counting donations made since September 1, \d{4}, the start of this readathon's school year\./);
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByLabel(/Show money raised on the site/).uncheck();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#settings-status')).toHaveText('Saved ✓');
  await page.goto('/');
  await expect(page.getByText('minutes read school-wide')).toBeVisible();
  await expect(page.getByText(/raised/i)).toHaveCount(0);
  await page.goto('/d/' + s.code);
  await expect(page.locator('#donate-link')).toBeVisible();
  await expect(page.getByText(/raised for/)).toHaveCount(0);
});

test('a donation page with no minutes or books yet shows neither section', async ({ page, request }) => {
  const s = (await students(request))[5]; // odd index: no demo minutes
  await page.goto('/d/' + s.code);
  await expect(page.locator('#donate-link')).toBeVisible();
  await expect(page.getByText('minutes read', { exact: true })).toHaveCount(0);
  await expect(page.getByText('books finished')).toHaveCount(0);
  await expect(page.locator('#reading')).toBeHidden();
  await expect(page.locator('#donate-again')).toBeHidden();
  await expect(page.locator('.stat')).toHaveCount(1); // the class's minutes
});


const WORKER = 'https://checkout.example.workers.dev';

// The Worker's donation-page cache, faked: /donation answers from the dev server's API
// (or fails with `status`), and /donation/refresh calls are recorded.
async function stubDonationCache(page, { status = 200 } = {}) {
  const seen = { reads: [], refreshes: [] };
  await page.route(WORKER + '/donation**', async (route) => {
    const req = route.request();
    if (new URL(req.url()).pathname === '/donation/refresh') {
      seen.refreshes.push(JSON.parse(req.postData()).code);
      return route.fulfill({ status: 202, json: { ok: true } });
    }
    const code = new URL(req.url()).searchParams.get('c');
    seen.reads.push(code);
    if (status !== 200) return route.fulfill({ status, json: { error: 'Something went wrong. Please try again.' } });
    const res = await page.request.post('/api', { data: { action: 'donation.get', code } });
    const out = await res.json();
    return out.ok ? route.fulfill({ json: out.data }) : route.fulfill({ status: out.status, json: { error: out.error } });
  });
  return seen;
}

async function useWorker(page) {
  await page.route('**/config.js', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: 'window.READATHON_CONFIG = ' + JSON.stringify({ apiUrl: '/api', checkoutApiUrl: WORKER }) + ';',
  }));
}

test('donation pages load through the Worker cache, and fall back to Apps Script', async ({ page, request }) => {
  const s = (await students(request))[0];
  await useWorker(page);
  let seen = await stubDonationCache(page);
  const apiCalls = [];
  page.on('request', (r) => { if (r.url().endsWith('/api')) apiCalls.push(r.postDataJSON().action); });

  await page.goto('/d/' + s.code);
  await expect(page.getByRole('heading', { name: new RegExp(`Support ${s.firstName}`) })).toBeVisible();
  expect(seen.reads).toEqual([s.code]);
  expect(apiCalls).toEqual([]); // the Worker answered

  // Unknown code: Apps Script has the last word (an older Worker without /donation answers 404 too).
  await page.goto('/d/NOPE99');
  await expect(page.getByRole('alert')).toContainText('could not find');
  expect(apiCalls).toEqual(['donation.get']);
  apiCalls.length = 0;

  // Worker down: the page still loads, from Apps Script.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await stubOpenLibrary(page);
  await useWorker(page);
  seen = await stubDonationCache(page, { status: 500 });
  await page.goto('/d/' + s.code);
  await expect(page.getByRole('heading', { name: new RegExp(`Support ${s.firstName}`) })).toBeVisible();
  expect(seen.reads).toEqual([s.code]);
  expect(apiCalls).toEqual(['donation.get']);
});

test('student saves refresh their donation page in the Worker cache', async ({ page, request }) => {
  const s = (await students(request))[1];
  await useWorker(page);
  const seen = await stubDonationCache(page);
  await page.goto('/s/' + s.token);
  await page.getByLabel('Minutes read today').fill('25');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#today-status')).toHaveText('Saved ✓');
  await page.getByLabel('My reading goal (minutes)').fill('120');
  await page.getByLabel('My reading goal (minutes)').press('Tab');
  await expect(page.locator('#prefs-status')).toHaveText('Saved ✓');
  await expect.poll(() => seen.refreshes).toEqual([s.code, s.code]);
});

// Embedded donation form (the default once configured), with the Worker, Turnstile and Stripe.js faked.
async function stubEmbeddedCheckout(page, { configured = true, sessionStatus = 'complete', createError = null } = {}) {
  const seen = { created: [], statusChecks: [] };
  await page.route('**/config.js', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: 'window.READATHON_CONFIG = ' + JSON.stringify(configured
      ? { apiUrl: '/api', checkoutApiUrl: WORKER, stripePublishableKey: 'pk_test_x', turnstileSiteKey: '1x00000000000000000000AA' }
      : { apiUrl: '/api' }) + ';',
  }));
  await page.route('https://challenges.cloudflare.com/turnstile/**', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: `window.turnstile = {
      render: function (el, opts) { window.__turnstileOpts = opts; setTimeout(function () { opts.callback('ts-token'); }, 0); return 'w1'; },
      reset: function () { window.__turnstileResets = (window.__turnstileResets || 0) + 1; },
      remove: function () {},
    };`,
  }));
  await page.route('https://js.stripe.com/**', (route) => route.fulfill({
    contentType: 'text/javascript',
    // Like the real Stripe.js: resolves at once, asks for the client secret once mounted.
    body: `window.Stripe = function (pk) {
      return { createEmbeddedCheckoutPage: function (opts) {
        window.__completeCheckout = opts.onComplete;
        var el = null;
        return Promise.resolve({
          mount: function (sel) {
            el = document.querySelector(sel);
            var frame = document.createElement('iframe');
            frame.srcdoc = '<p>Stripe placeholder</p>';
            el.appendChild(frame);
            opts.fetchClientSecret().then(function (secret) {
              var p = document.createElement('p');
              p.textContent = 'Stripe form for ' + secret + ' with ' + pk;
              el.prepend(p);
            }, function () { /* Stripe would show an error inside its frame */ });
          },
          destroy: function () { if (el) el.innerHTML = ''; window.__destroyed = true; },
        });
      } };
    };`,
  }));
  await page.route(WORKER + '/**', async (route) => {
    const req = route.request();
    if (req.url().includes('/checkout-session')) {
      seen.created.push(req.postDataJSON());
      return createError
        ? route.fulfill({ status: 403, json: { error: createError } })
        : route.fulfill({ json: { clientSecret: 'cs_test_1_secret_x' } });
    }
    seen.statusChecks.push(new URL(req.url()).searchParams.get('session_id'));
    return route.fulfill({ json: { status: sessionStatus, paymentStatus: 'paid' } });
  });
  await stubDonationCache(page); // after the route above: Playwright tries the newest route first
  return seen;
}

test('embedded donation form: the default with a configured Worker, unless ?checkout=link', async ({ page, request }) => {
  const s = (await students(request))[0];
  let seen = await stubEmbeddedCheckout(page);

  // ?checkout=link: the usual Payment Link button, in the banner.
  await page.goto('/d/' + s.code + '?checkout=link');
  await expect(page.locator('.hero #donate-link')).toBeVisible();
  await expect(page.locator('#donate-card')).toBeHidden();
  expect(seen.created).toEqual([]);

  // By default: Turnstile, then Stripe's form, created for this student with the Turnstile token.
  await page.goto('/d/' + s.code);
  await expect(page.locator('#checkout p')).toHaveText('Stripe form for cs_test_1_secret_x with pk_test_x');
  await expect(page.locator('#donate-link')).toBeHidden();
  expect(seen.created).toEqual([{ code: s.code, turnstileToken: 'ts-token' }]);
  expect(await page.evaluate(() => window.__turnstileOpts.action)).toBe('donate');

  // Back from Stripe: thank you, and the session id is dropped from the address bar.
  await page.goto('/donate.html?c=' + s.code + '&checkout=embedded&session_id=cs_test_abc');
  await expect(page.getByRole('heading', { name: 'Thank you!' })).toBeVisible();
  await expect(page.locator('#donate-card')).toContainText(`in honor of ${s.firstName} was received`);
  await expect(page.locator('#checkout')).toBeEmpty();
  expect(seen.statusChecks).toEqual(['cs_test_abc']);
  expect(new URL(page.url()).searchParams.get('session_id')).toBeNull();

  // Not configured: the Payment Link button.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await stubOpenLibrary(page);
  seen = await stubEmbeddedCheckout(page, { configured: false });
  await page.goto('/d/' + s.code);
  await expect(page.locator('#donate-link')).toBeVisible();
  await expect(page.locator('#donate-card')).toBeHidden();
  expect(seen.created).toEqual([]);
});

test('embedded donation form: unfinished payments and Worker errors offer a way to retry', async ({ page, request }) => {
  const s = (await students(request))[0];
  await stubEmbeddedCheckout(page, { sessionStatus: 'open' });
  await page.goto('/donate.html?c=' + s.code + '&checkout=embedded&session_id=cs_test_abc');
  await expect(page.locator('#checkout-msg')).toHaveText(/didn't go through/);
  await expect(page.locator('#checkout p')).toContainText('Stripe form for');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await stubOpenLibrary(page);
  await stubEmbeddedCheckout(page, { createError: 'We could not confirm you are a person.' });
  await page.goto('/d/' + s.code);
  await expect(page.locator('#checkout-msg')).toHaveText('We could not confirm you are a person.');
  await expect(page.locator('#checkout-fallback-link')).toHaveAttribute('href', /donate\.stripe\.com\/.*client_reference_id=/);
  await expect(page.locator('#checkout-skeleton')).toBeHidden(); // no endless placeholder after an error
  await expect(page.locator('#checkout iframe')).toHaveCount(0); // Stripe's frame is removed
  expect(await page.evaluate(() => window.__turnstileResets)).toBeUndefined(); // no automatic retry loop
  await page.getByRole('button', { name: 'Try again' }).click();
  expect(await page.evaluate(() => window.__turnstileResets)).toBe(1);
  await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden();
});

test('embedded donation form: two-column layout, loading placeholder, and finishing on the page', async ({ page, request }) => {
  const s = (await students(request))[0];
  const seen = await stubEmbeddedCheckout(page);
  await page.route(WORKER + '/checkout-session', (route) => {
    seen.created.push(route.request().postDataJSON());
    route.fulfill({ json: { clientSecret: 'cs_test_done123456_secret_x' } });
  });
  let releaseStripe;
  const stripeGate = new Promise((r) => { releaseStripe = r; });
  await page.route('https://js.stripe.com/**', async (route) => {
    await stripeGate; // hold Stripe.js back so the placeholder can be checked
    route.fallback();
  });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto('/d/' + s.code, { waitUntil: 'domcontentloaded' }); // Stripe.js is held

  // Placeholder while Stripe's form loads; the donate card sits to the right of the stats.
  await expect(page.getByRole('heading', { name: `Donate in honor of ${s.firstName}` })).toBeVisible();
  await expect(page.locator('#donate-link')).toBeHidden(); // the card replaces the banner's button
  await expect(page.locator('#donate-again')).toBeHidden();
  await expect(page.locator('#checkout-skeleton')).toBeVisible();
  await expect(page.getByText('Loading the secure payment form…')).toBeVisible();
  await expect(page.locator('#checkout-shell')).toHaveAttribute('aria-busy', 'true');
  const card = await page.locator('#donate-card').boundingBox();
  const stats = await page.locator('#stats').boundingBox();
  expect(card.x).toBeGreaterThan(stats.x + stats.width);
  expect(Math.abs(card.y - stats.y)).toBeLessThan(5);

  releaseStripe();
  await expect(page.locator('#checkout-shell')).toHaveClass(/is-ready/);
  await expect(page.locator('#checkout-skeleton')).toBeHidden();
  await expect(page.locator('#checkout-shell')).toHaveAttribute('aria-busy', 'false');

  // Stripe reports the payment finished: thank-you in place, no page reload.
  await page.evaluate(() => window.__completeCheckout());
  await expect(page.getByRole('heading', { name: 'Thank you!' })).toBeVisible();
  await expect(page.locator('#donate-thanks')).toContainText(`in honor of ${s.firstName} was received`);
  await expect(page.locator('#embedded-donate')).toBeHidden();
  expect(await page.evaluate(() => window.__destroyed)).toBe(true);
  expect(seen.statusChecks).toEqual(['cs_test_done123456']);
  await expect(page.locator('#donate-thanks code')).toHaveText(new URL('/d/' + s.code, page.url()).href);

  // Phones: one column, the donate card first and the stats after it.
  await page.setViewportSize({ width: 400, height: 800 });
  const narrowCard = await page.locator('#donate-card').boundingBox();
  const narrowStats = await page.locator('#stats').boundingBox();
  expect(narrowStats.y).toBeGreaterThan(narrowCard.y + narrowCard.height);
});

test('embedded donation form: starts before the reader\'s data arrives, and is dropped for a bad link', async ({ page, request }) => {
  const s = (await students(request))[0];
  const seen = await stubEmbeddedCheckout(page);
  let releaseData;
  const dataGate = new Promise((r) => { releaseData = r; });
  await page.route(WORKER + '/donation?**', async (route) => {
    await dataGate; // hold the reader's data back
    route.fallback();
  });
  await page.goto('/d/' + s.code, { waitUntil: 'domcontentloaded' });

  // The page is laid out with placeholders, and Stripe's form loads without waiting.
  await expect(page.locator('.hero-pending')).toBeVisible();
  await expect(page.locator('.stat-pending')).toHaveCount(3);
  await expect(page.locator('#checkout p')).toHaveText('Stripe form for cs_test_1_secret_x with pk_test_x');
  expect(seen.created).toEqual([{ code: s.code, turnstileToken: 'ts-token' }]);
  await expect(page.getByRole('heading', { name: 'Donate', exact: true })).toBeVisible();

  // The data fills the page in.
  releaseData();
  await expect(page.getByRole('heading', { name: `Support ${s.firstName} ${s.lastName[0]}.'s reading!` })).toBeVisible();
  await expect(page.getByRole('heading', { name: `Donate in honor of ${s.firstName}` })).toBeVisible();
  await expect(page.locator('.hero-pending')).toBeHidden();
  await expect(page.locator('.stat-pending')).toHaveCount(0);
  await expect(page.locator('#checkout-fallback-link')).toHaveAttribute('href', /donate\.stripe\.com\/.*client_reference_id=/);

  // An unknown code: the usual error, and the form is taken down.
  await page.goto('/d/NOPE99');
  await expect(page.getByRole('alert')).toContainText('could not find');
  await expect(page.locator('#donate-card')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.classList.contains('has-embedded-checkout'))).toBe(false);
});

// Clears the dev data, so it stays the last test in this file.
test('admin tabs have URL fragments: reload stays on the tab, and links open one', async ({ page }) => {
  await page.goto('/admin#settings');
  await page.getByLabel('Email', { exact: true }).fill('organizer@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The fragment survives sign-in and opens that tab.
  await expect(page.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-panel="settings"]')).toBeVisible();
  await expect(page.locator('[data-panel="overview"]')).toBeHidden();

  await page.getByRole('tab', { name: 'Students & links' }).click();
  await expect(page).toHaveURL(/\/admin#students$/);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Students & links' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#student-rows tr').first()).toBeVisible();

  // Changing the fragment switches tabs; an unknown one falls back to Overview.
  await page.evaluate(() => { location.hash = 'overview'; });
  await expect(page.locator('[data-panel="overview"]')).toBeVisible();
  await page.evaluate(() => { location.hash = 'nope'; });
  await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
});

test('organizer starts a new readathon: preview, type the title, archive and clear', async ({ page, request }) => {
  const before = await students(request);
  await page.goto('/admin');
  await page.getByLabel('Email', { exact: true }).fill('organizer@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('tab', { name: 'Settings' }).click();
  const startBtn = page.getByRole('button', { name: 'Start a new readathon…' });
  const state = page.locator('#new-readathon-state');
  // While the readathon is under way (dev: it ends 9 days after DEV_TODAY), it's greyed out with the reason.
  await expect(startBtn).toBeDisabled();
  await expect(state).toHaveText(/^Not available until Monday, October 19, 2026\. The current readathon ends on Sunday, October 18, 2026/);
  await expect(page.locator('.new-readathon')).toHaveClass(/is-disabled/);
  // No end date: also unavailable, with that reason.
  await page.getByLabel('End date').fill('');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(state).toHaveText(/^Not available: the current readathon has no end date\./);
  await expect(startBtn).toBeDisabled();
  // Once the end date has passed, it's available.
  await page.getByLabel('Start date').fill('2026-09-20');
  await page.getByLabel('End date').fill('2026-10-01');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(startBtn).toBeEnabled();
  await expect(state).toBeHidden();
  await expect(page.locator('.new-readathon')).not.toHaveClass(/is-disabled/);

  await startBtn.click();
  const dlg = page.getByRole('dialog', { name: 'Start a new readathon' });
  await expect(dlg.locator('#rd-counts li').first()).toContainText(/\d+ student log links and donation codes/);
  await expect(dlg.locator('#rd-archive')).toHaveText('Bishop Readathon data (archived 2026-10-09)');
  const go = dlg.getByRole('button', { name: 'Archive and clear' });
  await expect(go).toBeDisabled();
  await dlg.getByLabel(/To confirm, type the readathon title/).fill('Bishop');
  await expect(go).toBeDisabled();
  // Cancel clears nothing.
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
  expect((await students(request))[0].token).toBe(before[0].token);

  await page.getByRole('button', { name: 'Start a new readathon…' }).click();
  await expect(dlg.getByLabel(/To confirm/)).toHaveValue('');
  await dlg.getByLabel(/To confirm/).fill('bishop readathon');
  await expect(go).toBeEnabled();
  await dlg.getByLabel(/To confirm/).press('Enter');
  await expect(dlg.locator('#rd-result')).toContainText('Done. The old data is saved in Bishop Readathon data (archived 2026-10-09)');
  await expect(dlg.locator('#rd-result')).toContainText('Click Sync roster');
  await expect(go).toBeHidden();
  await dlg.getByRole('button', { name: 'Close' }).click();
  await expect(dlg).toBeHidden();

  // Everything is clear: greyed out and marked ready.
  await expect(state).toHaveText(/^✓ Ready for a new readathon\. There are no student links, minutes, books, family-email records or donations to clear\./);
  await expect(startBtn).toBeDisabled();
  await expect(page.locator('.new-readathon')).toHaveClass(/is-disabled/);

  // Old links stop working; the settings form shows the cleared dates.
  expect((await students(request)).every((s) => !s.token)).toBe(true);
  await expect(page.locator('#s-start')).toHaveValue('');
  await expect(page.locator('#s-title')).toHaveValue('Bishop Readathon');
  await page.goto('/s/' + before[0].token);
  await expect(page.getByRole('alert')).toBeVisible();
});
