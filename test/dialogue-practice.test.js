const test = require('node:test');
const assert = require('node:assert/strict');
const { shuffledVocabulary, eligibleForDialogue, validateDialogue } = require('../src/dialogue-practice');
const { usageKey } = require('../src/vocabulary-usage');
const { createCoach } = require('../src/coach');

const common = { suitability: 'everyday', warningReason: 'none', register: 'common', note: 'A natural everyday expression.', alternative: { nativeScript: '', romanization: '', translation: '' } };
const poetic = { ...common, suitability: 'not_everyday', warningReason: 'literary', register: 'poetic', note: 'A literary expression.' };

test('randomizes a copy of saved vocabulary and matches Hindi language codes without mixing other languages', () => {
  const cards = [{ id: 'a', language: 'Hindi' }, { id: 'b', language: 'hi' }, { id: 'c', language: 'Telugu' }];
  assert.deepEqual(shuffledVocabulary(cards, 'Hindi', () => 0).map((card) => card.id), ['b', 'a']);
  assert.deepEqual(cards.map((card) => card.id), ['a', 'b', 'c']);
});

test('dialogues exclude unchecked and non-everyday words unless the learner explicitly includes accepted notes', () => {
  assert.equal(eligibleForDialogue({ usage: common }), true);
  assert.equal(eligibleForDialogue({}), false);
  assert.equal(eligibleForDialogue({ usage: poetic }, true), false);
  const accepted = { usage: poetic, usageAcknowledgedKey: usageKey(poetic) };
  assert.equal(eligibleForDialogue(accepted), false);
  assert.equal(eligibleForDialogue(accepted, true), true);
});

test('validates actual vocabulary surface forms and tracks selected words left unused', () => {
  const cards = [{ id: 'a', nativeScript: 'मत करो', meaning: 'do not do it' }, { id: 'b', nativeScript: 'इंतज़ार', meaning: 'waiting' }];
  const dialogue = { title: 'At home', setting: 'Two friends talk.', turns: Array.from({ length: 6 }, (_, i) => ({ speaker: i % 2 ? 'Ravi' : 'Naina', nativeScript: 'ऐसा मत करो।', romanization: 'aisa mat karo.', translation: 'Do not do that.', vocabularyUses: [{ cardId: 'a', form: 'मत करो' }] })) };
  assert.deepEqual(validateDialogue(dialogue, cards).vocabulary.map((card) => card.used), [true, false]);
  const wrong = structuredClone(dialogue);
  wrong.turns[0].vocabularyUses[0].cardId = 'invented';
  assert.throws(() => validateDialogue(wrong, cards), /inconsistent/);
  wrong.turns[0].vocabularyUses[0] = { cardId: 'a', form: 'not actually in the turn' };
  assert.throws(() => validateDialogue(wrong, cards), /inconsistent/);
  assert.throws(() => validateDialogue({ ...dialogue, turns: dialogue.turns.slice(0, 2) }, cards), /incomplete/);
});

test('recognizes saved helper words inside a longer phrase without matching substrings', () => {
  const cards = [{ id: 'phrase', nativeScript: 'अगर तुम साथ हो' }, { id: 'if', nativeScript: 'अगर' }, { id: 'is', nativeScript: 'है' }, { id: 'fragment', nativeScript: 'ह' }];
  const dialogue = { title: 'Together', setting: 'Friends make a plan.', turns: Array.from({ length: 6 }, () => ({ speaker: 'A', nativeScript: 'अगर तुम साथ हो, तो ठीक है।', romanization: 'Agar tum sath ho, to theek hai.', translation: 'It is fine if you are with me.', vocabularyUses: [{ cardId: 'phrase', form: 'अगर तुम साथ हो' }] })) };
  const result = validateDialogue(dialogue, cards);
  assert.deepEqual(result.vocabulary.map((card) => card.used), [true, true, true, false]);
  assert.equal(result.turns[0].romanization, 'agar tum sath ho, to theek hai.');
});

test('usage assessment receives the saved body meaning and lyric context, while dialogue generation receives checked words and usage notes', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ ...body, input: JSON.parse(body.input) });
    const output = body.text.format.name === 'saved_vocabulary_dialogue'
      ? { title: 'A conversation', setting: 'Friends talk.', turns: Array.from({ length: 6 }, () => ({ speaker: 'A', nativeScript: 'बदन', romanization: 'badan', translation: 'body', vocabularyUses: [], wordGlosses: [{ word: 'बदन', romanization: 'badan', meaning: 'body' }] })) }
      : common;
    return { ok: true, json: async () => ({ output_text: JSON.stringify(output) }) };
  });
  const coach = createCoach({ apiKey: 'test', targetLanguage: 'Hindi' });
  const card = { id: 'body', word: 'बदन', nativeScript: 'बदन', meaning: 'body', language: 'Hindi', usage: common, contexts: [{ text: 'देख मेरा बदन', translation: 'See my body' }] };
  await coach.assessVocabularyUsage(card);
  assert.equal(requests[0].input.meaning, 'body');
  assert.equal(requests[0].input.sources[0].text, 'देख मेरा बदन');
  assert.match(requests[0].instructions, /saved meaning/i);
  await coach.generateVocabularyDialogue([card]);
  assert.equal(requests[1].input.vocabulary[0].cardId, 'body');
  assert.deepEqual(requests[1].input.vocabulary[0].usage, common);
  assert.match(requests[1].instructions, /Devanagari for Hindi/);
  assert.match(requests[1].instructions, /leave it unused/);
});

test('upgrades existing dialogue with word hovers without regenerating the passage', async (t) => {
  let request;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    request = JSON.parse(options.body);
    return { ok: true, json: async () => ({ output_text: JSON.stringify({ examples: [{ index: 0, wordGlosses: [{ word: 'करो', romanization: 'karo', meaning: 'do' }] }] }) }) };
  });
  const dialogue = { title: 'At home', turns: [{ speaker: 'A', nativeScript: 'मत करो।', romanization: 'mat karo.', translation: 'Do not do it.', vocabularyUses: [], wordGlosses: [{ word: 'मत', romanization: 'mat', meaning: 'do not' }] }] };
  const result = await createCoach({ apiKey: 'test', targetLanguage: 'Hindi' }).addDialogueGlosses(dialogue);
  assert.equal(request.text.format.name, 'dialogue_word_glosses');
  assert.deepEqual(JSON.parse(request.input).examples[0].words, ['करो']);
  assert.equal(result.turns[0].nativeScript, dialogue.turns[0].nativeScript);
  assert.equal(result.turns[0].translation, dialogue.turns[0].translation);
  assert.deepEqual(result.turns[0].wordGlosses.map((gloss) => gloss.word), ['मत', 'करो']);
});
