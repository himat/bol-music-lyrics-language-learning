const test = require('node:test');
const assert = require('node:assert/strict');
const { findTextMatches } = require('../renderer/lyrics-search');

test('finds romanization without case or accent sensitivity and preserves original offsets', () => {
  const text = 'Āgar tum sāth ho, agar tum sāth ho';
  assert.deepEqual(findTextMatches(text, 'AGAR'), [{ start: 0, end: 4 }, { start: 18, end: 22 }]);
  assert.equal(text.slice(...Object.values(findTextMatches(text, 'sath')[0])), 'sāth');
});
test('matches Hindi across graphemes without stripping its vowel marks', () => {
  const text = 'अगर तुम साथ हो';
  const [match] = findTextMatches(text, 'साथ');
  assert.equal(text.slice(match.start, match.end), 'साथ');
  assert.deepEqual(findTextMatches(text, 'सथ'), []);
});
test('supports English, whitespace and decomposed accents, handles empty or missing queries', () => {
  const text = 'My   companion, cafe\u0301';
  const [match] = findTextMatches(text, 'my companion');
  assert.equal(text.slice(match.start, match.end), 'My   companion');
  const [accent] = findTextMatches(text, 'cafe');
  assert.equal(text.slice(accent.start, accent.end), 'cafe\u0301');
  assert.deepEqual(findTextMatches(text, '  '), []);
  assert.deepEqual(findTextMatches('', 'x'), []);
});
