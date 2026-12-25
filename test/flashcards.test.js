const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { flashcardId, readFlashcards, upsertFlashcard, deleteFlashcard, reviewFlashcard, normalizeRomanization, consolidateFlashcards, sameVocabulary } = require('../src/flashcards');
const { acknowledgeVocabularyUsage, updateVocabularyUsage, updateSourceGlosses } = require('../src/flashcards');

test('preserves source word hovers on save and deduplication and backfills without replacing other card data', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-source-glosses-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'cards.json');
  const context = { text: 'मेरे हमसफ़र', songTitle: 'Humsafar', artist: 'Artist', translation: 'My companion', spotifyUrl: 'spotify:track:abc123', timeMs: 42000 };
  const gloss = { word: 'मेरे', romanization: 'mere', meaning: 'my' };
  const first = await upsertFlashcard(file, { word: 'हमसफ़र', language: 'Hindi', context: { ...context, wordGlosses: [gloss] } });
  const second = await upsertFlashcard(file, { word: 'हमसफ़र', language: 'Hindi', context });
  assert.deepEqual(second.card.contexts[0].wordGlosses, [gloss]);
  const glosses = [gloss, { word: 'हमसफ़र', romanization: 'humsafar', meaning: 'companion' }];
  const result = await updateSourceGlosses(file, first.card.id, [{ ...context, translation: 'Do not replace the saved translation', wordGlosses: glosses }]);
  assert.deepEqual(result.card.contexts[0].wordGlosses, glosses);
  assert.equal(result.card.contexts[0].translation, context.translation);
  assert.equal(result.card.contexts[0].timeMs, 42000);
  assert.deepEqual(result.card.study, second.card.study);
  assert.equal(result.card.word, second.card.word);
  await deleteFlashcard(file, first.card.id);
  await assert.rejects(updateSourceGlosses(file, first.card.id, [{ ...context, wordGlosses: glosses }]), /not found/);
  assert.deepEqual((await readFlashcards(file)).cards, []);
});

test('matches a manually entered romanization to the same native word saved from lyrics', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-flashcards-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'flashcards.json');
  const first = await upsertFlashcard(file, { word: 'humsafar', nativeScript: 'हमसफ़र', romanization: 'humsafar', language: 'Hindi', meaning: 'companion' });
  const second = await upsertFlashcard(file, { word: 'हमसफ़र', romanization: 'humsafar', language: 'Hindi', meaning: 'companion', context: { text: 'अगर साथ मेरे तू है, हमसफ़र', songTitle: 'Humsafar' } });
  assert.equal(second.created, false);
  assert.equal(second.cards.length, 1);
  assert.equal(second.card.id, first.card.id);
  assert.equal(second.card.contexts.length, 1);
  assert.ok(second.card.wordAliases.includes('humsafar'));
  assert.equal(second.card.nativeScript, 'हमसफ़र');
});

test('consolidates legacy duplicates with a backup while retaining contexts, examples, IDs and study progress', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-flashcards-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'flashcards.json');
  const original = { version: 1, cards: [
    { id: 'new', word: 'हमसफ़र', nativeScript: 'हमसफ़र', language: 'Hindi', createdAt: '2026-12-18', contexts: [{ text: 'अगर साथ मेरे तू है, हमसफ़र', songTitle: 'Humsafar', spotifyUrl: 'spotify:track:abc123', timeMs: 42000 }], examples: [{ text: 'A second example', translation: 'two' }], study: { phase: 'learning', reviews: 2, lapses: 1, lastReviewedAt: '2026-12-18', dueAt: '2026-12-19' } },
    { id: 'old', word: 'humsafar', nativeScript: 'हमसफ़र', language: 'Hindi', createdAt: '2026-12-17', contexts: [{ text: 'Another source' }], examples: [{ text: 'A first example', translation: 'one' }], study: { phase: 'review', reviews: 4, lapses: 0, lastReviewedAt: '2026-12-17', dueAt: '2026-12-20' } },
  ] };
  await fs.writeFile(file, JSON.stringify(original));
  const result = await consolidateFlashcards(file);
  assert.equal(result.cards.length, 1);
  const [card] = result.cards;
  assert.equal(card.id, 'old');
  assert.deepEqual(card.mergedIds, ['new']);
  assert.equal(card.contexts.length, 2);
  assert.equal(card.contexts[1].spotifyUrl, 'spotify:track:abc123');
  assert.equal(card.examples.length, 2);
  assert.equal(card.study.reviews, 6);
  assert.equal(card.study.lapses, 1);
  assert.equal(card.study.dueAt, '2026-12-19');
  assert.deepEqual((await consolidateFlashcards(file)).cards, result.cards);
  const backups = (await fs.readdir(directory)).filter((name) => name.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, backups[0]))), original);
  await acknowledgeVocabularyUsage(file, 'new', true);
  const reviewed = await reviewFlashcard(file, 'new', 'good');
  assert.equal(reviewed.card.id, 'old');
  assert.equal(reviewed.card.study.reviews, 7);
  assert.equal((await deleteFlashcard(file, 'new')).length, 0);
});

