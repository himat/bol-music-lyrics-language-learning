const test = require('node:test');
const assert = require('node:assert/strict');
const { createCoach, extractOutputText, extractCompleteArrayObjects, planAnalysis, analysisSchema, translationSchema, flashcardExamplesSchema, lyricChatSchema, trimChatHistory, lexicalWords, findMissingGlosses, mergeGlossCorrections, findMissingExampleGlosses, mergeExampleGlossCorrections, reconcileTargetLanguageFits, retryTransientAnalysis } = require('../src/coach');
const { findIncompleteAnalysisLines } = require('../src/coach');

test('backfills source lyric hovers using contextual translations without rewriting the lyric', async (t) => {
  const sources = [{ text: 'मेरे हमसफ़र', translation: 'My companion', songTitle: 'Humsafar', wordGlosses: [{ word: 'मेरे', romanization: 'mere', meaning: 'my' }] }];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls += 1;
    const input = JSON.parse(JSON.parse(options.body).input);
    assert.deepEqual(input.examples, [{ index: 0, text: sources[0].text, words: ['हमसफ़र'], translation: 'My companion' }]);
    return { ok: true, json: async () => ({ output_text: JSON.stringify({ examples: [{ index: 0, wordGlosses: [{ word: 'हमसफ़र', romanization: 'humsafar', meaning: 'companion' }] }] }) }) };
  });
  const coach = createCoach({ apiKey: 'test', targetLanguage: 'Hindi' });
  const result = await coach.addSourceGlosses(sources);
  assert.equal(result[0].text, sources[0].text);
  assert.equal(result[0].songTitle, 'Humsafar');
  assert.equal(result[0].wordGlosses.length, 2);
  assert.deepEqual(await coach.addSourceGlosses(result), result);
  assert.equal(calls, 1);
});

test('rejects incomplete source hovers so the UI can retry instead of silently leaving words untranslated', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ output_text: JSON.stringify({ examples: [] }) }) }));
  await assert.rejects(createCoach({ apiKey: 'test' }).addSourceGlosses([{ text: 'मेरे हमसफ़र' }]), /missing or malformed/);
});

test('detects empty cached sentence analysis without rejecting explained vocalizations or music markers', () => {
  const sources = [
    { index: 0, text: 'तू पास है, मेरे पास है ऐसे' },
    { index: 1, text: 'Ooh-ooh' },
    { index: 2, text: '♪' },
    { index: 3, text: 'Another sentence' },
    { index: 4, text: 'Missing line' },
  ];
  const cached = { lines: [
    { index: 0, language: '', translation: '', targetLanguageFit: 'unclear', explanation: '' },
    { index: 1, language: 'unclear', translation: '', targetLanguageFit: 'unclear', explanation: 'A non-lexical vocalization.' },
    { index: 2, language: '', translation: '' },
    { index: 3, language: 'English', translation: ' ' },
  ] };
  assert.deepEqual(findIncompleteAnalysisLines(sources, cached).map((line) => line.index), [0, 3, 4]);
});

test('repairs blank Saiyaara analysis before publishing and reuses it for repeated lyrics', async (t) => {
  const source = 'तू पास है, मेरे पास है ऐसे';
  const requests = [];
  const progress = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request.text.format.name);
    const repaired = request.text.format.name === 'song_language_coach_line_repair';
    return { ok: true, json: async () => ({ output_text: JSON.stringify({ language: 'Hindi', summary: '', lines: [{
      index: 0, nativeScript: repaired ? source : '', language: repaired ? 'Hindi' : '',
      translation: repaired ? 'You are close, close to me like this.' : '',
      targetLanguageFit: repaired ? 'target' : 'unclear', explanation: '',
      wordGlosses: repaired ? lexicalWords(source).map((word) => ({ word, romanization: 'word', meaning: 'meaning' })) : [],
      dailyAlternativeWordGlosses: [],
    }] }) }) };
  });
  const result = await createCoach({ apiKey: 'test', targetLanguage: 'Hindi' }).analyze({
    track: { title: 'Saiyaara' }, lines: [{ index: 0, text: source }, { index: 2, text: source }],
  }, (event) => progress.push(event));
  assert.deepEqual(requests, ['song_language_coach', 'song_language_coach_line_repair']);
  assert.ok(progress.every((event) => event.lines.every((line) => line.language === 'Hindi' && line.translation)));
  assert.deepEqual(result.lines.map((line) => [line.index, line.language]), [[0, 'Hindi'], [2, 'Hindi']]);
});

