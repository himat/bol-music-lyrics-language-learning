const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { defaultStudyState, normalizeStudyState, scheduleReview } = require('./spaced-repetition');
const { sanitizeUsage, usageKey, needsUsageReview } = require('./vocabulary-usage');

function clean(value) {
  return String(value || '').trim();
}

function normalizeWord(value) {
  return clean(value).normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ');
}

function sameVocabulary(left, right) {
  if (normalizeWord(left.language) !== normalizeWord(right.language)) return false;
  // Match known native spellings, never pronunciation alone: homophones can be different words.
  if (clean(left.nativeScript) && clean(right.nativeScript)) {
    return normalizeWord(left.nativeScript) === normalizeWord(right.nativeScript);
  }
  const forms = (card) => [card.word, card.nativeScript, ...(card.wordAliases || [])].map(normalizeWord).filter(Boolean);
  const leftForms = new Set(forms(left));
  return forms(right).some((form) => leftForms.has(form));
}

function mergeDuplicateCards(cards) {
  const merged = [];
  for (const card of cards) {
    const index = merged.findIndex((existing) => sameVocabulary(existing, card));
    if (index < 0) { merged.push(card); continue; }
    const pair = [merged[index], card].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const [first, second] = pair;
    const usage = sanitizeUsage(first.usage) || sanitizeUsage(second.usage);
    const firstStudy = normalizeStudyState(first.study);
    const secondStudy = normalizeStudyState(second.study);
    const latestStudy = String(firstStudy.lastReviewedAt || '') >= String(secondStudy.lastReviewedAt || '') ? firstStudy : secondStudy;
    const examples = new Map();
    for (const example of [...(first.examples || []), ...(second.examples || [])]) {
      const key = normalizeWord(example.text);
      const existing = examples.get(key);
      if (!existing || (example.wordGlosses?.length || 0) > (existing.wordGlosses?.length || 0)) examples.set(key, example);
    }
    merged[index] = {
      ...second, ...first,
      nativeScript: first.nativeScript || second.nativeScript || '',
      romanization: first.romanization || second.romanization || '',
      meaning: first.meaning || second.meaning || '',
      usage,
      usageAcknowledgedKey: [first, second].find((item) => item.usageAcknowledgedKey === usageKey(usage))?.usageAcknowledgedKey || '',
      updatedAt: [first.updatedAt, second.updatedAt, first.createdAt, second.createdAt].filter(Boolean).sort().at(-1) || null,
      mergedIds: [...new Set([second.id, ...(first.mergedIds || []), ...(second.mergedIds || [])])].filter((id) => id && id !== first.id),
      wordAliases: [...new Set([first.word, second.word, ...(first.wordAliases || []), ...(second.wordAliases || [])].filter(Boolean))],
      contexts: dedupeContexts([...(first.contexts || []), ...(second.contexts || [])]),
      examples: [...examples.values()],
      wordGlosses: [...new Map([...(second.wordGlosses || []), ...(first.wordGlosses || [])].map((gloss) => [normalizeWord(gloss.word), gloss])).values()],
      study: { ...latestStudy, reviews: firstStudy.reviews + secondStudy.reviews, lapses: firstStudy.lapses + secondStudy.lapses },
    };
  }
  return merged;
}

function normalizeRomanization(value, language) {
  const romanization = clean(value);
  if (!romanization || normalizeWord(language) === 'english') return romanization;
  return romanization.toLocaleLowerCase('en');
}

function flashcardId(language, word) {
  return crypto.createHash('sha256').update(`${normalizeWord(language)}\0${normalizeWord(word)}`).digest('hex').slice(0, 20);
}

function emptyStore() {
  return { version: 1, cards: [] };
}

async function readFlashcards(filePath) {
  try {
    const value = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (value?.version !== 1 || !Array.isArray(value.cards)) return emptyStore();
    return { ...value, cards: value.cards.map((card) => ({ ...card, contexts: dedupeContexts(card.contexts) })) };
  } catch {
    return emptyStore();
  }
}

