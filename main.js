const { app, BrowserWindow, ipcMain, safeStorage, shell, Menu, MenuItem } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { getSpotifyState, controlSpotify, seekSpotify, playSpotifyTrack } = require('./src/spotify');
const { fetchLyrics, fetchAlternateLyrics } = require('./src/lyrics');
const { createCoach, reconcileTargetLanguageFits, findIncompleteAnalysisLines } = require('./src/coach');
const { analysisCacheKey, readAnalysisCache, writeAnalysisCache } = require('./src/analysis-cache');
const { readFlashcards, consolidateFlashcards, upsertFlashcard, deleteFlashcard, reviewFlashcard, updateVocabularyUsage, acknowledgeVocabularyUsage, updateSourceGlosses } = require('./src/flashcards');
const { sanitizeUsage } = require('./src/vocabulary-usage');
const { shuffledVocabulary, eligibleForDialogue, validateDialogue } = require('./src/dialogue-practice');
const { normalizeStudyState, ratingIntervals } = require('./src/spaced-repetition');

let mainWindow;
let flashcardWriteQueue = Promise.resolve();
const vocabularyUsageChecks = new Map();

async function checkSavedVocabularyUsage(id, existingSettings) {
  if (vocabularyUsageChecks.has(id)) return vocabularyUsageChecks.get(id);
  const pending = (async () => {
    const store = await readFlashcards(flashcardsPath());
    const card = store.cards.find((item) => item.id === id || item.mergedIds?.includes(id));
    if (!card) throw new Error('Vocabulary not found.');
    if (sanitizeUsage(card.usage)) return presentFlashcardResult({ card, cards: store.cards });
    const settings = existingSettings || await loadSettings();
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to check everyday usage.');
    const usage = await createCoach({ ...settings, apiKey }).assessVocabularyUsage(card);
    return serializeFlashcardWrite(async () => presentFlashcardResult(await updateVocabularyUsage(flashcardsPath(), id, usage)));
  })();
  vocabularyUsageChecks.set(id, pending);
  try { return await pending; } finally { vocabularyUsageChecks.delete(id); }
}
const translationControllers = new WeakMap();
const analysisControllers = new WeakMap();

function recordAnalysisTiming(requestId, stage, startedAt, counts = {}) {
  const entry = { at: new Date().toISOString(), requestId, stage, elapsedMs: Date.now() - startedAt, ...counts };
  // Local diagnostics contain only timing and counts, never lyrics, prompts, or credentials.
  fs.appendFile(path.join(app.getPath('userData'), 'analysis-timings.jsonl'), `${JSON.stringify(entry)}\n`).catch(() => {});
}

// Keep the concise macOS menu-bar name while the packaged .app uses the
// descriptive CFBundleDisplayName configured for Finder.
app.setName('Bol');

function installApplicationMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: 'Bol',
      submenu: [
        { role: 'about', label: 'About Bol' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Bol' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Bol' },
      ],
    },
    { role: 'fileMenu' },
    { role: 'editMenu', id: 'edit' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    { role: 'help' },
  ]);
  menu.getMenuItemById('edit').submenu.append(new MenuItem({ type: 'separator' }));
  menu.getMenuItemById('edit').submenu.append(new MenuItem({ label: 'Find in Lyrics…', accelerator: 'CmdOrCtrl+F', click: () => mainWindow?.webContents.send('lyrics:find') }));
  Menu.setApplicationMenu(menu);
}

function configPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function analysisCachePath() {
  return path.join(app.getPath('userData'), 'analysis-cache');
}

function flashcardsPath() {
  return path.join(app.getPath('userData'), 'flashcards.json');
}

function serializeFlashcardWrite(operation) {
  const result = flashcardWriteQueue.then(operation, operation);
  flashcardWriteQueue = result.catch(() => {});
  return result;
}

function presentFlashcard(card) {
  const study = normalizeStudyState(card.study);
  return {
    ...card,
    study,
    ratingIntervals: Object.fromEntries(Object.entries(ratingIntervals(study)).map(([rating, interval]) => [rating, interval.label])),
  };
}

function presentFlashcardResult(result) {
  return { ...result, card: presentFlashcard(result.card), cards: result.cards.map(presentFlashcard) };
}

async function loadSettings() {
  const defaults = { model: 'gpt-4o-mini', targetLanguage: 'Hindi', apiKey: '', apiKeyStatus: 'missing' };
  let stored;
  try {
    stored = JSON.parse(await fs.readFile(configPath(), 'utf8'));
  } catch {
    return defaults;
  }

  const settings = { ...defaults, ...stored };
  delete settings.encryptedApiKey;
  if (!stored.encryptedApiKey) return settings;
  if (!safeStorage.isEncryptionAvailable()) {
    return { ...settings, apiKey: '', apiKeyStatus: 'unreadable' };
  }

  try {
    return {
      ...settings,
      apiKey: safeStorage.decryptString(Buffer.from(stored.encryptedApiKey, 'base64')),
      apiKeyStatus: 'saved',
    };
  } catch {
    return { ...settings, apiKey: '', apiKeyStatus: 'unreadable' };
  }
}

