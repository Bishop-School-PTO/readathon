// Digital-signage view of the home page: /?display
// One full screen, no scrolling or clicking, sized for a TV across the room.
// Refreshes itself, keeps the last numbers if the network drops, and keeps the screen awake.
(function () {
  var REFRESH_MS = 5 * 60 * 1000; // new numbers every 5 minutes
  var RELOAD_MS = 6 * 60 * 60 * 1000; // reload the page every 6 hours to pick up site updates
  var PAGE_MS = 12 * 1000; // how long each page of a long leaderboard shows
  var ROWS_PER_COLUMN = 10;

  var app = document.getElementById('app');
  document.body.classList.add('signage');
  var header = document.querySelector('.site-header');
  if (header) header.remove();

  var last = null;
  var lastAt = null;
  var pageTimer = null;
  var page = 0;

  function el(html) {
    var d = document.createElement('div');
    d.innerHTML = html;
    return d.firstElementChild;
  }

  function time(d) { return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }

  function utcDay(d) { var p = d.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
  function dayDiff(a, b) { return Math.round((utcDay(b) - utcDay(a)) / 86400000); }

  /** "Day 5 of 14 · 9 days to go", "Starts Monday, October 5", or "Final results". */
  function phase(s, today) {
    if (!s.startDate || !s.endDate || !today) return '';
    if (today < s.startDate) return 'Starts ' + RA.formatDate(s.startDate, { weekday: 'long', month: 'long', day: 'numeric' });
    if (today > s.endDate) return 'Final results';
    var day = dayDiff(s.startDate, today) + 1;
    var total = dayDiff(s.startDate, s.endDate) + 1;
    var left = dayDiff(today, s.endDate);
    return 'Day ' + day + ' of ' + total + ' · ' + (left === 0 ? 'Last day!' : left + ' day' + (left === 1 ? '' : 's') + ' to go');
  }

  /** Short grade for tight spots: K, Gr. 3, PK. */
  function shortGrade(g) {
    var s = String(g || '');
    return /^\d+$/.test(s) ? 'Gr. ' + s : s.toUpperCase() === 'KINDERGARTEN' ? 'K' : s;
  }

  function bars(rows, max, ranked) {
    return rows.map(function (r) {
      var w = max ? Math.max(1, Math.round((r.value / max) * 100)) : 0;
      return '<li class="sg-row">' +
        (ranked ? '<span class="sg-rank">' + r.rank + '</span>' : '') +
        '<span class="sg-name">' + RA.esc(r.name) + (r.sub ? ' <small>' + RA.esc(r.sub) + '</small>' : '') + '</span>' +
        '<span class="sg-track"><span class="sg-fill" style="width:' + w + '%"></span></span>' +
        '<span class="sg-val">' + RA.fmt(r.value) + '</span></li>';
    }).join('');
  }

  function render(d) {
    var s = d.settings;
    document.title = s.readathonTitle;
    var dates = s.startDate && s.endDate
      ? RA.formatDate(s.startDate, { month: 'long', day: 'numeric' }) + ' – ' + RA.formatDate(s.endDate, { month: 'long', day: 'numeric' })
      : '';
    var goal = s.schoolGoalMinutes;
    var pct = RA.percent(d.totalMinutes, goal);

    // The ranked list: classes when the leaderboard is on, otherwise grades.
    var list = d.classes
      ? d.classes.map(function (c, i) {
        return { rank: i + 1, name: c.teacher || RA.gradeLabel(c.grade), sub: c.teacher ? shortGrade(c.grade) : '', value: c.minutes };
      })
      : d.grades.slice().sort(function (a, b) { return b.minutes - a.minutes; }).map(function (g, i) {
        return { rank: i + 1, name: RA.gradeLabel(g.grade) || '—', sub: '', value: g.minutes };
      });
    var max = list.reduce(function (m, r) { return Math.max(m, r.value); }, 0);
    var perPage = ROWS_PER_COLUMN * 2;
    var pages = [];
    for (var i = 0; i < list.length; i += perPage) pages.push(list.slice(i, i + perPage));
    if (!pages.length) pages.push([]);
    if (page >= pages.length) page = 0;

    var stats = [
      [RA.fmt(Math.round(d.totalMinutes / 60)), 'hours of reading'],
      [RA.fmt(d.readers) + '<small> of ' + RA.fmt(d.studentCount) + '</small>', 'students reading'],
    ];
    if (d.donations) stats.push([RA.money(d.donations.total), 'raised for the PTO']);

    var gradeMax = d.grades.reduce(function (m, g) { return Math.max(m, g.minutes); }, 0);
    var gradeStrip = d.classes && d.grades.length
      ? '<section class="sg-panel sg-grades"><h2>Minutes by grade</h2><div class="sg-cols">' + d.grades.map(function (g) {
        var h = gradeMax ? Math.max(1, Math.round((g.minutes / gradeMax) * 100)) : 0;
        return '<div class="sg-col"><span class="sg-col-val">' + RA.fmt(g.minutes) + '</span>' +
          '<span class="sg-col-track"><span class="sg-col-fill" style="height:' + h + '%"></span></span>' +
          '<span class="sg-col-name">' + RA.esc(shortGrade(g.grade)) + '</span></div>';
      }).join('') + '</div></section>'
      : '';

    var html =
      '<div class="sg' + (gradeStrip ? '' : ' sg-no-grades') + '">' +
      '<header class="sg-head"><img src="/img/book.svg" alt="">' +
      '<div class="sg-title"><h1>' + RA.esc(s.readathonTitle) + '</h1><p>' + RA.esc([s.schoolName, dates].filter(Boolean).join(' · ')) + '</p></div>' +
      '<div class="sg-phase">' + RA.esc(phase(s, d.today)) + '</div></header>' +
      '<section class="sg-panel sg-hero">' +
      '<div class="sg-big">' + RA.fmt(d.totalMinutes) + '</div><div class="sg-big-label">minutes read school-wide</div>' +
      (goal ? '<div class="sg-goal"><div class="sg-goal-row"><span>School goal: ' + RA.fmt(goal) + ' minutes</span><strong>' + pct + '%</strong></div>' +
        '<div class="sg-progress"><span style="width:' + pct + '%"></span></div></div>' : '') +
      '<div class="sg-stats">' + stats.map(function (t) {
        return '<div><div class="sg-stat-val">' + t[0] + '</div><div class="sg-stat-label">' + RA.esc(t[1]) + '</div></div>';
      }).join('') + '</div></section>' +
      '<section class="sg-panel sg-board"><h2>' + (d.classes ? 'Class leaderboard' : 'Grade leaderboard') + ' <span class="sg-unit">minutes</span>' +
      '<span class="sg-pages">' + (pages.length > 1 ? pages.map(function (_, n) { return '<i' + (n === page ? ' class="on"' : '') + '></i>'; }).join('') : '') + '</span></h2>' +
      '<ol class="sg-list">' + bars(pages[page], max, true) + '</ol></section>' +
      gradeStrip +
      '<footer class="sg-foot"><span>Log your minutes with the private reading-log link from your teacher.</span>' +
      '<span class="sg-updated">Updated ' + time(lastAt) + (navigator.onLine === false ? ' · offline' : '') + '</span></footer>' +
      '</div>';
    app.innerHTML = html;

    clearTimeout(pageTimer);
    if (pages.length > 1) {
      pageTimer = setTimeout(function () { page = (page + 1) % pages.length; render(last); }, PAGE_MS);
    }
  }

  function load() {
    return RA.api('home').then(function (d) {
      last = d;
      lastAt = new Date();
      render(d);
    }).catch(function (err) {
      // Keep showing the last numbers; only show an error if there's nothing yet.
      if (last) render(last);
      else app.innerHTML = '<div class="sg-wait"><img src="/img/book.svg" alt=""><p>' + RA.esc(err.message) + '</p><p>Retrying…</p></div>';
      setTimeout(load, 60 * 1000);
    });
  }

  app.innerHTML = '<div class="sg-wait"><img src="/img/book.svg" alt=""><p>Loading…</p></div>';
  load();
  setInterval(load, REFRESH_MS);
  // A periodic full reload picks up site changes and clears any slow memory growth on signage players.
  setTimeout(function reload() {
    if (navigator.onLine === false) return setTimeout(reload, 5 * 60 * 1000);
    location.reload();
  }, RELOAD_MS);

  // Keep the screen from sleeping where the browser allows it.
  function wake() {
    if (navigator.wakeLock && document.visibilityState === 'visible') navigator.wakeLock.request('screen').catch(function () {});
  }
  wake();
  document.addEventListener('visibilitychange', wake);
})();