test('does not merge different native words merely because their romanization matches', () => {
  assert.equal(sameVocabulary({ word: 'kal', nativeScript: 'कल', romanization: 'kal', language: 'Hindi' }, { word: 'kal', nativeScript: 'काल', romanization: 'kal', language: 'Hindi' }), false);
  assert.equal(sameVocabulary({ word: 'हमसफ़र', language: 'Hindi' }, { word: 'हमसफ़र', language: 'Urdu' }), false);
  assert.equal(sameVocabulary({ word: 'हमसफ़र', nativeScript: 'हमसफ़र', language: 'Hindi' }, { word: 'हमसफ़र', nativeScript: 'हमसफ़र', language: 'Hindi' }), true);
});

test('merges cards that become equivalent after native-script generation', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-flashcards-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'flashcards.json');
  await fs.writeFile(file, JSON.stringify({ version: 1, cards: [
    { id: 'native', word: 'हमसफ़र', language: 'Hindi', createdAt: '2026-12-18', contexts: [{ text: 'A lyric' }], study: { phase: 'new' } },
    { id: 'typed', word: 'humsafar', language: 'Hindi', createdAt: '2026-12-17', contexts: [], study: { phase: 'new' } },
  ] }));
  const result = await upsertFlashcard(file, { id: 'typed', word: 'humsafar', nativeScript: 'हमसफ़र', language: 'Hindi' });
  assert.equal(result.created, false);
  assert.equal(result.cards.length, 1);
  assert.equal(result.card.id, 'typed');
  assert.deepEqual(result.card.mergedIds, ['native']);
  assert.equal(result.card.contexts.length, 1);
});

test('normalizes every non-English romanization word to lowercase', () => {
  assert.equal(normalizeRomanization('Agar tum Sath ho', 'Hindi'), 'agar tum sath ho');
  assert.equal(normalizeRomanization('MUJHE Delhi JAANA HAI', 'Hindi'), 'mujhe delhi jaana hai');
  assert.equal(normalizeRomanization('API Response', 'English'), 'API Response');
});

test('saves one card per language and word while merging source contexts', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-flashcards-'));
  const file = path.join(directory, 'flashcards.json');
  const first = await upsertFlashcard(file, {
    word: 'आँखों', romanization: 'aankhon', meaning: 'eyes', language: 'Hindi',
    context: { text: 'आँखों में', translation: 'in the eyes', songTitle: 'One', artist: 'Singer' },
  });
  const second = await upsertFlashcard(file, {
    word: 'आँखों', romanization: 'aankhon', meaning: 'eyes', language: 'Hindi',
    context: { text: 'मेरी आँखों से', translation: 'with my eyes', songTitle: 'Two', artist: 'Singer' },
    examples: [{ text: 'मेरी आँखों में देखो', romanization: 'meri aankhon mein dekho', translation: 'Look into my eyes.' }],
  });
  assert.equal(first.created, true);
  assert.equal(first.card.kind, 'word');
  assert.equal(second.created, false);
  assert.equal(second.cards.length, 1);
  assert.equal(second.card.contexts.length, 2);
  assert.equal(second.card.examples.length, 1);
  assert.equal(second.card.id, flashcardId('Hindi', 'आँखों'));
});