async function saveSettings(next) {
  const value = {
    model: String(next.model || 'gpt-4o-mini').trim(),
    targetLanguage: String(next.targetLanguage || 'Hindi').trim(),
  };
  if (next.apiKey && safeStorage.isEncryptionAvailable()) {
    value.encryptedApiKey = safeStorage.encryptString(String(next.apiKey).trim()).toString('base64');
  }
  await fs.mkdir(path.dirname(configPath()), { recursive: true });
  await fs.writeFile(configPath(), JSON.stringify(value, null, 2));
  return { ...value, apiKey: next.apiKey ? 'saved' : '' };
}

function apiKeyFor(settings, missingMessage) {
  const apiKey = settings.apiKey || process.env.OPENAI_API_KEY;
  if (apiKey) return apiKey;
  if (settings.apiKeyStatus === 'unreadable') {
    throw new Error('Bol found your saved API key, but macOS can no longer decrypt it. Open Settings and enter the key again.');
  }
  throw new Error(missingMessage);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1040,
    minHeight: 680,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 17 },
    backgroundColor: '#10100f',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
}

app.whenReady().then(() => {
  installApplicationMenu();
  ipcMain.handle('spotify:state', () => getSpotifyState());
  ipcMain.handle('spotify:control', (_event, action) => controlSpotify(action));
  ipcMain.handle('spotify:seek', (_event, positionMs, shouldPlay) => seekSpotify(positionMs, shouldPlay));
  ipcMain.handle('spotify:play-track', (_event, spotifyUrl, positionMs) => playSpotifyTrack(spotifyUrl, positionMs));
  ipcMain.handle('lyrics:fetch', async (event, track) => {
    analysisControllers.get(event.sender)?.abort();
    const settings = await loadSettings();
    return fetchLyrics(track, settings.targetLanguage);
  });
  ipcMain.handle('lyrics:alternate', async (event, { track, excludedIds, currentLines }) => {
    const settings = await loadSettings();
    const lyrics = await fetchAlternateLyrics(track, settings.targetLanguage, { excludedIds, currentLines });
    return lyrics;
  });
  ipcMain.handle('coach:translate', async (event, payload) => {
    const { requestId, ...translationPayload } = payload;
    translationControllers.get(event.sender)?.abort();
    translationControllers.delete(event.sender);
    const settings = await loadSettings();
    const fullKey = analysisCacheKey({ ...translationPayload, model: settings.model, targetLanguage: settings.targetLanguage });
    const fullAnalysis = await readAnalysisCache(analysisCachePath(), fullKey);
    if (fullAnalysis && !findIncompleteAnalysisLines(translationPayload.lines, fullAnalysis).length) return { lines: fullAnalysis.lines.map(({ index, translation }) => ({ index, translation })) };
    const key = analysisCacheKey({ ...translationPayload, model: settings.model, targetLanguage: settings.targetLanguage, purpose: 'translation' });
    const cached = await readAnalysisCache(analysisCachePath(), key);
    if (cached) return cached;
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to translate this song.');
    const controller = new AbortController();
    translationControllers.set(event.sender, controller);
    try {
      const translations = await createCoach({ ...settings, apiKey }).translate(translationPayload, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('coach:translation-progress', { requestId, ...progress });
      }, controller.signal);
      await writeAnalysisCache(analysisCachePath(), key, translations);
      return translations;
    } finally {
      if (translationControllers.get(event.sender) === controller) translationControllers.delete(event.sender);
    }
  });
  ipcMain.handle('coach:analyze', async (event, payload) => {
    analysisControllers.get(event.sender)?.abort();
    const { requestId, priorityIndex, ...analysisPayload } = payload;
    const settings = await loadSettings();
    const key = analysisCacheKey({ ...analysisPayload, model: settings.model, targetLanguage: settings.targetLanguage });
    const cached = await readAnalysisCache(analysisCachePath(), key);
    if (cached && !findIncompleteAnalysisLines(analysisPayload.lines, cached).length) return reconcileTargetLanguageFits(cached, settings.targetLanguage);
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to translate and explain this song.');
    const controller = new AbortController();
    analysisControllers.set(event.sender, controller);
    const startedAt = Date.now();
    recordAnalysisTiming(requestId, 'started', startedAt);
    try {
      const analysis = reconcileTargetLanguageFits(
        await createCoach({ ...settings, apiKey }).analyze({ ...analysisPayload, priorityIndex }, (progress) => {
          recordAnalysisTiming(requestId, 'progress', startedAt, { completed: progress.completed, total: progress.total });
          if (!event.sender.isDestroyed()) event.sender.send('coach:analysis-progress', {
            requestId, ...progress, lines: reconcileTargetLanguageFits({ lines: progress.lines }, settings.targetLanguage).lines,
          });
        }, controller.signal),
        settings.targetLanguage,
      );
      await writeAnalysisCache(analysisCachePath(), key, analysis);
      recordAnalysisTiming(requestId, 'complete', startedAt);
      return analysis;
    } catch (error) {
      recordAnalysisTiming(requestId, controller.signal.aborted ? 'canceled' : 'failed', startedAt);
      throw error;
    } finally {
      if (analysisControllers.get(event.sender) === controller) analysisControllers.delete(event.sender);
    }
  });
  ipcMain.handle('coach:chat', async (_event, payload) => {
    const settings = await loadSettings();
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to ask questions about lyrics.');
    return createCoach({ ...settings, apiKey }).answerLyricQuestion(payload);
  });
  ipcMain.handle('flashcards:list', () => serializeFlashcardWrite(async () => (await consolidateFlashcards(flashcardsPath())).cards.map(presentFlashcard)));
  ipcMain.handle('vocabulary:chat', async (_event, { cardId, history, question }) => {
    const card = (await readFlashcards(flashcardsPath())).cards.find((item) => item.id === cardId || item.mergedIds?.includes(cardId));
    if (!card) throw new Error('This saved word or phrase could not be found.');
    const settings = await loadSettings();
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to ask about your vocabulary.');
    return createCoach({ ...settings, apiKey }).answerVocabularyQuestion({ card, history, question });
  });
  ipcMain.handle('flashcards:save', (_event, payload) => serializeFlashcardWrite(async () => presentFlashcardResult(await upsertFlashcard(flashcardsPath(), payload))));
  ipcMain.handle('vocabulary:source-glosses', async (_event, id) => {
    const card = (await readFlashcards(flashcardsPath())).cards.find((item) => item.id === id || item.mergedIds?.includes(id));
    if (!card) throw new Error('Vocabulary not found.');
    const settings = await loadSettings();
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to add source lyric word meanings.');
    const contexts = await createCoach({ ...settings, apiKey }).addSourceGlosses(card.contexts || []);
    return serializeFlashcardWrite(async () => presentFlashcardResult(await updateSourceGlosses(flashcardsPath(), id, contexts)));
  });
  ipcMain.handle('flashcards:examples', async (_event, payload) => {
    const settings = await loadSettings();
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to generate conversation examples.');
    const generated = await createCoach({ ...settings, apiKey }).generateFlashcardExamples(payload);
    return serializeFlashcardWrite(async () => presentFlashcardResult(await upsertFlashcard(flashcardsPath(), {
      ...payload,
      nativeScript: generated.nativeScript,
      romanization: generated.romanization,
      meaning: generated.meaning,
      language: generated.language,
      wordGlosses: generated.wordGlosses,
      examples: generated.examples,
      usage: generated.usage,
    })));
  });
  ipcMain.handle('vocabulary:usage', (_event, id) => checkSavedVocabularyUsage(id));
  ipcMain.handle('vocabulary:acknowledge-usage', (_event, id, acknowledged) => serializeFlashcardWrite(async () => presentFlashcardResult(await acknowledgeVocabularyUsage(flashcardsPath(), id, acknowledged))));
  ipcMain.handle('vocabulary:dialogue', async (_event, { includeAcknowledged = false } = {}) => {
    const settings = await loadSettings();
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to generate practice dialogues.');
    const language = settings.targetLanguage || 'Hindi';
    const pool = shuffledVocabulary((await readFlashcards(flashcardsPath())).cards, language).slice(0, 18);
    if (!pool.length) throw new Error(`Save some ${language} vocabulary first.`);
    const selected = [];
    let checkFailure = '';
    for (let index = 0; index < pool.length && selected.length < 6; index += 3) {
      const checked = await Promise.allSettled(pool.slice(index, index + 3).map((card) => checkSavedVocabularyUsage(card.id, settings)));
      for (const result of checked) {
        if (result.status === 'fulfilled' && eligibleForDialogue(result.value.card, includeAcknowledged)) selected.push(result.value.card);
        if (result.status === 'rejected') checkFailure = result.reason?.message || 'Usage check failed.';
      }
    }
    if (!selected.length) throw new Error(checkFailure || 'No everyday vocabulary is ready for dialogue practice. Review the usage notes, or choose to include vocabulary you have accepted.');
    const cards = selected.slice(0, 6);
    const dialogue = validateDialogue(await createCoach({ ...settings, apiKey }).generateVocabularyDialogue(cards), cards);
    return { ...dialogue, language, createdAt: new Date().toISOString(), cards: (await readFlashcards(flashcardsPath())).cards.map(presentFlashcard) };
  });
  ipcMain.handle('vocabulary:dialogue-glosses', async (_event, dialogue) => {
    const settings = await loadSettings();
    const apiKey = apiKeyFor(settings, 'Add an OpenAI API key in Settings to add word meanings.');
    return createCoach({ ...settings, apiKey }).addDialogueGlosses(dialogue);
  });
  ipcMain.handle('flashcards:delete', (_event, id) => serializeFlashcardWrite(async () => (await deleteFlashcard(flashcardsPath(), id)).map(presentFlashcard)));
  ipcMain.handle('flashcards:review', (_event, id, rating) => serializeFlashcardWrite(async () => presentFlashcardResult(await reviewFlashcard(flashcardsPath(), id, rating))));
  ipcMain.handle('settings:load', loadSettings);
  ipcMain.handle('settings:save', (_event, settings) => saveSettings(settings));
  ipcMain.handle('external:open', (_event, url) => shell.openExternal(url));
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