test('does not accept a repair that returns another empty analysis', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ output_text: JSON.stringify({
    language: 'Hindi', lines: [{ index: 0, language: '', translation: '' }],
  }) }) }));
  const progress = [];
  await assert.rejects(createCoach({ apiKey: 'test' }).analyze({ track: {}, lines: [{ index: 0, text: 'A meaningful sentence' }] }, (event) => progress.push(event)), /incomplete analysis/);
  assert.ok(progress.every((event) => event.lines.length === 0));
});

test('extracts text from a raw Responses API payload', () => {
  const response = {
    output: [{
      type: 'message',
      content: [
        { type: 'output_text', text: '{"language":"Punjabi"}' },
        { type: 'refusal', refusal: '' },
      ],
    }],
  };
  assert.equal(extractOutputText(response), '{"language":"Punjabi"}');
});

test('supports the SDK output_text convenience property', () => {
  assert.equal(extractOutputText({ output_text: 'hello' }), 'hello');
});

test('lyric chat sends surrounding lyrics without internal line IDs', async () => {
  const originalFetch = global.fetch;
  let sent;
  global.fetch = async (_url, options) => {
    sent = JSON.parse(JSON.parse(options.body).input);
    return { ok: true, json: async () => ({ output_text: JSON.stringify({ answer: 'Explanation', languageBlocks: [] }) }) };
  };
  try {
    const nearby = [36, 37, 38, 39, 41, 42, 43, 44].map((index) => ({ index, text: `line ${index}`, translation: 'meaning' }));
    await createCoach({ apiKey: 'test' }).answerLyricQuestion({ track: {}, focus: { index: 40, text: 'selected' }, nearby, history: [], question: 'What does this mean?' });
    assert.equal(sent.nearby.length, 8);
    assert.equal(sent.focus.index, undefined);
    assert.ok(sent.nearby.every((line) => !Object.hasOwn(line, 'index')));
    assert.equal(sent.nearby[0].position, 'Before the selected lyric');
    assert.equal(sent.nearby[7].position, 'After the selected lyric');
    assert.equal(sent.nearby[7].translation, 'meaning');
  } finally { global.fetch = originalFetch; }
});

test('vocabulary chat includes the saved word, examples, source context and its own conversation', async (t) => {
  let sent;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    sent = JSON.parse(JSON.parse(options.body).input);
    return { ok: true, json: async () => ({ output_text: JSON.stringify({ answer: 'It has several meanings.', languageBlocks: [{ label: 'Example', nativeScript: 'पक्की दोस्ती', romanization: 'pakki dosti', translation: 'strong friendship' }] }) }) };
  });
  const card = { word: 'पक्की', nativeScript: 'पक्की', romanization: 'pakki', meaning: 'strong', language: 'Hindi', kind: 'word', contexts: [{ text: 'पक्की यारियों में', songTitle: 'Dil Diyan Gallan' }], examples: [{ text: 'पक्की दोस्ती', romanization: 'pakki dosti', translation: 'strong friendship' }] };
  const history = [{ role: 'user', content: 'What does it mean?' }, { role: 'assistant', content: 'Strong in this context.' }];
  const reply = await createCoach({ apiKey: 'test' }).answerVocabularyQuestion({ card, history, question: 'What are its other meanings?' });
  assert.equal(sent.focus.nativeScript, 'पक्की');
  assert.equal(sent.focus.translation, 'strong');
  assert.deepEqual(sent.vocabulary.contexts, card.contexts);
  assert.deepEqual(sent.vocabulary.examples, card.examples);
  assert.deepEqual(sent.conversation, history);
  assert.equal(sent.question, 'What are its other meanings?');
  assert.deepEqual(sent.track, { title: '', artist: '' });
  assert.equal(reply.languageBlocks[0].romanization, 'pakki dosti');
});