test('deduplicates the same lyric source and preserves navigation metadata', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-flashcards-'));
  const file = path.join(directory, 'flashcards.json');
  await fs.writeFile(file, JSON.stringify({ version: 1, cards: [{
    id: 'legacy', word: 'अगर', language: 'Hindi', contexts: [
      { text: 'अगर तुम साथ हो', translation: 'If you are with me', songTitle: 'Agar Tum Sath Ho', artist: 'Alka Yagnik' },
      { text: 'अगर तुम साथ हो', translation: "If you're with me", songTitle: 'Agar Tum Sath Ho', artist: 'Alka Yagnik', spotifyUrl: 'spotify:track:abc123', timeMs: 42000 },
    ],
  }] }));
  const store = await readFlashcards(file);
  assert.equal(store.cards[0].contexts.length, 1);
  assert.equal(store.cards[0].contexts[0].spotifyUrl, 'spotify:track:abc123');
  assert.equal(store.cards[0].contexts[0].timeMs, 42000);
});

test('persists phrase cards and their generated daily examples', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-flashcards-'));
  const file = path.join(directory, 'flashcards.json');
  const { card } = await upsertFlashcard(file, {
    kind: 'phrase',
    word: 'मुझे थोड़ी देर चाहिए',
    nativeScript: 'मुझे थोड़ी देर चाहिए',
    romanization: 'mujhe thodi der chahiye',
    meaning: 'I need a little time',
    language: 'Hindi',
    wordGlosses: [
      { word: 'मुझे', romanization: 'Mujhe', meaning: 'to me' },
      { word: 'थोड़ी', romanization: 'Thodi', meaning: 'a little' },
    ],
    examples: [
      { text: 'सोचने के लिए मुझे थोड़ी देर चाहिए।', romanization: 'sochne ke liye mujhe thodi der chahiye', translation: 'I need a little time to think.', wordGlosses: [
        { word: 'मुझे', romanization: 'Mujhe', meaning: 'to me' },
        { word: 'थोड़ी', romanization: 'Thodi', meaning: 'a little' },
      ] },
      { text: 'मुझे थोड़ी देर चाहिए, फिर बात करते हैं।', romanization: 'mujhe thodi der chahiye, phir baat karte hain', translation: 'I need a little time; then we can talk.' },
      { text: 'तैयार होने में मुझे थोड़ी देर चाहिए।', romanization: 'taiyar hone mein mujhe thodi der chahiye', translation: 'I need a little time to get ready.' },
    ],
  });
  assert.equal(card.kind, 'phrase');
  assert.deepEqual(card.wordGlosses, [
    { word: 'मुझे', romanization: 'mujhe', meaning: 'to me' },
    { word: 'थोड़ी', romanization: 'thodi', meaning: 'a little' },
  ]);
  assert.equal(card.examples.length, 3);
  assert.deepEqual(card.examples[0].wordGlosses, [
    { word: 'मुझे', romanization: 'mujhe', meaning: 'to me' },
    { word: 'थोड़ी', romanization: 'thodi', meaning: 'a little' },
  ]);
  assert.equal((await readFlashcards(file)).cards[0].kind, 'phrase');
});

test('persists review results and deletes cards', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bol-flashcards-'));
  const file = path.join(directory, 'flashcards.json');
  const { card } = await upsertFlashcard(file, { word: 'चलो', meaning: 'let us go', language: 'Hindi' });
  await acknowledgeVocabularyUsage(file, card.id, true);
  await reviewFlashcard(file, card.id, 'good', Date.parse('2026-11-09T18:00:00.000Z'));
  await reviewFlashcard(file, card.id, 'again', Date.parse('2026-11-09T18:10:00.000Z'));
  let store = await readFlashcards(file);
  assert.equal(store.cards[0].study.reviews, 2);
  assert.equal(store.cards[0].study.phase, 'learning');
  assert.equal(store.cards[0].study.lastRating, 'again');
  await deleteFlashcard(file, card.id);
  store = await readFlashcards(file);
  assert.equal(store.cards.length, 0);
});
