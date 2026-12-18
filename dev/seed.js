// Fake roster for local development. Deterministic so links stay stable between runs.
const FIRST = ['Avery', 'Jordan', 'Riley', 'Sam', 'Maya', 'Leo', 'Zoe', 'Eli', 'Nora', 'Kai', 'Ivy', 'Owen',
  'Ruby', 'Theo', 'Luna', 'Max', 'Ada', 'Finn', 'Isla', 'Milo'];
const LAST = ['Garcia', 'Nguyen', 'Smith', 'Patel', 'Kim', 'Lopez', 'Brown', 'Chen', 'Davis', 'Moore'];
const CLASSES = [
  ['K', 'Ms. Rivera'], ['1', 'Mrs. Okafor'], ['2', 'Mr. Lindqvist'],
  ['3', 'Ms. Tanaka'], ['3', 'Mr. Chen'], ['4', 'Mrs. Alvarez'], ['5', 'Mr. Brooks'],
  ['5', ''], // no teacher in the roster, as happens in real spreadsheets
];

// Family emails, by student ID (the roster's Email columns; the only place the app gets addresses).
const EMAILS = { 1004: ['mom@example.com', 'dad@example.com'] };

function buildRoster() {
  const rows = [];
  let id = 1001;
  CLASSES.forEach(([grade, teacher], c) => {
    for (let i = 0; i < 6; i++) {
      const emails = EMAILS[id] || [];
      rows.push([String(id++), FIRST[(c * 6 + i) % FIRST.length], LAST[(c * 3 + i) % LAST.length], grade, teacher,
        emails[0] || '', emails[1] || '', emails[2] || '']);
    }
  });
  return { headers: ['Student ID', 'First Name', 'Last Name', 'Grade', 'Teacher', 'Email 1', 'Email 2', 'Email 3'], rows };
}

module.exports = { buildRoster };