test('publishes the current line and repeated occurrences before slower batches finish', async () => {
  const originalFetch = global.fetch;
  let releaseSlow;
  const slow = new Promise((resolve) => { releaseSlow = resolve; });
  let signalProgress;
  const firstProgress = new Promise((resolve) => { signalProgress = resolve; });
  const requests = [];
  let active = 0;
  let maxActive = 0;
  global.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const input = JSON.parse(request.input);
    requests.push(input.lines.map((line) => line.index));
    maxActive = Math.max(maxActive, ++active);
    if (input.lines[0].index !== 7) await slow;
    active -= 1;
    return { ok: true, json: async () => ({ output_text: JSON.stringify({
      language: 'Hindi', summary: '', lines: input.lines.map(({ index, text }) => ({
        index, language: 'Hindi', translation: text, wordGlosses: [{ word: text, romanization: text, meaning: text }],
      })),
    }) }) };
  };
  const lines = Array.from({ length: 24 }, (_, index) => ({ index, text: `word${index}` }));
  lines.push({ index: 24, text: 'word7' });
  let finished = false;
  try {
    const pending = createCoach({ apiKey: 'test' }).analyze({ track: {}, lines, priorityIndex: 24 }, (progress) => signalProgress(progress));
    pending.then(() => { finished = true; });
    const progress = await firstProgress;
    assert.deepEqual(requests[0], [7]);
    assert.equal(finished, false);
    assert.deepEqual(progress.lines.map(({ index }) => index), [7, 24]);
    assert.equal(progress.total, 25);
    releaseSlow();
    const result = await pending;
    assert.equal(result.lines.length, 25);
    assert.ok(maxActive <= 3);
  } finally { releaseSlow(); global.fetch = originalFetch; }
});

test('publishes usable coaching before waiting for missing gloss repairs', async () => {
  const originalFetch = global.fetch;
  let releaseRepair;
  const repairWait = new Promise((resolve) => { releaseRepair = resolve; });
  const progress = [];
  global.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    if (request.text.format.name === 'missing_word_glosses') {
      assert.equal(progress.length, 1);
      await repairWait;
      return { ok: true, json: async () => ({ output_text: JSON.stringify({ lines: [
        { index: 0, wordGlosses: [{ word: 'hello', romanization: 'hello', meaning: 'greeting' }], dailyAlternativeWordGlosses: [] },
      ] }) }) };
    }
    return { ok: true, json: async () => ({ output_text: JSON.stringify({
      language: 'English', summary: '', lines: [{ index: 0, language: 'English', translation: 'hello', wordGlosses: [], dailyAlternativeWordGlosses: [] }],
    }) }) };
  };
  try {
    const pending = createCoach({ apiKey: 'test' }).analyze({ track: {}, lines: [{ index: 0, text: 'hello' }] }, (event) => {
      progress.push(event);
      if (progress.length === 1) releaseRepair();
    });
    const result = await pending;
    assert.equal(progress.length, 2);
    assert.equal(result.lines[0].wordGlosses[0].meaning, 'greeting');
  } finally { releaseRepair(); global.fetch = originalFetch; }
});