async function writeFlashcards(filePath, store) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  await fs.writeFile(temporaryPath, JSON.stringify(store, null, 2));
  await fs.rename(temporaryPath, filePath);
}

async function consolidateFlashcards(filePath) {
  const store = await readFlashcards(filePath);
  const cards = mergeDuplicateCards(store.cards);
  if (cards.length < store.cards.length) {
    // Retain a recovery copy before combining previously saved records.
    await fs.copyFile(filePath, `${filePath}.before-dedup-${crypto.randomUUID()}.bak`);
    await writeFlashcards(filePath, { ...store, cards });
  }
  return { ...store, cards };
}

function contextKey(context) {
  return [context.text, context.songTitle, context.artist].map(normalizeWord).join('\0');
}

function sanitizeContext(context = {}) {
  const timeMs = context.timeMs === null || context.timeMs === undefined ? NaN : Number(context.timeMs);
  const lyricIndex = context.lyricIndex === null || context.lyricIndex === undefined ? NaN : Number(context.lyricIndex);
  return {
    text: clean(context.text),
    translation: clean(context.translation),
    wordGlosses: sanitizeWordGlosses(context.wordGlosses),
    songTitle: clean(context.songTitle),
    artist: clean(context.artist),
    album: clean(context.album),
    spotifyUrl: /^spotify:track:[A-Za-z0-9]+$/.test(clean(context.spotifyUrl)) ? clean(context.spotifyUrl) : '',
    timeMs: Number.isFinite(timeMs) && timeMs >= 0 ? timeMs : null,
    lyricIndex: Number.isInteger(lyricIndex) && lyricIndex >= 0 ? lyricIndex : null,
    savedAt: context.savedAt || new Date().toISOString(),
  };
}

function dedupeContexts(contexts = []) {
  const unique = new Map();
  for (const rawContext of contexts) {
    const context = sanitizeContext(rawContext);
    if (!context.text) continue;
    const key = contextKey(context);
    const existing = unique.get(key);
    if (!existing) {
      unique.set(key, context);
      continue;
    }
    unique.set(key, {
      ...existing,
      translation: existing.translation || context.translation,
      wordGlosses: [...new Map([...existing.wordGlosses, ...context.wordGlosses].map((gloss) => [normalizeWord(gloss.word), gloss])).values()],
      album: existing.album || context.album,
      spotifyUrl: existing.spotifyUrl || context.spotifyUrl,
      timeMs: existing.timeMs ?? context.timeMs,
      lyricIndex: existing.lyricIndex ?? context.lyricIndex,
    });
  }
  return [...unique.values()];
}

function sanitizeExamples(examples = [], language = '') {
  return examples.slice(0, 3).map((example) => ({
    text: clean(example.text),
    romanization: normalizeRomanization(example.romanization, language),
    translation: clean(example.translation),
    wordGlosses: sanitizeWordGlosses(example.wordGlosses, language),
  })).filter((example) => example.text && example.translation);
}

function sanitizeWordGlosses(glosses = [], language = '') {
  return glosses.map((gloss) => ({
    word: clean(gloss.word),
    romanization: normalizeRomanization(gloss.romanization, language),
    meaning: clean(gloss.meaning),
  })).filter((gloss) => gloss.word && gloss.meaning);
}

