(function (root) {
  function sanitizeUsage(value) {
    if (!value || !['everyday', 'context_dependent', 'not_everyday', 'uncertain'].includes(value.suitability)) return null;
    if (value.version !== undefined && value.version !== 3) return null;
    if (!['none', 'literary', 'rare_or_archaic', 'specialized_meaning', 'regional', 'uncertain'].includes(value.warningReason)) return null;
    const note = String(value.note || '').trim();
    const register = String(value.register || '').trim();
    if (!note || !register) return null;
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

  const api = { sanitizeUsage, usageKey, usageNeedsWarning, usageAcknowledged, needsUsageReview };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VocabularyUsage = api;
})(globalThis);
