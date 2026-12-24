(function (root) {
  function sanitizeUsage(value) {
    if (!value || !['everyday', 'context_dependent', 'not_everyday', 'uncertain'].includes(value.suitability)) return null;
    if (value.version !== undefined && value.version !== 2) return null;
    const note = String(value.note || '').trim();
    const register = String(value.register || '').trim();
    if (!note || !register) return null;
    const alternative = Object.fromEntries(['nativeScript', 'romanization', 'translation'].map((key) => [key, String(value.alternative?.[key] || '').trim()]));
    if (Object.values(alternative).some(Boolean) && !Object.values(alternative).every(Boolean)) return null;
    alternative.romanization = alternative.romanization.toLocaleLowerCase('en');
    const suitability = value.suitability === 'everyday' && !['common', 'casual'].includes(register) ? 'context_dependent' : value.suitability;
    return { version: 2, suitability, register, note, alternative };
  }

  function usageKey(value) {
    const usage = sanitizeUsage(value);
    return usage ? JSON.stringify(usage) : 'unchecked';
  }

  function usageNeedsWarning(value) {
    const usage = sanitizeUsage(value);
    return Boolean(usage && usage.suitability !== 'everyday');
  }

  function usageAcknowledged(card) {
    return card.usageAcknowledgedKey === usageKey(card.usage);
  }

  function needsUsageReview(card) {
    return (!sanitizeUsage(card.usage) || usageNeedsWarning(card.usage)) && !usageAcknowledged(card);
  }

  const api = { sanitizeUsage, usageKey, usageNeedsWarning, usageAcknowledged, needsUsageReview };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VocabularyUsage = api;
})(globalThis);
