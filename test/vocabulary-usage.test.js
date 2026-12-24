const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sanitizeUsage, usageKey, usageNeedsWarning, needsUsageReview, mixedScriptFields, usageScriptProblems } = require('../src/vocabulary-usage');
const { createCoach } = require('../src/coach');
const { upsertFlashcard, updateVocabularyUsage, acknowledgeVocabularyUsage, reviewFlashcard, readFlashcards } = require('../src/flashcards');

const usage = { suitability: 'context_dependent', warningReason: 'specialized_meaning', register: 'contextual', note: 'Familiar in some expressions, but not an interchangeable neutral default for this saved sense.', alternative: { nativeScript: 'शरीर', romanization: 'sharir', translation: 'body' } };

test('rejects hybrid words while allowing complete Hindi words quoted in English usage notes', () => {
  assert.deepEqual(mixedScriptFields({ note: "You could say 'करna नहीं'." }), ['note']);
  assert.equal(sanitizeUsage({ ...usage, note: "You could say 'करna नहीं'." }), null);
  assert.deepEqual(usageScriptProblems({ ...usage, note: 'Use करना instead.' }), []);
  assert.equal(sanitizeUsage({ ...usage, alternative: { ...usage.alternative, nativeScript: 'करna नहीं' } }), null);
  assert.equal(sanitizeUsage({ ...usage, alternative: { ...usage.alternative, romanization: 'sharीr' } }), null);
  assert.deepEqual(mixedScriptFields({ examples: [{ text: 'मुझे book दो।' }, { text: 'यह बहुत अच्छा है।' }, { text: 'Hindi and English' }] }), []);
  assert.deepEqual(usageScriptProblems({ ...usage, note: 'A familiar expression.', alternative: { nativeScript: 'शरीर', romanization: 'śarīr', translation: 'body' } }), []);
});

test('retries malformed usage text before returning it and identifies the offending field', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const output = requests.length === 1 ? { ...usage, note: "Use 'करna नहीं'." } : usage;
    return { ok: true, json: async () => ({ output_text: JSON.stringify(output) }) };
  });
  const result = await createCoach({ apiKey: 'test', targetLanguage: 'Hindi' }).assessVocabularyUsage({ word: 'मत करो', meaning: "don't do it", language: 'Hindi' });
  assert.equal(requests.length, 2);
  assert.deepEqual(JSON.parse(requests[1].input).repair.invalidFields, ['note']);
  assert.equal(result.note, usage.note);
});

test('does not return or persist text that remains malformed after the correction attempt', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return { ok: true, json: async () => ({ output_text: JSON.stringify({ ...usage, note: 'करna नहीं' }) }) };
  });
  await assert.rejects(createCoach({ apiKey: 'test' }).assessVocabularyUsage({ word: 'मत करो', language: 'Hindi' }), /malformed vocabulary text after retrying/);
  assert.equal(calls, 2);
});

test('rejects malformed saved usage before writing and preserves the last valid assessment', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-script-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'cards.json');
  const { card } = await upsertFlashcard(file, { word: 'मत करो', language: 'Hindi', usage });
  await assert.rejects(updateVocabularyUsage(file, card.id, { ...usage, note: 'करna नहीं' }), /incomplete guidance/);
  assert.equal((await readFlashcards(file)).cards[0].usage.note, usage.note);
  assert.equal(sanitizeUsage({ ...usage, version: 3, note: 'करna नहीं' }), null);
});

test('warns about contextual vocabulary and requires an explicit choice before practice', () => {
  assert.equal(usageNeedsWarning(usage), true);
  assert.equal(needsUsageReview({ usage }), true);
  assert.equal(needsUsageReview({ usage, usageAcknowledgedKey: usageKey(usage) }), false);
  assert.equal(needsUsageReview({}), true);
  assert.equal(needsUsageReview({ usageAcknowledgedKey: 'unchecked' }), false);
  assert.equal(needsUsageReview({ usage, usageAcknowledgedKey: 'unchecked' }), true);
  assert.equal(needsUsageReview({ usage: { ...usage, suitability: 'everyday', warningReason: 'none', register: 'common' } }), false);
  assert.equal(usageNeedsWarning({ ...usage, suitability: 'everyday', register: 'formal' }), true);
  assert.equal(sanitizeUsage({ ...usage, version: 1 }), null);
  assert.equal(sanitizeUsage({ ...usage, version: 2 }), null);
});

test('ordinary commands, address levels and grammatical helper words receive information rather than a learning warning', () => {
  for (const [word, register, note] of [
    ['मत करो', 'common', 'A direct familiar command; choose a respectful address form when appropriate.'],
    ['है', 'common', 'An ordinary singular present-tense helper verb; its exact translation depends on the sentence.'],
    ['पक्की', 'common', 'A common feminine form whose meaning depends on the noun it modifies.'],
    ['कीजिए', 'formal', 'A normal respectful command used in daily interaction.'],
  ]) {
    const result = sanitizeUsage({ ...usage, suitability: 'context_dependent', warningReason: 'none', register, note, alternative: { nativeScript: '', romanization: '', translation: '' } });
    assert.equal(result.suitability, 'everyday', word);
    assert.equal(usageNeedsWarning(result), false, word);
    assert.equal(needsUsageReview({ usage: result }), false, word);
  }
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