test('keeps publishing successful batches when another batch fails', async () => {
  const originalFetch = global.fetch;
  const progress = [];
  global.fetch = async (_url, options) => {
    const { lines } = JSON.parse(JSON.parse(options.body).input);
    if (lines[0].index === 0) return { ok: false, status: 400, json: async () => ({ error: { message: 'Batch rejected' } }) };
    return { ok: true, json: async () => ({ output_text: JSON.stringify({ language: 'Hindi', summary: '',
      lines: lines.map(({ index, text }) => ({ index, language: 'Hindi', translation: text, wordGlosses: [{ word: text }] })),
    }) }) };
  };
  try {
    const lines = Array.from({ length: 13 }, (_, index) => ({ index, text: `word${index}` }));
    await assert.rejects(createCoach({ apiKey: 'test' }).analyze({ track: {}, lines }, (event) => progress.push(event)), /Batch rejected/);
    assert.equal(progress.at(-1).completed, 7);
    assert.deepEqual(progress.at(-1).lines.map(({ index }) => index), [6, 7, 8, 9, 10, 11, 12]);
  } finally { global.fetch = originalFetch; }
});

test('cancels old analysis without starting queued batches or publishing late progress', async () => {
  const originalFetch = global.fetch;
  const controller = new AbortController();
  let calls = 0;
  const progress = [];
  global.fetch = async (_url, options) => {
    calls += 1;
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
  };
  try {
    const lines = Array.from({ length: 30 }, (_, index) => ({ index, text: `word${index}` }));
    const pending = createCoach({ apiKey: 'test' }).analyze({ track: {}, lines }, (event) => progress.push(event), controller.signal);
    controller.abort();
    await assert.rejects(pending);
    assert.equal(calls, 3);
    assert.equal(progress.length, 0);
  } finally { controller.abort(); global.fetch = originalFetch; }
});

test('retries one transient analysis failure before succeeding', async () => {
  let attempts = 0;
  const result = await retryTransientAnalysis(async () => {
    attempts += 1;
    if (attempts === 1) throw new DOMException('The operation timed out', 'TimeoutError');
    return 'complete';
  });

  assert.equal(result, 'complete');
  assert.equal(attempts, 2);
});

test('does not retry a permanent analysis failure', async () => {
  let attempts = 0;
  await assert.rejects(() => retryTransientAnalysis(async () => {
    attempts += 1;
    const error = new Error('Incorrect API key');
    error.status = 401;
    throw error;
  }), /Incorrect API key/);
  assert.equal(attempts, 1);
});

test('retries an omitted-line repair failure', async () => {
  let attempts = 0;
  const result = await retryTransientAnalysis(async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error('The language coach skipped lyric line 6.');
      error.transient = true;
      throw error;
    }
    return { index: 5 };
  });

  assert.deepEqual(result, { index: 5 });
  assert.equal(attempts, 2);
});

test('reconciles contradictory language fit values with the selected target', () => {
  const analysis = reconcileTargetLanguageFits({ lines: [
    { index: 0, language: 'Hindi', targetLanguageFit: 'other' },
    { index: 1, language: 'Punjabi', targetLanguageFit: 'target' },
    { index: 2, language: 'Hindi', targetLanguageFit: 'mixed' },
    { index: 3, language: '', targetLanguageFit: 'unclear' },
  ] }, 'Hindi');
  assert.deepEqual(analysis.lines.map((line) => line.targetLanguageFit), ['target', 'other', 'mixed', 'unclear']);
});

test('requires complete normalized vocabulary, word glosses, and three examples', () => {
  assert.deepEqual(flashcardExamplesSchema.required, ['nativeScript', 'romanization', 'meaning', 'language', 'wordGlosses', 'examples', 'usage']);
  assert.deepEqual(flashcardExamplesSchema.properties.wordGlosses.items.required, ['word', 'romanization', 'meaning']);
  assert.equal(flashcardExamplesSchema.properties.examples.minItems, 3);
  assert.equal(flashcardExamplesSchema.properties.examples.maxItems, 3);
  assert.deepEqual(flashcardExamplesSchema.properties.examples.items.required, ['text', 'romanization', 'translation', 'wordGlosses']);
  assert.deepEqual(flashcardExamplesSchema.properties.examples.items.properties.wordGlosses.items.required, ['word', 'romanization', 'meaning']);
});

