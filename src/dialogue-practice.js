const { sanitizeUsage, usageNeedsWarning, usageAcknowledged } = require('./vocabulary-usage');

function languageKey(value) {
  const key = String(value || '').trim().toLowerCase();
  return ({ hi: 'hindi', en: 'english', pa: 'punjabi', ur: 'urdu', te: 'telugu', ta: 'tamil', kn: 'kannada', ml: 'malayalam', bn: 'bengali', mr: 'marathi', gu: 'gujarati' })[key] || key;
}

function shuffledVocabulary(cards, language, random = Math.random) {
  const pool = cards.filter((card) => languageKey(card.language) === languageKey(language)).slice();
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [pool[index], pool[swap]] = [pool[swap], pool[index]];
  }
  return pool;
}

function eligibleForDialogue(card, includeAcknowledged = false) {
  return Boolean(sanitizeUsage(card.usage) && (!usageNeedsWarning(card.usage) || (includeAcknowledged && usageAcknowledged(card))));
}

function validateDialogue(dialogue, cards) {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const normalize = (text) => String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!dialogue?.title?.trim() || !dialogue.setting?.trim() || !Array.isArray(dialogue.turns) || dialogue.turns.length < 6 || dialogue.turns.length > 14) throw new Error('The dialogue was incomplete. Please generate another.');
  const usedIds = new Set();
  const turns = dialogue.turns.map((rawTurn) => ({ ...rawTurn, romanization: String(rawTurn.romanization || '').toLocaleLowerCase('en'), vocabularyUses: [...(rawTurn.vocabularyUses || [])] }));
  for (const turn of turns) {
    if (![turn.speaker, turn.nativeScript, turn.romanization, turn.translation].every((value) => typeof value === 'string' && value.trim())) throw new Error('A dialogue turn was incomplete. Please generate another.');
    for (const use of turn.vocabularyUses || []) {
      if (!byId.has(use.cardId) || !normalize(use.form) || !normalize(turn.nativeScript).includes(normalize(use.form))) throw new Error('The dialogue’s vocabulary references were inconsistent. Please generate another.');
      usedIds.add(use.cardId);
    }
    for (const card of cards) {
      const form = String(card.nativeScript || card.word || '').trim();
      if (!form) continue;
      const escaped = normalize(form).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{M}\\p{N}])`, 'u');
      if (pattern.test(normalize(turn.nativeScript))) {
        usedIds.add(card.id);
        if (!turn.vocabularyUses.some((use) => use.cardId === card.id)) turn.vocabularyUses.push({ cardId: card.id, form });
      }
    }
  }
  if (!usedIds.size) throw new Error('The dialogue did not use your selected vocabulary. Please generate another.');
  return {
    ...dialogue,
    turns,
    vocabulary: cards.map((card) => ({ id: card.id, nativeScript: card.nativeScript || card.word, romanization: card.romanization, meaning: card.meaning, used: usedIds.has(card.id) })),
  };
}

module.exports = { languageKey, shuffledVocabulary, eligibleForDialogue, validateDialogue };
