(function (root) {
  function hasNonLatinLetters(text) {
    return [...String(text || '')].some((character) => /[\p{L}\p{M}]/u.test(character) && !/\p{Script_Extensions=Latin}/u.test(character) && !/\p{Script=Inherited}/u.test(character));
  }

  function mixedScriptFields(value, path = '') {
    if (typeof value === 'string') {
      const mixed = (value.match(/[\p{L}\p{M}\u200c\u200d]+/gu) || []).some((word) => /\p{Script=Latin}/u.test(word) && hasNonLatinLetters(word));
      return mixed ? [path] : [];
    }
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, child]) => mixedScriptFields(child, path ? `${path}.${key}` : key));
  }

  function usageScriptProblems(value) {
    if (!value) return [];
    const problems = mixedScriptFields(value);
    for (const [path, text] of [['alternative.romanization', value.alternative?.romanization]]) {
      if (hasNonLatinLetters(text)) problems.push(path);
    }
    return [...new Set(problems)];
  }

  function sanitizeUsage(value) {
    if (!value || !['everyday', 'context_dependent', 'not_everyday', 'uncertain'].includes(value.suitability)) return null;
    if (value.version !== undefined && value.version !== 3) return null;
    if (!['none', 'literary', 'rare_or_archaic', 'specialized_meaning', 'regional', 'uncertain'].includes(value.warningReason)) return null;
    const note = String(value.note || '').trim();
    const register = String(value.register || '').trim();
    if (!note || !register) return null;
    if (usageScriptProblems(value).length) return null;
    const alternative = Object.fromEntries(['nativeScript', 'romanization', 'translation'].map((key) => [key, String(value.alternative?.[key] || '').trim()]));
    if (Object.values(alternative).some(Boolean) && !Object.values(alternative).every(Boolean)) return null;
    alternative.romanization = alternative.romanization.toLocaleLowerCase('en');
    const warningReason = value.suitability === 'uncertain' ? 'uncertain' : value.warningReason;
    const suitability = warningReason === 'none' ? 'everyday' : warningReason === 'uncertain' ? 'uncertain' : value.suitability === 'not_everyday' ? 'not_everyday' : 'context_dependent';
    return { version: 3, suitability, warningReason, register, note, alternative };
  }

  function usageKey(value) {
    const usage = sanitizeUsage(value);
    return usage ? JSON.stringify(usage) : 'unchecked';
  }

  function usageNeedsWarning(value) {
    const usage = sanitizeUsage(value);
    return Boolean(usage && usage.warningReason !== 'none');
  }

  function usageAcknowledged(card) {
    return card.usageAcknowledgedKey === usageKey(card.usage);
  }

  function needsUsageReview(card) {
    return (!sanitizeUsage(card.usage) || usageNeedsWarning(card.usage)) && !usageAcknowledged(card);
  }

  const api = { sanitizeUsage, usageKey, usageNeedsWarning, usageAcknowledged, needsUsageReview, mixedScriptFields, usageScriptProblems };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VocabularyUsage = api;
})(globalThis);