test('keeps the fast translation response minimal', () => {
  assert.deepEqual(translationSchema.required, ['lines']);
  assert.deepEqual(translationSchema.properties.lines.items.required, ['index', 'translation']);
  assert.deepEqual(Object.keys(translationSchema.properties.lines.items.properties), ['index', 'translation']);
});

test('extracts only complete translation objects from streamed structured output', () => {
  const partial = '{"lines":[{"index":0,"translation":"Hello, {friend} — \\"yes\\"."},{"index":1,"translation":"Still arriv';
  assert.deepEqual(extractCompleteArrayObjects(partial, 'lines'), [
    { index: 0, translation: 'Hello, {friend} — "yes".' },
  ]);
});

test('streams completed translations before returning the full song', async () => {
  const originalFetch = global.fetch;
  const encoder = new TextEncoder();
  const deltas = [
    '{"lines":[{"index":0,"translation":"First"}',
    ',{"index":1,"translation":"Chorus"}]}',
  ];
  global.fetch = async (_url, options) => {
    assert.equal(JSON.parse(options.body).stream, true);
    return new Response(new ReadableStream({
      start(controller) {
        for (const delta of deltas) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`));
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'response.completed' })}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const progress = [];
    const result = await createCoach({ apiKey: 'test', model: 'gpt-4o-mini', targetLanguage: 'Hindi' }).translate({
      track: { title: 'Test', artist: 'Singer' },
      lines: [{ index: 0, text: 'first' }, { index: 1, text: 'chorus' }, { index: 2, text: 'chorus' }],
    }, (update) => progress.push(update.lines));
    assert.deepEqual(progress, [
      [{ index: 0, translation: 'First' }],
      [{ index: 1, translation: 'Chorus' }, { index: 2, translation: 'Chorus' }],
    ]);
    assert.deepEqual(result.lines, [
      { index: 0, translation: 'First' },
      { index: 1, translation: 'Chorus' },
      { index: 2, translation: 'Chorus' },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('deduplicates repeated chorus lines and creates small batches', () => {
  const plan = planAnalysis([
    { index: 0, text: 'first' },
    { index: 1, text: 'chorus' },
    { index: 2, text: 'chorus' },
    { index: 3, text: 'last' },
  ], 2);
  assert.deepEqual(plan.uniqueChunks, [
    [{ index: 0, text: 'first' }, { index: 1, text: 'chorus' }],
    [{ index: 3, text: 'last' }],
  ]);
  assert.deepEqual(plan.originals[2], { index: 2, canonicalIndex: 1 });
});

test('uses six-line batches and deduplicates cosmetic lyric differences', () => {
  const lines = Array.from({ length: 8 }, (_, index) => ({ index, text: `line ${index}` }));
  lines.push({ index: 8, text: '  LINE 1  ' });
  lines.push({ index: 9, text: 'line 2 ,' });
  lines.push({ index: 10, text: 'line 2,' });
  const plan = planAnalysis(lines);
  assert.equal(plan.uniqueChunks[0].length, 6);
  assert.equal(plan.uniqueChunks[1].length, 3);
  assert.equal(plan.originals[8].canonicalIndex, 1);
  assert.equal(plan.originals[10].canonicalIndex, 9);
});

test('requires a per-line language and target-language fit', () => {
  const lineSchema = analysisSchema.properties.lines.items;
  assert.ok(lineSchema.required.includes('language'));
  assert.ok(lineSchema.required.includes('targetLanguageFit'));
  assert.ok(lineSchema.required.includes('wordGlosses'));
  assert.ok(lineSchema.required.includes('nativeScript'));
  assert.ok(lineSchema.required.includes('romanization'));
  assert.ok(lineSchema.required.includes('dailyAlternativeWordGlosses'));
  assert.ok(lineSchema.properties.wordGlosses.items.required.includes('romanization'));
  assert.deepEqual(lineSchema.properties.targetLanguageFit.enum, ['target', 'mixed', 'other', 'unclear']);
});

test('keeps only recent valid turns for lyric chat context', () => {
  const messages = [
    { role: 'system', content: 'ignore' },
    { role: 'user', content: '  first  ' },
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: '' },
    { role: 'user', content: 'latest' },
  ];
  assert.deepEqual(trimChatHistory(messages, 2), [
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: 'latest' },
  ]);
  assert.deepEqual(lyricChatSchema.required, ['answer', 'languageBlocks']);
  assert.equal(lyricChatSchema.additionalProperties, false);
  assert.deepEqual(lyricChatSchema.properties.languageBlocks.items.required, ['label', 'nativeScript', 'romanization', 'translation']);
});

test('finds every lyric word missing from model glosses', () => {
  assert.deepEqual(lexicalWords('हाँ, मेरी अखियों से अखियाँ मिला ले'), ['हाँ', 'मेरी', 'अखियों', 'से', 'अखियाँ', 'मिला', 'ले']);
  assert.deepEqual(findMissingGlosses(
    [{ index: 4, text: 'हाँ, मेरी अखियों से अखियाँ मिला ले' }],
    [{ index: 4, wordGlosses: [
      { word: 'हाँ' }, { word: 'मेरी' }, { word: 'से' }, { word: 'मिला' }, { word: 'ले' },
    ] }],
  ), [{ index: 4, text: 'हाँ, मेरी अखियों से अखियाँ मिला ले', words: ['अखियों', 'अखियाँ'], dailyAlternative: '', dailyAlternativeWords: [] }]);
});

test('merges correction glosses into their analyzed lines', () => {
  const batch = { lines: [{ index: 2, wordGlosses: [{ word: 'मेरी' }], dailyAlternativeWordGlosses: [] }] };
  const correction = { lines: [{ index: 2, wordGlosses: [{ word: 'अखियों', romanization: 'akhiyon', meaning: 'eyes' }], dailyAlternativeWordGlosses: [{ word: 'आँखों', romanization: 'aankhon', meaning: 'eyes' }] }] };
  assert.deepEqual(mergeGlossCorrections(batch, correction).lines[0].wordGlosses, [
    { word: 'मेरी' },
    { word: 'अखियों', romanization: 'akhiyon', meaning: 'eyes' },
  ]);
  assert.deepEqual(mergeGlossCorrections(batch, correction).lines[0].dailyAlternativeWordGlosses, [
    { word: 'आँखों', romanization: 'aankhon', meaning: 'eyes' },
  ]);
});

test('finds missing daily-alternative glosses', () => {
  assert.deepEqual(findMissingGlosses(
    [{ index: 7, text: 'poetic line' }],
    [{ index: 7, wordGlosses: [{ word: 'poetic' }, { word: 'line' }], dailyAlternative: 'मेरी आँखों में देखो', dailyAlternativeWordGlosses: [{ word: 'मेरी' }] }],
  )[0].dailyAlternativeWords, ['आँखों', 'में', 'देखो']);
});

test('repairs helper words omitted from generated example glosses', () => {
  const generated = { examples: [{
    text: 'तुम मेरी जानाँ हो।',
    wordGlosses: [{ word: 'तुम' }, { word: 'मेरी' }, { word: 'जानाँ' }],
  }] };
  assert.deepEqual(findMissingExampleGlosses(generated.examples), [
    { index: 0, text: 'तुम मेरी जानाँ हो।', words: ['हो'] },
  ]);
  assert.deepEqual(mergeExampleGlossCorrections(generated, {
    examples: [{ index: 0, wordGlosses: [{ word: 'हो', romanization: 'ho', meaning: 'are' }] }],
  }).examples[0].wordGlosses.at(-1), { word: 'हो', romanization: 'ho', meaning: 'are' });
});