async function upsertFlashcard(filePath, input) {
  const store = await consolidateFlashcards(filePath);
  const existingIndex = store.cards.findIndex((card) => card.id === input.id || card.mergedIds?.includes(input.id) || sameVocabulary(card, input));
  const existing = existingIndex >= 0 ? store.cards[existingIndex] : null;
  const id = existing?.id || flashcardId(input.language, input.nativeScript || input.word);
  const now = new Date().toISOString();
  const incomingContext = sanitizeContext(input.context);
  const contexts = dedupeContexts([...(existing?.contexts || []), incomingContext]);
  const language = clean(input.language) || existing?.language || 'Unknown';
  const incomingExamples = sanitizeExamples(input.examples, language);
  const incomingWordGlosses = sanitizeWordGlosses(input.wordGlosses, language);
  const card = {
    ...existing,
    id,
    kind: input.kind === 'phrase' ? 'phrase' : (existing?.kind || 'word'),
    word: clean(input.word) || existing?.word || '',
    nativeScript: clean(input.nativeScript) || existing?.nativeScript || '',
    romanization: normalizeRomanization(input.romanization, language) || existing?.romanization || '',
    meaning: clean(input.meaning) || existing?.meaning || '',
    language,
    wordAliases: [...new Set([...(existing?.wordAliases || []), existing?.word, input.word].filter(Boolean))],
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    contexts,
    wordGlosses: incomingWordGlosses.length ? incomingWordGlosses : (existing?.wordGlosses || []),
    examples: incomingExamples.length ? incomingExamples : (existing?.examples || []),
    usage: sanitizeUsage(input.usage) || sanitizeUsage(existing?.usage),
    study: normalizeStudyState(existing?.study || defaultStudyState()),
  };
  if (existingIndex >= 0) store.cards[existingIndex] = card;
  else store.cards.unshift(card);
  store.cards = mergeDuplicateCards(store.cards);
  const saved = store.cards.find((item) => item.id === id || item.mergedIds?.includes(id));
  await writeFlashcards(filePath, store);
  return { card: saved, created: existingIndex < 0 && !saved.mergedIds?.length, cards: store.cards };
}

async function deleteFlashcard(filePath, id) {
  const store = await consolidateFlashcards(filePath);
  store.cards = store.cards.filter((card) => card.id !== id && !card.mergedIds?.includes(id));
  await writeFlashcards(filePath, store);
  return store.cards;
}

async function reviewFlashcard(filePath, id, rating, now = Date.now()) {
  const store = await consolidateFlashcards(filePath);
  const card = store.cards.find((item) => item.id === id || item.mergedIds?.includes(id));
  if (!card) throw new Error('Flashcard not found.');
  if (needsUsageReview(card)) throw new Error('Read the usage note first, or choose to learn this vocabulary anyway.');
  card.study = scheduleReview(card.study, rating, now);
  card.updatedAt = card.study.lastReviewedAt;
  await writeFlashcards(filePath, store);
  return { card, cards: store.cards };
}

async function updateVocabularyUsage(filePath, id, usage) {
  const store = await consolidateFlashcards(filePath);
  const card = store.cards.find((item) => item.id === id || item.mergedIds?.includes(id));
  if (!card) throw new Error('Vocabulary not found.');
  const normalized = sanitizeUsage(usage);
  if (!normalized) throw new Error('The usage check returned incomplete guidance. Please try again.');
  card.usage = normalized;
  await writeFlashcards(filePath, store);
  return { card, cards: store.cards };
}

async function updateSourceGlosses(filePath, id, contexts) {
  const store = await readFlashcards(filePath);
  const card = store.cards.find((item) => item.id === id || item.mergedIds?.includes(id));
  if (!card) throw new Error('Vocabulary not found.');
  const additions = new Map(contexts.map((context) => [contextKey(context), context]));
  card.contexts = dedupeContexts(card.contexts).map((context) => {
    const addition = additions.get(contextKey(context));
    return addition ? { ...context, wordGlosses: sanitizeWordGlosses(addition.wordGlosses, card.language) } : context;
  });
  await writeFlashcards(filePath, store);
  return { card, cards: store.cards };
}

async function acknowledgeVocabularyUsage(filePath, id, acknowledged) {
  const store = await consolidateFlashcards(filePath);
  const card = store.cards.find((item) => item.id === id || item.mergedIds?.includes(id));
  if (!card) throw new Error('Vocabulary not found.');
  card.usageAcknowledgedKey = acknowledged ? usageKey(card.usage) : '';
  await writeFlashcards(filePath, store);
  return { card, cards: store.cards };
}

module.exports = { flashcardId, readFlashcards, upsertFlashcard, deleteFlashcard, reviewFlashcard, sanitizeExamples, sanitizeWordGlosses, normalizeRomanization, dedupeContexts, sameVocabulary, mergeDuplicateCards, consolidateFlashcards, updateVocabularyUsage, acknowledgeVocabularyUsage, updateSourceGlosses };
