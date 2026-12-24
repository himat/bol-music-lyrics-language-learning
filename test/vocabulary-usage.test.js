const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sanitizeUsage, usageKey, usageNeedsWarning, needsUsageReview } = require('../src/vocabulary-usage');
const { upsertFlashcard, updateVocabularyUsage, acknowledgeVocabularyUsage, reviewFlashcard, readFlashcards } = require('../src/flashcards');

const usage = { suitability: 'context_dependent', register: 'contextual', note: 'Familiar in some expressions, but the saved lyric uses it in a literary way. Use the neutral alternative for general body references.', alternative: { nativeScript: 'शरीर', romanization: 'sharir', translation: 'body' } };

test('warns about contextual vocabulary and requires an explicit choice before practice', () => {
  assert.equal(usageNeedsWarning(usage), true);
  assert.equal(needsUsageReview({ usage }), true);
  assert.equal(needsUsageReview({ usage, usageAcknowledgedKey: usageKey(usage) }), false);
  assert.equal(needsUsageReview({}), true);
  assert.equal(needsUsageReview({ usageAcknowledgedKey: 'unchecked' }), false);
  assert.equal(needsUsageReview({ usage, usageAcknowledgedKey: 'unchecked' }), true);
  assert.equal(needsUsageReview({ usage: { ...usage, suitability: 'everyday', register: 'common' } }), false);
  assert.equal(usageNeedsWarning({ ...usage, suitability: 'everyday', register: 'formal' }), true);
  assert.equal(sanitizeUsage({ ...usage, version: 1 }), null);
});

test('rejects empty guidance and incomplete alternative triples', () => {
  assert.equal(sanitizeUsage({ ...usage, note: '' }), null);
  assert.equal(sanitizeUsage({ ...usage, alternative: { nativeScript: 'शरीर' } }), null);
  assert.equal(sanitizeUsage({ ...usage, suitability: 'guess' }), null);
  assert.equal(sanitizeUsage({ ...usage, alternative: { nativeScript: '', romanization: '', translation: '' } }).alternative.nativeScript, '');
});

test('lazily adds usage to existing vocabulary without changing examples, sources or review progress; dismissal persists and can be restored', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-usage-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'cards.json');
  const { card } = await upsertFlashcard(file, { word: 'बदन', nativeScript: 'बदन', language: 'Hindi', meaning: 'body', context: { text: 'देख मेरा बदन', songTitle: 'Source' }, examples: [{ text: 'Example', translation: 'Example meaning' }] });
  await assert.rejects(reviewFlashcard(file, card.id, 'good'), /usage note/);
  const checked = await updateVocabularyUsage(file, card.id, usage);
  assert.deepEqual(checked.card.examples, card.examples);
  assert.deepEqual(checked.card.contexts, card.contexts);
  assert.deepEqual(checked.card.study, card.study);
  await assert.rejects(reviewFlashcard(file, card.id, 'good'), /usage note/);
  await acknowledgeVocabularyUsage(file, card.id, true);
  await reviewFlashcard(file, card.id, 'good');
  const savedAgain = await upsertFlashcard(file, { word: 'बदन', language: 'Hindi' });
  assert.equal(needsUsageReview(savedAgain.card), false);
  assert.equal(savedAgain.card.study.reviews, 1);
  const restored = await acknowledgeVocabularyUsage(file, card.id, false);
  assert.equal(needsUsageReview(restored.card), true);
  await acknowledgeVocabularyUsage(file, card.id, true);
  await updateVocabularyUsage(file, card.id, { ...usage, note: 'A materially revised usage note.' });
  assert.equal(needsUsageReview((await readFlashcards(file)).cards[0]), true);
});
