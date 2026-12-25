const elements = Object.fromEntries([
  'sourcePill','sourceLabel','languageLabel','trackTitle','trackArtist','coverArt','playingBars','elapsedTime',
  'trackLanguages','languageDetectionStatus','syncStatus','durationTime','progressFill','spotifyButton','lyricsScroll','emptyState','emptyTitle','emptyMessage','coachPanel','coachBody','coachModeButton','chatModeButton',
  'currentLineDock','translationStatus','analyzeButton','toast','settingsDialog','settingsForm','settingsButton','targetLanguageInput','apiKeyInput','apiKeyStatus',
  'modelInput','apiKeyHelp','homeButton','previousButton','playPauseButton','nextButton','repeatButton',
  'flashcardsButton','flashcardCount','flashcardsDialog','flashcardsCloseButton','browseFlashcardsTab','studyFlashcardsTab',
  'historyButton','historyPopover','historyList','alternateLyricsButton',
  'flashcardsBrowseView','flashcardsStudyView','flashcardsList','flashcardDetail','vocabularyAddForm','vocabularyTextInput','vocabularyLanguageInput','vocabularyAddButton','dialogueFlashcardsTab','flashcardsDialogueView',
].map((id) => [id, document.getElementById(id)]));

const state = {
  track: { isPlaying: false, title: 'Waiting for Spotify', artist: 'Open Spotify to begin', album: '', durationMs: 0, positionMs: 0, observedAt: Date.now(), artworkUrl: '', spotifyUrl: '' },
  lyrics: { synced: false, lines: [] }, translations: new Map(), analysis: null, activeIndex: -1, hoveredIndex: null,
  mode: 'waiting', settings: { targetLanguage: 'Hindi', model: 'gpt-4o-mini', apiKey: '' },
  lastRealTrackKey: '', positionBase: 0, positionObservedAt: Date.now(), toastTimer: null,
  loadToken: 0, translationRequestId: '', userBrowsing: false, programmaticScroll: false, browseTimer: null,
  isAnalyzing: false, analysisRequestId: '', analysisError: '', analysisStartedAt: 0, analysisTimer: null, spotifyPollInFlight: false,
  repeatMode: 'off', repeatRestarting: false,
  alternateLyricsBusy: false, triedLyricsIds: [],
  flashcards: [], selectedFlashcardId: null, flashcardMode: 'browse', currentStudyCardId: null, studyRevealed: false,
  flashcardGenerationKeys: new Set(), flashcardGlossAttemptedKeys: new Set(), studyRatingInFlight: false,
  coachMode: 'coach', coachIndex: -1, coachPinned: false,
  chats: {}, chatSending: false, chatError: '',
  vocabularyChats: {}, vocabularyChatOpen: false, vocabularyChatRequests: new Map(),
  vocabularyUsageRequests: new Map(),
  practiceDialogue: null, dialogueGenerating: false, dialogueError: '', dialogueIncludeAcknowledged: false, dialogueRomanization: true, dialogueEnglish: true,
  dialogueGlossesLoading: false, dialogueGlossesError: '',
  recentTracks: [], historyPlaying: false,
};
let spotifyPollTimer = null;
let tickTimer = null;
let coachHoverExitTimer = null;
const lyricSearch = new LyricsSearch({
  pane: elements.lyricsScroll,
  ...Object.fromEntries(Object.entries({ bar: 'lyricsFindBar', input: 'lyricsFindInput', count: 'lyricsFindCount', previous: 'lyricsFindPrevious', next: 'lyricsFindNext', close: 'lyricsFindClose' }).map(([key, id]) => [key, document.getElementById(id)])),
  getLine(index) {
    const line = state.lyrics.lines.find((item) => item.index === index);
    if (!line) return null;
    const analysis = analysisFor(index);
    return { original: displayLyricText(line, analysis), rawOriginal: line.text, translation: translationFor(index), nativeScript: analysis?.nativeScript || '', romanization: analysis?.romanization || '' };
  },
  onNavigate() {
    state.userBrowsing = true;
    state.programmaticScroll = true;
    setTimeout(() => { state.programmaticScroll = false; updateCurrentLineDockVisibility(); }, 100);
  },
  onClose() {
    clearTimeout(state.browseTimer);
    state.browseTimer = setTimeout(() => { state.userBrowsing = false; }, 12000);
  },
});
function openLyricSearch() {
  if (elements.settingsDialog.open || elements.flashcardsDialog.open) return;
  lyricSearch.show();
}
window.bol.onFindLyrics(openLyricSearch);

function trackKey(track) { return `${track.title}::${track.artist}::${track.durationMs}`; }
const chatStorageKey = 'bol:lyric-chats:v1';
const historyStorageKey = 'bol:recent-tracks:v1';

function loadRecentTracks() {
  try {
    const saved = JSON.parse(localStorage.getItem(historyStorageKey) || '[]');
    if (!Array.isArray(saved)) return [];
    const seen = new Set();
    return saved.filter((track) => {
      if (!track || typeof track.title !== 'string' || !track.title.trim()
        || typeof track.artist !== 'string' || typeof track.spotifyUrl !== 'string'
        || !/^spotify:track:[a-zA-Z0-9]+$/.test(track.spotifyUrl) || seen.has(track.spotifyUrl)) return false;
      seen.add(track.spotifyUrl);
      return true;
    }).slice(0, 30);
  } catch { return []; }
}

function rememberTrack(track) {
  if (!track.title || !/^spotify:track:[a-zA-Z0-9]+$/.test(track.spotifyUrl || '')) return;
  const { title, artist, album, spotifyUrl, artworkUrl } = track;
  state.recentTracks = [{ title, artist, album, spotifyUrl, artworkUrl },
    ...state.recentTracks.filter((item) => item.spotifyUrl !== spotifyUrl)].slice(0, 30);
  try { localStorage.setItem(historyStorageKey, JSON.stringify(state.recentTracks)); } catch { /* Keep this session's history if storage is full. */ }
  renderRecentTracks();
}

function renderRecentTracks() {
  elements.historyList.replaceChildren();
  if (!state.recentTracks.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = 'Songs you play while Bol is open will appear here.';
    elements.historyList.append(empty);
    return;
  }
  for (const track of state.recentTracks) {
    const button = document.createElement('button');
    button.className = 'history-song';
    button.disabled = state.historyPlaying;
    button.title = `Play ${track.title} · ${track.artist}`;
    const hasArtwork = typeof track.artworkUrl === 'string' && track.artworkUrl.startsWith('https://');
    const artwork = document.createElement(hasArtwork ? 'img' : 'span');
    artwork.className = 'history-art';
    if (hasArtwork) { artwork.alt = ''; artwork.loading = 'lazy'; artwork.src = track.artworkUrl; }
    const copy = document.createElement('span');
    copy.className = 'history-copy';
    const title = document.createElement('strong');
    title.textContent = track.title;
    const artist = document.createElement('span');
    artist.textContent = track.artist;
    copy.append(title, artist);
    button.append(artwork, copy);
    if (track.spotifyUrl === state.track.spotifyUrl) {
      const current = document.createElement('span');
      current.className = 'history-current';
      current.textContent = 'Current';
      button.append(current);
      button.setAttribute('aria-current', 'true');
    }
    button.addEventListener('click', async () => {
      if (state.historyPlaying) return;
      state.historyPlaying = true;
      renderRecentTracks();
      try {
        await window.bol.spotifyPlayTrack(track.spotifyUrl, 0);
        elements.historyPopover.hidePopover();
        elements.historyButton.focus();
        scheduleSpotifyPoll(0);
      } catch (error) { showToast(error.message || 'Could not play this song in Spotify.'); }
      finally { state.historyPlaying = false; renderRecentTracks(); }
    });
    elements.historyList.append(button);
  }
}

function positionHistoryPopover() {
  const button = elements.historyButton.getBoundingClientRect();
  elements.historyPopover.style.top = `${button.bottom + 8}px`;
  elements.historyPopover.style.left = `${Math.max(16, Math.min(button.right - elements.historyPopover.offsetWidth, window.innerWidth - elements.historyPopover.offsetWidth - 16))}px`;
}

function loadChats() {
  try { return JSON.parse(localStorage.getItem(chatStorageKey) || '{}'); } catch { return {}; }
}

function saveChats() {
  const entries = Object.entries(state.chats)
    .filter(([, chat]) => Array.isArray(chat?.messages) && chat.messages.length)
    .sort(([, left], [, right]) => (right.updatedAt || 0) - (left.updatedAt || 0))
    .slice(0, 20);
  localStorage.setItem(chatStorageKey, JSON.stringify(Object.fromEntries(entries)));
}

function currentChat() {
  const key = trackKey(state.track);
  state.chats[key] ||= { messages: [], draft: '', updatedAt: Date.now() };
  return state.chats[key];
}
function formatTime(ms) { const seconds = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; }
function estimatedPosition() {
  const drift = state.track.isPlaying ? Date.now() - state.positionObservedAt : 0;
  return Math.min(state.track.durationMs || Infinity, state.positionBase + drift);
}

function showToast(message, duration = 3200) {
  elements.toast.textContent = message;
  elements.toast.classList.add('visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => elements.toast.classList.remove('visible'), duration);
}

function updateAnalysisElapsed() {
  if (!state.analysisStartedAt) return;
  const elapsed = Math.max(0, Math.floor((Date.now() - state.analysisStartedAt) / 1000));
  for (const element of document.querySelectorAll('.loading-elapsed')) element.textContent = `${elapsed}s elapsed`;
}

function startAnalysisTimer() {
  clearInterval(state.analysisTimer);
  state.analysisStartedAt = Date.now();
  updateAnalysisElapsed();
  state.analysisTimer = setInterval(updateAnalysisElapsed, 1000);
}

function stopAnalysisTimer() {
  clearInterval(state.analysisTimer);
  state.analysisTimer = null;
  state.analysisStartedAt = 0;
}

function setSource(label, connected) {
  elements.sourceLabel.textContent = label;
  elements.sourcePill.classList.toggle('connected', connected);
}

function renderTrack() {
  renderAlternateLyricsControl();
  const track = state.track;
  elements.trackTitle.textContent = track.title;
  elements.trackArtist.textContent = track.artist + (track.album ? ` · ${track.album}` : '');
  elements.durationTime.textContent = formatTime(track.durationMs);
  elements.playingBars.classList.toggle('paused', !track.isPlaying);
  elements.playPauseButton.innerHTML = track.isPlaying
    ? '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7V5z"/></svg>';
  elements.playPauseButton.setAttribute('aria-label', track.isPlaying ? 'Pause' : 'Play');
  for (const button of [elements.previousButton, elements.playPauseButton, elements.nextButton, elements.repeatButton]) button.disabled = state.mode !== 'spotify';
  renderRepeatControl();
  elements.spotifyButton.hidden = !track.spotifyUrl;
  elements.coverArt.classList.toggle('fallback-cover', !track.artworkUrl);
  elements.coverArt.style.backgroundImage = track.artworkUrl ? `url("${track.artworkUrl.replaceAll('"', '%22')}")` : '';
  elements.coverArt.innerHTML = track.artworkUrl ? '' : '<span>बोल</span>';
  renderTrackLanguages();
}

function renderRepeatControl() {
  const labels = {
    off: 'Repeat off',
    context: 'Repeat playlist or album',
    track: 'Repeat this track',
  };
  const label = labels[state.repeatMode] || labels.off;
  elements.repeatButton.classList.toggle('active', state.repeatMode !== 'off');
  elements.repeatButton.classList.toggle('one', state.repeatMode === 'track');
  elements.repeatButton.setAttribute('aria-label', label);
  elements.repeatButton.title = `${label} · click for next mode`;
}

function renderTrackLanguages() {
  const analyzed = state.analysis?.lines || [];
  const counts = new Map();
  for (const line of analyzed) {
    const language = String(line.language || '').trim();
    if (!language) continue;
    const key = language.toLocaleLowerCase();
    const existing = counts.get(key) || { language, count: 0, fit: line.targetLanguageFit || 'unclear' };
    existing.count += 1;
    if (line.targetLanguageFit === 'target') existing.fit = 'target';
    else if (line.targetLanguageFit === 'mixed' && existing.fit !== 'target') existing.fit = 'mixed';
    counts.set(key, existing);
  }
  const languages = [...counts.values()].sort((a, b) => b.count - a.count);
  elements.trackLanguages.innerHTML = '';
  elements.trackLanguages.hidden = languages.length === 0;
  if (languages.length > 0) elements.languageDetectionStatus.hidden = true;
  for (const item of languages) {
    const pill = document.createElement('span');
    pill.className = `track-language-pill ${item.fit}`;
    const percentage = languages.length > 1 ? ` <em>${Math.round(item.count / analyzed.length * 100)}%</em>` : '';
    pill.innerHTML = `${escapeHTML(item.language)}${percentage}`;
    elements.trackLanguages.appendChild(pill);
  }
}

function analysisFor(index) { return state.analysis?.lines?.find((line) => line.index === index); }
function displayLyricText(line, analysis) {
  const script = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\u0900-\u0dff]/u;
  return !script.test(line.text) && script.test(analysis?.nativeScript || '') ? analysis.nativeScript : line.text;
}
function translationFor(index) { return analysisFor(index)?.translation || state.translations.get(index) || ''; }

function languageLabel(analysis) {
  if (!analysis) return '';
  return analysis.language?.trim() || 'Analysis incomplete';
}

function learningVerdict(analysis) {
  const naturalDailySpeech = analysis.targetLanguageFit === 'target'
    && ['common', 'casual'].includes(analysis.register)
    && !analysis.dailyAlternative;
  if (naturalDailySpeech) {
    return { className: 'learn', title: 'Learn as is', detail: 'Natural for daily speech' };
  }
  const detail = analysis.targetLanguageFit !== 'target'
    ? `${analysis.language || 'Another language'} · not your target language`
    : analysis.dailyAlternative
      ? 'Use the daily alternative below'
      : 'Not natural for everyday conversation';
  return { className: 'adapt', title: 'Don’t learn as is', detail };
}

function normalizedWord(value) {
  return String(value || '').normalize('NFKC').replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '').toLocaleLowerCase();
}

function appendGlossedWords(container, text, analysis, className = 'lyric-word') {
  const glosses = new Map((analysis?.wordGlosses || []).map((gloss) => [normalizedWord(gloss.word), gloss]));
  const segments = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(String(text));
  for (const { segment, isWordLike } of segments) {
    const gloss = isWordLike ? glosses.get(normalizedWord(segment)) : null;
    if (!gloss) {
      container.appendChild(document.createTextNode(segment));
      continue;
    }
    const word = document.createElement('span');
    word.className = className;
    word.textContent = segment;
    const romanization = lowercaseRomanization(gloss.romanization || segment);
    word.dataset.gloss = `${romanization} · ${gloss.meaning}`;
    word.dataset.word = gloss.word || segment;
    word.dataset.romanization = romanization;
    word.dataset.meaning = gloss.meaning || '';
    word.setAttribute('aria-label', `${segment}: ${romanization}; ${gloss.meaning}`);
    container.appendChild(word);
  }
}

function glossedWordsHTML(text, analysis, className) {
  const holder = document.createElement('span');
  appendGlossedWords(holder, text, analysis, className);
  return holder.innerHTML;
}

function positionGlossAbovePointer(word, event) {
  const maxWidth = word.classList.contains('coach-word') ? 210 : 190;
  const horizontalMargin = maxWidth / 2 + 12;
  const x = Math.min(Math.max(event.clientX, horizontalMargin), window.innerWidth - horizontalMargin);
  word.style.setProperty('--gloss-x', `${x}px`);
  word.style.setProperty('--gloss-y', `${Math.max(54, event.clientY - 10)}px`);
}

function isSavedWord(language, word) {
  return state.flashcards.some((card) => normalizedWord(card.language) === normalizedWord(language)
    && [card.word, card.nativeScript, ...(card.wordAliases || [])].some((form) => form && normalizedWord(form) === normalizedWord(word)));
}

function flashcardPayload(word, context) {
  return {
    kind: 'word',
    word: word.dataset.word || word.textContent,
    romanization: word.dataset.romanization || '',
    meaning: word.dataset.meaning || '',
    language: context.language || state.settings.targetLanguage || 'Unknown',
    context: {
      text: context.text || '',
      translation: context.translation || '',
      wordGlosses: context.wordGlosses || [],
      songTitle: state.track.title || '',
      artist: state.track.artist || '',
      album: state.track.album || '',
      spotifyUrl: state.track.spotifyUrl || '',
      timeMs: Number.isFinite(context.timeMs) ? context.timeMs : null,
      lyricIndex: Number.isInteger(context.lyricIndex) ? context.lyricIndex : null,
    },
  };
}

function phrasePayload(text, analysis, context = {}) {
  return {
    kind: 'phrase',
    word: text,
    nativeScript: text,
    romanization: lowercaseRomanization(analysis.romanization),
    meaning: analysis.translation || '',
    language: analysis.language || state.settings.targetLanguage || 'Unknown',
    wordGlosses: analysis.wordGlosses || [],
    context: {
      text,
      translation: analysis.translation || '',
      wordGlosses: analysis.wordGlosses || [],
      songTitle: state.track.title || '',
      artist: state.track.artist || '',
      album: state.track.album || '',
      spotifyUrl: state.track.spotifyUrl || '',
      ...context,
    },
  };
}

function updateFlashcardCount() {
  elements.flashcardCount.textContent = String(state.flashcards.length);
}

function markSavedCoachWords() {
  for (const word of elements.coachBody.querySelectorAll('.coach-word')) {
    const language = word.dataset.language || state.settings.targetLanguage;
    const saved = isSavedWord(language, word.dataset.word || word.textContent);
    word.classList.toggle('saved', saved);
    word.title = saved ? 'Saved to your vocabulary' : 'Click to save this word';
  }
}

async function saveVocabularyItem(payload, button) {
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.textContent = 'Saving…'; }
  try {
    const saved = await window.bol.saveFlashcard(payload);
    state.flashcards = saved.cards;
    state.selectedFlashcardId = saved.card.id;
    updateFlashcardCount();
    renderFlashcards();
    markSavedCoachWords();
    if (button) button.textContent = 'Saved ✓';
    showToast(saved.created ? `${saved.card.kind === 'phrase' ? 'Phrase' : 'Word'} saved · adding daily examples…` : 'Already saved');
    if (!saved.card.examples.length) {
      const result = await window.bol.generateFlashcardExamples(payload);
      state.flashcards = result.cards;
      state.selectedFlashcardId = result.card.id;
      renderFlashcards();
      updateFlashcardCount();
      showToast(VocabularyUsage.usageNeedsWarning(result.card.usage) ? 'Saved · check the usage note in your vocabulary before practicing.' : `Daily examples added for ${result.card.nativeScript || result.card.word}`);
    }
    return saved.card;
  } catch (error) {
    if (button) { button.disabled = false; button.textContent = button.dataset.originalLabel || 'Save phrase'; }
    showToast(String(error.message || 'Could not save this item.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000);
    return null;
  }
}

async function saveCoachWord(word, context) {
  if (word.classList.contains('saving')) return;
  const payload = flashcardPayload(word, context);
  word.classList.add('saving');
  try {
    const saved = await window.bol.saveFlashcard(payload);
    state.flashcards = saved.cards;
    state.selectedFlashcardId = saved.card.id;
    updateFlashcardCount();
    markSavedCoachWords();
    renderFlashcards();
    showToast(saved.created ? `${saved.card.word} saved · adding daily examples…` : `${saved.card.word} · another song context saved`);
    const generationKey = `${normalizedWord(payload.language)}::${normalizedWord(payload.word)}`;
    if (!saved.card.examples.length && !state.flashcardGenerationKeys.has(generationKey)) {
      state.flashcardGenerationKeys.add(generationKey);
      window.bol.generateFlashcardExamples(payload).then((result) => {
        state.flashcards = result.cards;
        updateFlashcardCount();
        renderFlashcards();
        showToast(`Daily examples added for ${result.card.word}`);
      }).catch((error) => {
        renderFlashcards();
        showToast(String(error.message || 'Word saved, but examples could not be generated.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000);
      }).finally(() => state.flashcardGenerationKeys.delete(generationKey));
    }
  } catch (error) {
    showToast(String(error.message || 'Could not save this word.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''));
  } finally {
    word.classList.remove('saving');
  }
}

function attachCoachWordActions(container, context) {
  for (const word of container.querySelectorAll('.coach-word')) {
    word.dataset.language = context.language || state.settings.targetLanguage;
    word.setAttribute('role', 'button');
    word.tabIndex = 0;
    word.addEventListener('click', (event) => {
      event.stopPropagation();
      saveCoachWord(word, context);
    });
    word.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      saveCoachWord(word, context);
    });
  }
  markSavedCoachWords();
}

function flashcardEmptyHTML() {
  return '<div class="flashcard-empty"><span>✦</span><h3>Save your first word or phrase</h3><p>Save vocabulary from the Daily Speech Coach or type your own above. Bol keeps its meaning, context, and everyday examples here.</p></div>';
}

function examplesNeedGlosses(card) {
  return Boolean(card.examples?.length && card.examples.some((example) => !example.wordGlosses?.length));
}

function ensureExampleGlosses(card) {
  if (!examplesNeedGlosses(card)) return;
  const key = `example-glosses::${card.id}`;
  if (state.flashcardGenerationKeys.has(key)) return;
  state.flashcardGenerationKeys.add(key);
  window.bol.generateFlashcardExamples({ ...card, context: card.contexts?.[0] || {} }).then((result) => {
    state.flashcards = result.cards;
    renderFlashcards();
  }).catch((error) => {
    showToast(String(error.message || 'Could not add meanings to the example words.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000);
  }).finally(() => state.flashcardGenerationKeys.delete(key));
}

const sourceGlossErrors = new Map();

function renderFlashcardDetail(card) {
  if (card && state.vocabularyChatOpen) { renderVocabularyChat(card); return; }
  if (!card) {
    elements.flashcardDetail.innerHTML = flashcardEmptyHTML();
    return;
  }
  if (state.flashcardMode === 'browse') ensureVocabularyUsage(card);
  const contexts = (card.contexts || []).map((context, index) => `<button type="button" class="context-card" data-source-index="${index}"><span class="context-card-copy"><p>${glossedWordsHTML(context.text, context, 'lyric-word source-word')}</p><em>${escapeHTML(context.translation)}</em><small>${escapeHTML([context.songTitle, context.artist].filter(Boolean).join(' · '))}</small></span><span class="context-card-action">Go to song&nbsp; →</span></button>`).join('');
  const examples = (card.examples || []).map((example) => `<div class="example-card"><p>${glossedWordsHTML(example.text, example, 'lyric-word example-word')}</p><em class="example-romanization">${escapeHTML(lowercaseRomanization(example.romanization))}</em><em>${escapeHTML(example.translation)}</em></div>`).join('');
  const glossStatus = examplesNeedGlosses(card) ? '<span class="example-gloss-status">Adding hover meanings to each word…</span>' : '';
  const itemLabel = card.kind === 'phrase' ? 'phrase' : 'word';
  elements.flashcardDetail.innerHTML = `<div class="flashcard-detail-header"><div><small class="vocabulary-kind">${itemLabel}</small><h3>${escapeHTML(card.nativeScript || card.word)}</h3><p class="flashcard-romanization">${escapeHTML(lowercaseRomanization(card.romanization))}</p><p class="flashcard-meaning">${escapeHTML(card.meaning)}</p></div><button class="delete-card-button" data-delete-card="${escapeHTML(card.id)}">Remove ${itemLabel}</button></div>
    ${vocabularyUsageHTML(card)}
    <button class="vocabulary-ask-button" type="button">✦ Ask about this ${itemLabel}</button>
    <div class="flashcard-section"><small>WHERE YOU HEARD IT</small>${contexts || '<div class="context-card"><p>No source phrase saved.</p></div>'}${sourceGlossesMissing(card) ? sourceGlossErrors.has(card.id) ? '<button type="button" data-retry-source-glosses>Retry source word meanings</button>' : '<span class="example-gloss-status">Adding hover meanings to source lyrics…</span>' : ''}</div>
    <div class="flashcard-section"><small>${card.usage?.suitability === 'everyday' ? 'EVERYDAY CONVERSATION' : 'EXAMPLES IN CONTEXT'}</small>${glossStatus}${examples || `<button class="retry-examples" data-retry-card="${escapeHTML(card.id)}">Generate examples</button>`}</div>`;
  attachVocabularyUsageActions(elements.flashcardDetail, card);
  elements.flashcardDetail.querySelector('[data-delete-card]')?.addEventListener('click', () => removeFlashcard(card.id));
  elements.flashcardDetail.querySelector('.vocabulary-ask-button').addEventListener('click', () => {
    state.vocabularyChatOpen = true;
    renderVocabularyChat(card, true);
  });
  elements.flashcardDetail.querySelector('[data-retry-card]')?.addEventListener('click', (event) => retryFlashcardExamples(card, event.currentTarget));
  elements.flashcardDetail.querySelector('[data-retry-source-glosses]')?.addEventListener('click', () => { sourceGlossErrors.delete(card.id); ensureSourceGlosses(card); renderFlashcardDetail(card); });
  for (const button of elements.flashcardDetail.querySelectorAll('[data-source-index]')) {
    button.addEventListener('click', () => goToSavedSource(card.contexts[Number(button.dataset.sourceIndex)]));
  }
  ensureExampleGlosses(card);
  ensureSourceGlosses(card);
}

function sourceGlossesMissing(card) {
  return (card.contexts || []).some((context) => {
    const known = new Set((context.wordGlosses || []).map((gloss) => normalizedWord(gloss.word)));
    return [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(context.text || '')].some(({ segment, isWordLike }) => isWordLike && !known.has(normalizedWord(segment)));
  });
}

function ensureSourceGlosses(card) {
  if (!sourceGlossesMissing(card) || sourceGlossErrors.has(card.id)) return;
  const key = `source-glosses::${card.id}`;
  if (state.flashcardGenerationKeys.has(key)) return;
  state.flashcardGenerationKeys.add(key);
  window.bol.addSourceGlosses(card.id).then((result) => {
    state.flashcards = result.cards;
    if (elements.flashcardsDialog.open) renderFlashcards();
  }).catch((error) => {
    sourceGlossErrors.set(card.id, true);
    showToast(String(error.message || 'Could not add source word meanings.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000);
    if (elements.flashcardsDialog.open) renderFlashcards();
  }).finally(() => state.flashcardGenerationKeys.delete(key));
}

async function ensureVocabularyUsage(card, retry = false) {
  if (VocabularyUsage.sanitizeUsage(card.usage)) return;
  if (state.vocabularyUsageRequests.has(card.id) && !retry) return;
  state.vocabularyUsageRequests.set(card.id, { loading: true });
  try {
    const result = await window.bol.checkVocabularyUsage(card.id);
    state.flashcards = result.cards;
    state.vocabularyUsageRequests.delete(card.id);
  } catch (error) {
    state.vocabularyUsageRequests.set(card.id, { error: String(error.message || 'Usage check failed.').replace(/^Error invoking remote method '[^']+': Error:\s*/, '') });
  }
  if (elements.flashcardsDialog.open) renderFlashcards();
}

function vocabularyUsageHTML(card) {
  const usage = VocabularyUsage.sanitizeUsage(card.usage);
  const acknowledged = VocabularyUsage.usageAcknowledged(card);
  if (!usage) {
    const request = state.vocabularyUsageRequests.get(card.id);
    if (acknowledged) return '<div class="vocabulary-usage-summary">Learning by choice · usage not checked <button type="button" data-usage-restore>Check usage</button></div>';
    return `<div class="vocabulary-usage pending" role="status"><strong>${request?.error ? 'Usage hasn’t been checked' : 'Checking everyday usage…'}</strong>${request?.error ? `<p>${escapeHTML(request.error)}</p><div class="usage-actions"><button type="button" data-usage-retry>Try again</button><button type="button" data-usage-accept>I want to learn this anyway</button></div>` : '<p>Checking whether this saved meaning sounds natural in everyday conversation.</p>'}</div>`;
  }
  const warning = VocabularyUsage.usageNeedsWarning(usage);
  if (warning && acknowledged) return '<div class="vocabulary-usage-summary">Usage note dismissed · learning by choice <button type="button" data-usage-restore>Show usage note</button></div>';
  const title = { everyday: 'Everyday usage', context_dependent: 'Usage depends on context', not_everyday: 'Not a neutral everyday choice', uncertain: 'Everyday usage is uncertain' }[usage.suitability];
  const alternative = usage.alternative.nativeScript ? `<div class="usage-alternative"><small>${warning ? 'EVERYDAY ALTERNATIVE' : 'OPTIONAL ALTERNATIVE'}</small><p>${escapeHTML(usage.alternative.nativeScript)}</p><em>${escapeHTML(usage.alternative.romanization)}</em><span>${escapeHTML(usage.alternative.translation)}</span></div>` : '';
  return `<div class="vocabulary-usage ${warning ? 'warning' : 'everyday'}"><strong>${escapeHTML(title)}</strong><small class="usage-register">${escapeHTML(usage.register)}</small><p>${escapeHTML(usage.note)}</p>${alternative}${warning ? '<div class="usage-actions"><button type="button" data-usage-accept>I want to learn this anyway</button></div>' : ''}</div>`;
}

function attachVocabularyUsageActions(container, card) {
  for (const [selector, acknowledged] of [['[data-usage-accept]', true], ['[data-usage-restore]', false]]) {
    container.querySelector(selector)?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await window.bol.acknowledgeVocabularyUsage(card.id, acknowledged);
        state.flashcards = result.cards;
        if (!acknowledged && !card.usage) state.vocabularyUsageRequests.delete(card.id);
        renderFlashcards();
      } catch (error) { button.disabled = false; showToast(error.message); }
    });
  }
  container.querySelector('[data-usage-retry]')?.addEventListener('click', () => {
    ensureVocabularyUsage(card, true);
    renderFlashcards();
  });
}

const vocabularyChatStorageKey = 'bol:vocabulary-chats:v1';
function vocabularyChat(card) {
  const chat = state.vocabularyChats[card.id] ||= { messages: [], draft: '', updatedAt: Date.now() };
  let changed = false;
  for (const id of card.mergedIds || []) {
    const previous = state.vocabularyChats[id];
    if (!previous) continue;
    chat.messages = [...new Map([...chat.messages, ...previous.messages].map((message) => [JSON.stringify(message), message])).values()]
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    chat.draft = [...new Set([chat.draft, previous.draft].filter(Boolean))].join('\n');
    chat.updatedAt = Math.max(chat.updatedAt, previous.updatedAt || 0);
    delete state.vocabularyChats[id];
    changed = true;
  }
  if (changed) saveVocabularyChats();
  return chat;
}
function saveVocabularyChats() {
  const chats = Object.entries(state.vocabularyChats).sort(([, a], [, b]) => b.updatedAt - a.updatedAt).slice(0, 100);
  try { localStorage.setItem(vocabularyChatStorageKey, JSON.stringify(Object.fromEntries(chats))); } catch { /* Keep this session's conversation if storage is full. */ }
}
function renderVocabularyChat(card, focusInput = false) {
  const wasFocused = document.activeElement?.id === 'vocabularyChatInput';
  const chat = vocabularyChat(card);
  const request = state.vocabularyChatRequests.get(card.id);
  const messages = chat.messages.map((message) => `<div class="chat-message ${message.role}">${chatMessageHTML(message.content)}${chatLanguageBlocksHTML(message.languageBlocks)}</div>`).join('');
  const empty = `<div class="chat-empty"><strong>Ask about this ${card.kind === 'phrase' ? 'phrase' : 'word'}</strong><span>Explore meanings, pronunciation, grammar, or everyday usage.</span><div class="chat-prompts"><button class="chat-prompt" type="button">What are its different meanings?</button><button class="chat-prompt" type="button">How do I use it in everyday conversation?</button><button class="chat-prompt" type="button">Explain its grammar and related forms</button></div></div>`;
  elements.flashcardDetail.innerHTML = `<div class="vocabulary-chat-shell">
    <header class="vocabulary-chat-heading"><button type="button" class="vocabulary-back-button">← Word details</button><h3>${escapeHTML(card.nativeScript || card.word)}</h3><p>${escapeHTML(lowercaseRomanization(card.romanization))} · ${escapeHTML(card.meaning)}</p></header>
    <div class="chat-messages" role="log" aria-label="Conversation about this vocabulary item">${messages || empty}${request?.sending ? '<div class="chat-message assistant chat-thinking" aria-label="Thinking"><i></i><i></i><i></i></div>' : ''}${request?.error ? `<p class="chat-error" role="alert">${escapeHTML(request.error)}</p>` : ''}</div>
    <form class="chat-composer"><textarea id="vocabularyChatInput" rows="2" aria-label="Ask about this word or phrase" placeholder="Ask about meaning, grammar, examples…">${escapeHTML(chat.draft)}</textarea><button class="chat-send" type="submit" aria-label="Send vocabulary question" ${request?.sending ? 'disabled' : ''}>↑</button></form>
    <small class="vocabulary-chat-note">Conversation saved on this Mac</small>
  </div>`;
  const list = elements.flashcardDetail.querySelector('.chat-messages');
  list.scrollTop = list.scrollHeight;
  const input = elements.flashcardDetail.querySelector('textarea');
  input.addEventListener('input', () => { chat.draft = input.value; chat.updatedAt = Date.now(); saveVocabularyChats(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); input.form.requestSubmit(); }
  });
  elements.flashcardDetail.querySelector('form').addEventListener('submit', (event) => { event.preventDefault(); sendVocabularyQuestion(card, input.value); });
  elements.flashcardDetail.querySelector('.vocabulary-back-button').addEventListener('click', () => { state.vocabularyChatOpen = false; renderFlashcardDetail(card); });
  elements.flashcardDetail.querySelectorAll('.chat-prompt').forEach((button) => button.addEventListener('click', () => sendVocabularyQuestion(card, button.textContent)));
  if (focusInput || wasFocused) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}
async function sendVocabularyQuestion(card, rawQuestion) {
  const question = String(rawQuestion || '').trim();
  if (!question || state.vocabularyChatRequests.get(card.id)?.sending) return;
  const chat = vocabularyChat(card);
  const history = chat.messages.slice(-8).map((message) => ({ role: message.role, content: chatHistoryContent(message) }));
  chat.messages.push({ role: 'user', content: question, createdAt: Date.now() });
  chat.messages = chat.messages.slice(-40);
  chat.draft = '';
  chat.updatedAt = Date.now();
  const request = { sending: true, error: '' };
  state.vocabularyChatRequests.set(card.id, request);
  saveVocabularyChats();
  renderVocabularyChat(card);
  try {
    const result = await window.bol.askVocabulary({ cardId: card.id, history, question });
    chat.messages.push({ role: 'assistant', content: result.answer, languageBlocks: result.languageBlocks, createdAt: Date.now() });
    chat.messages = chat.messages.slice(-40);
    chat.updatedAt = Date.now();
    saveVocabularyChats();
  } catch (error) {
    request.error = String(error.message || 'Could not answer that question.').replace(/^Error invoking remote method '[^']+': Error:\s*/, '');
  } finally {
    request.sending = false;
    if (state.selectedFlashcardId === card.id && state.vocabularyChatOpen && elements.flashcardsDialog.open) renderVocabularyChat(card, true);
  }
}

function sameTrack(context, track) {
  return normalizedWord(context.songTitle) === normalizedWord(track.title)
    && normalizedWord(context.artist) === normalizedWord(track.artist);
}

async function goToSavedSource(context) {
  if (!context?.songTitle) return;
  const positionMs = Number.isFinite(context.timeMs) ? context.timeMs : 0;
  elements.flashcardsDialog.close();
  try {
    if (context.spotifyUrl) {
      await window.bol.spotifyPlayTrack(context.spotifyUrl, positionMs);
      state.lastRealTrackKey = '';
      await pollSpotify();
      showToast(`Playing ${context.songTitle}`);
      return;
    }
    if (sameTrack(context, state.track)) {
      if (Number.isFinite(context.timeMs)) await window.bol.spotifySeek(positionMs, true);
      resumeLiveLine();
      showToast(`Back to ${context.songTitle}`);
      return;
    }
    const query = encodeURIComponent([context.songTitle, context.artist].filter(Boolean).join(' '));
    await window.bol.openExternal(`spotify:search:${query}`);
    showToast('This older save has no direct track link, so Bol opened it in Spotify search.', 5000);
  } catch (error) {
    showToast(String(error.message || 'Could not open that song.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000);
  }
}

function renderFlashcards() {
  updateFlashcardCount();
  const dueCount = dueFlashcards().length;
  elements.studyFlashcardsTab.textContent = dueCount ? `Test yourself · ${dueCount}` : 'Test yourself';
  if (!state.flashcards.length) {
    elements.flashcardsList.innerHTML = '';
    renderFlashcardDetail(null);
    renderStudyView();
    return;
  }
  if (!state.flashcards.some((card) => card.id === state.selectedFlashcardId)) state.selectedFlashcardId = state.flashcards[0].id;
  elements.flashcardsList.innerHTML = state.flashcards.map((card) => `<button class="flashcard-list-item ${card.id === state.selectedFlashcardId ? 'active' : ''}" data-card-id="${escapeHTML(card.id)}"><strong>${escapeHTML(card.nativeScript || card.word)}</strong><span>${escapeHTML(lowercaseRomanization(card.romanization))}${card.romanization && card.meaning ? ' · ' : ''}${escapeHTML(card.meaning)}</span><small>${escapeHTML(card.language)} · ${card.kind === 'phrase' ? 'phrase' : 'word'}${VocabularyUsage.usageNeedsWarning(card.usage) ? ' · usage note' : ''}</small></button>`).join('');
  for (const button of elements.flashcardsList.querySelectorAll('[data-card-id]')) {
    button.addEventListener('click', () => {
      state.selectedFlashcardId = button.dataset.cardId;
      renderFlashcards();
    });
  }
  renderFlashcardDetail(state.flashcards.find((card) => card.id === state.selectedFlashcardId));
  renderStudyView();
  if (state.flashcardMode === 'dialogue') renderDialogueView();
}

async function removeFlashcard(id) {
  state.flashcards = await window.bol.deleteFlashcard(id);
  state.selectedFlashcardId = state.flashcards[0]?.id || null;
  if (state.currentStudyCardId === id) state.currentStudyCardId = null;
  renderFlashcards();
  markSavedCoachWords();
  showToast('Vocabulary removed');
}

async function retryFlashcardExamples(card, button) {
  button.disabled = true;
  button.textContent = 'Generating…';
  const payload = { ...card, context: card.contexts?.[0] || {} };
  try {
    const result = await window.bol.generateFlashcardExamples(payload);
    state.flashcards = result.cards;
    renderFlashcards();
    showToast(`Daily examples added for ${card.word}`);
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Try again';
    showToast(String(error.message || 'Could not generate examples.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''));
  }
}

function cardIsDue(card, now = Date.now()) {
  return !card.study?.dueAt || Date.parse(card.study.dueAt) <= now;
}

function dueFlashcards(now = Date.now()) {
  return state.flashcards.filter((card) => cardIsDue(card, now)).sort((a, b) => {
    const aDue = a.study?.dueAt ? Date.parse(a.study.dueAt) : Number.NEGATIVE_INFINITY;
    const bDue = b.study?.dueAt ? Date.parse(b.study.dueAt) : Number.NEGATIVE_INFINITY;
    return aDue - bDue;
  });
}

function nextReviewLabel() {
  const nextDue = state.flashcards.map((card) => Date.parse(card.study?.dueAt || ''))
    .filter((dueAt) => Number.isFinite(dueAt) && dueAt > Date.now())
    .sort((a, b) => a - b)[0];
  if (!nextDue) return 'Add another word or phrase whenever you find one worth learning.';
  const milliseconds = nextDue - Date.now();
  if (milliseconds < 60 * 60 * 1000) return `Next review in ${Math.max(1, Math.ceil(milliseconds / 60000))} min.`;
  if (milliseconds < 48 * 60 * 60 * 1000) return `Next review in ${Math.ceil(milliseconds / 3600000)} hr.`;
  return `Next review in ${Math.ceil(milliseconds / 86400000)} days.`;
}

function revealStudyAnswer() {
  state.studyRevealed = true;
  renderStudyView();
}

async function rateStudyCard(rating) {
  if (state.studyRatingInFlight) return;
  const card = state.flashcards.find((item) => item.id === state.currentStudyCardId);
  if (!card) return;
  state.studyRatingInFlight = true;
  for (const button of elements.flashcardsStudyView.querySelectorAll('[data-study-rating]')) button.disabled = true;
  try {
    const result = await window.bol.reviewFlashcard(card.id, rating);
    state.flashcards = result.cards;
    state.currentStudyCardId = null;
    state.studyRevealed = false;
    renderFlashcards();
  } catch (error) {
    showToast(String(error.message || 'Could not save this review.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''));
    for (const button of elements.flashcardsStudyView.querySelectorAll('[data-study-rating]')) button.disabled = false;
  } finally {
    state.studyRatingInFlight = false;
  }
}

function renderStudyView() {
  if (state.flashcardMode !== 'study') return;
  if (!state.flashcards.length) {
    elements.flashcardsStudyView.innerHTML = flashcardEmptyHTML();
    return;
  }
  const due = dueFlashcards();
  if (!due.length) {
    state.currentStudyCardId = null;
    state.studyRevealed = false;
    elements.flashcardsStudyView.innerHTML = `<div class="study-card study-complete"><span class="study-complete-icon">✓</span><h3>All caught up</h3><span class="study-prompt">${escapeHTML(nextReviewLabel())}</span><div class="study-actions"><button class="reveal-answer" id="browseSavedWords">Browse saved vocabulary</button></div></div>`;
    elements.flashcardsStudyView.querySelector('#browseSavedWords')?.addEventListener('click', () => setFlashcardMode('browse'));
    return;
  }
  const card = due.find((item) => item.id === state.currentStudyCardId) || due[0];
  state.currentStudyCardId = card.id;
  if (VocabularyUsage.needsUsageReview(card)) {
    ensureVocabularyUsage(card);
    elements.flashcardsStudyView.innerHTML = `<div class="study-card"><span class="study-progress">BEFORE YOU PRACTICE</span><h3>${escapeHTML(card.nativeScript || card.word)}</h3><p class="study-prompt">${escapeHTML(card.meaning)}</p>${vocabularyUsageHTML(card)}<button type="button" class="usage-back">Back to vocabulary</button></div>`;
    attachVocabularyUsageActions(elements.flashcardsStudyView, card);
    elements.flashcardsStudyView.querySelector('.usage-back').addEventListener('click', () => { state.selectedFlashcardId = card.id; setFlashcardMode('browse'); renderFlashcards(); });
    return;
  }
  const source = card.contexts?.[0];
  const intervals = card.ratingIntervals || { again: '1m', hard: '6m', good: '10m', easy: '4d' };
  const ratingButton = (rating, label) => `<button class="rating-answer ${rating}-answer" data-study-rating="${rating}"><small>${escapeHTML(intervals[rating])}</small><span>${label}</span></button>`;
  const glosses = card.wordGlosses || [];
  const glossMeanings = glosses.map((gloss) => `<span data-study-gloss="${escapeHTML(normalizedWord(gloss.word))}">${escapeHTML(gloss.meaning)}</span>`).join('<i>·</i>');
  const answer = state.studyRevealed ? `<div class="study-answer"><strong>${escapeHTML(lowercaseRomanization(card.romanization))}</strong><p>${escapeHTML(card.meaning)}</p>${glossMeanings ? `<div class="study-gloss-meanings" aria-label="Word meanings">${glossMeanings}</div>` : ''}${source ? `<div class="study-source">${escapeHTML(source.text)} · “${escapeHTML(source.translation)}”</div>` : ''}</div><div class="study-actions rating-actions">${ratingButton('again', 'Again')}${ratingButton('hard', 'Hard')}${ratingButton('good', 'Good')}${ratingButton('easy', 'Easy')}</div>` : '<div class="study-actions"><button class="reveal-answer" id="revealFlashcardAnswer">Show answer</button></div>';
  elements.flashcardsStudyView.innerHTML = `<div class="study-card"><span class="study-progress">${due.length} due · What does this mean?</span><h3>${studyPhraseHTML(card.nativeScript || card.word, glosses)}</h3><span class="study-prompt">Say the meaning and pronunciation before revealing it</span>${answer}</div>`;
  elements.flashcardsStudyView.querySelector('#revealFlashcardAnswer')?.addEventListener('click', revealStudyAnswer);
  for (const button of elements.flashcardsStudyView.querySelectorAll('[data-study-rating]')) button.addEventListener('click', () => rateStudyCard(button.dataset.studyRating));
  attachStudyGlossHover();
  ensureStudyGlosses(card);
}

function studyPhraseHTML(text, glosses = []) {
  const known = new Set(glosses.map((gloss) => normalizedWord(gloss.word)));
  return [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(String(text))].map(({ segment, isWordLike }) => {
    const key = isWordLike ? normalizedWord(segment) : '';
    return key && known.has(key) ? `<span class="study-gloss-word" data-study-gloss="${escapeHTML(key)}">${escapeHTML(segment)}</span>` : escapeHTML(segment);
  }).join('');
}

function attachStudyGlossHover() {
  for (const word of elements.flashcardsStudyView.querySelectorAll('.study-gloss-word')) {
    const toggle = (active) => {
      const key = word.dataset.studyGloss;
      for (const item of elements.flashcardsStudyView.querySelectorAll('[data-study-gloss]')) item.classList.toggle('gloss-highlight', active && item.dataset.studyGloss === key);
    };
    word.addEventListener('mouseenter', () => toggle(true));
    word.addEventListener('mouseleave', () => toggle(false));
    word.addEventListener('focus', () => toggle(true));
    word.addEventListener('blur', () => toggle(false));
    word.tabIndex = 0;
  }
}

function ensureStudyGlosses(card) {
  if (card.kind !== 'phrase' || card.wordGlosses?.length) return;
  const key = card.id;
  if (state.flashcardGlossAttemptedKeys.has(key)) return;
  state.flashcardGlossAttemptedKeys.add(key);
  window.bol.generateFlashcardExamples({ ...card, context: card.contexts?.[0] || {} }).then((result) => {
    state.flashcards = result.cards;
    renderFlashcards();
  }).catch((error) => showToast(String(error.message || 'Could not add word meanings.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000));
}

function setFlashcardMode(mode) {
  state.flashcardMode = mode;
  elements.browseFlashcardsTab.classList.toggle('active', mode === 'browse');
  elements.studyFlashcardsTab.classList.toggle('active', mode === 'study');
  elements.dialogueFlashcardsTab.classList.toggle('active', mode === 'dialogue');
  for (const [tab, tabMode] of [[elements.browseFlashcardsTab, 'browse'], [elements.studyFlashcardsTab, 'study'], [elements.dialogueFlashcardsTab, 'dialogue']]) tab.setAttribute('aria-selected', String(mode === tabMode));
  elements.flashcardsBrowseView.hidden = mode !== 'browse';
  elements.flashcardsStudyView.hidden = mode !== 'study';
  elements.flashcardsDialogueView.hidden = mode !== 'dialogue';
  elements.vocabularyAddForm.hidden = mode !== 'browse';
  if (mode === 'study') renderStudyView();
  if (mode === 'dialogue') renderDialogueView();
  if (mode === 'browse') renderFlashcards();
}

const dialogueStorageKey = 'bol:dialogue-practice:v1';

function dialogueTurnHTML(turn) {
  const render = (text) => glossedWordsHTML(text, turn, 'lyric-word dialogue-word');
  const forms = [...new Set((turn.vocabularyUses || []).map((use) => use.form).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!forms.length) return render(turn.nativeScript);
  const pattern = new RegExp(forms.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gu');
  let html = '', previous = 0;
  for (const match of turn.nativeScript.matchAll(pattern)) {
    html += render(turn.nativeScript.slice(previous, match.index)) + `<mark>${render(match[0])}</mark>`;
    previous = match.index + match[0].length;
  }
  return html + render(turn.nativeScript.slice(previous));
}

function renderDialogueView() {
  const dialogue = state.practiceDialogue;
  const language = state.settings.targetLanguage || 'Hindi';
  const matchesLanguage = dialogue && dialogue.language?.toLowerCase() === language.toLowerCase();
  if (matchesLanguage && dialogue.turns.some((turn) => !turn.wordGlosses?.length) && !state.dialogueGlossesLoading && !state.dialogueGlossesError) ensureDialogueGlosses();
  const turns = matchesLanguage ? dialogue.turns.map((turn) => `<article class="dialogue-turn"><small>${escapeHTML(turn.speaker)}</small><p>${dialogueTurnHTML(turn)}</p>${state.dialogueRomanization ? `<em>${escapeHTML(turn.romanization)}</em>` : ''}${state.dialogueEnglish ? `<span>${escapeHTML(turn.translation)}</span>` : ''}</article>`).join('') : '';
  const used = matchesLanguage ? dialogue.vocabulary.filter((item) => item.used) : [];
  const unused = matchesLanguage ? dialogue.vocabulary.filter((item) => !item.used) : [];
  elements.flashcardsDialogueView.innerHTML = `<div class="dialogue-toolbar"><div><h3>Practice a real conversation</h3><p>Random saved vocabulary, woven into a short ${escapeHTML(language)} dialogue. Read both parts aloud.</p></div><button type="button" id="generateDialogueButton" ${state.dialogueGenerating ? 'disabled' : ''}>${state.dialogueGenerating ? 'Generating…' : matchesLanguage ? 'Generate another dialogue' : 'Generate dialogue'}</button></div>
    <div class="dialogue-options"><label><input type="checkbox" id="dialogueIncludeNotes" ${state.dialogueIncludeAcknowledged ? 'checked' : ''} ${state.dialogueGenerating ? 'disabled' : ''}> Include vocabulary whose usage warnings I’ve dismissed</label><label><input type="checkbox" id="dialogueRomanization" ${state.dialogueRomanization ? 'checked' : ''}> Romanization</label><label><input type="checkbox" id="dialogueEnglish" ${state.dialogueEnglish ? 'checked' : ''}> English</label></div>
    ${state.dialogueGenerating ? '<p class="dialogue-status" role="status">Checking usage and writing a conversation with up to six random saved words or phrases…</p>' : ''}
    ${state.dialogueError ? `<p class="dialogue-error" role="alert">${escapeHTML(state.dialogueError)}</p>` : ''}
    ${state.dialogueGlossesLoading ? '<p class="dialogue-status" role="status">Adding pronunciation and meaning hovers to every word…</p>' : ''}
    ${state.dialogueGlossesError ? `<p class="dialogue-error" role="alert">${escapeHTML(state.dialogueGlossesError)} <button type="button" id="retryDialogueGlosses">Retry word hovers</button></p>` : ''}
    ${matchesLanguage ? `<div class="dialogue-passage"><header><h3>${escapeHTML(dialogue.title)}</h3><p>${escapeHTML(dialogue.setting)}</p><div class="dialogue-vocabulary">${used.map((item) => `<span title="${escapeHTML(item.meaning)}">${escapeHTML(item.nativeScript)} · ${escapeHTML(item.romanization)}</span>`).join('')}</div></header>${turns}${unused.length ? `<p class="dialogue-unused">Left out to keep this scene natural: ${unused.map((item) => escapeHTML(item.nativeScript)).join(', ')}.</p>` : ''}<small class="dialogue-saved">Saved on this Mac. Generate again for a new scene and word selection.</small></div>` : '<div class="dialogue-empty"><h3>Put your vocabulary into conversation</h3><p>Generate a dialogue between two people in an everyday situation. Saved vocabulary is highlighted, with pronunciation and translation alongside it.</p></div>'}`;
  elements.flashcardsDialogueView.querySelector('#generateDialogueButton').addEventListener('click', generatePracticeDialogue);
  elements.flashcardsDialogueView.querySelector('#retryDialogueGlosses')?.addEventListener('click', () => { state.dialogueGlossesError = ''; ensureDialogueGlosses(); renderDialogueView(); });
  for (const [id, property] of [['dialogueIncludeNotes', 'dialogueIncludeAcknowledged'], ['dialogueRomanization', 'dialogueRomanization'], ['dialogueEnglish', 'dialogueEnglish']]) {
    elements.flashcardsDialogueView.querySelector(`#${id}`).addEventListener('change', (event) => { state[property] = event.target.checked; renderDialogueView(); });
  }
}

async function ensureDialogueGlosses() {
  if (state.dialogueGlossesLoading || !state.practiceDialogue) return;
  const original = state.practiceDialogue;
  state.dialogueGlossesLoading = true;
  try {
    const dialogue = await window.bol.addDialogueGlosses(original);
    if (state.practiceDialogue === original) {
      state.practiceDialogue = dialogue;
      try { localStorage.setItem(dialogueStorageKey, JSON.stringify(dialogue)); } catch { /* Retain the passage this session. */ }
    }
  } catch (error) {
    if (state.practiceDialogue === original) state.dialogueGlossesError = String(error.message || 'Could not add word hovers.').replace(/^Error invoking remote method '[^']+': Error:\s*/, '');
  } finally {
    state.dialogueGlossesLoading = false;
    if (state.flashcardMode === 'dialogue') renderDialogueView();
  }
}

async function generatePracticeDialogue() {
  if (state.dialogueGenerating) return;
  state.dialogueGenerating = true;
  state.dialogueError = '';
  renderDialogueView();
  try {
    const { cards, ...dialogue } = await window.bol.generateVocabularyDialogue({ includeAcknowledged: state.dialogueIncludeAcknowledged });
    state.flashcards = cards;
    state.practiceDialogue = dialogue;
    state.dialogueGlossesError = '';
    try { localStorage.setItem(dialogueStorageKey, JSON.stringify(dialogue)); } catch { /* Keep the current passage in this session. */ }
  } catch (error) {
    state.dialogueError = String(error.message || 'Could not generate a dialogue.').replace(/^Error invoking remote method '[^']+': Error:\s*/, '');
  } finally {
    state.dialogueGenerating = false;
    if (state.flashcardMode === 'dialogue') renderDialogueView();
  }
}

async function openFlashcards() {
  state.flashcards = await window.bol.listFlashcards();
  renderFlashcards();
  setFlashcardMode('browse');
  elements.vocabularyLanguageInput.value = state.settings.targetLanguage || 'Hindi';
  elements.flashcardsDialog.showModal();
}

function vocabularyKind(text) {
  return lexicalWordCount(text) > 1 ? 'phrase' : 'word';
}

function lexicalWordCount(text) {
  return [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(String(text || ''))]
    .filter((part) => part.isWordLike).length;
}

async function addOwnVocabulary(event) {
  event.preventDefault();
  const text = elements.vocabularyTextInput.value.trim();
  if (!text) return;
  const button = elements.vocabularyAddButton;
  button.disabled = true;
  button.textContent = 'Generating…';
  try {
    const result = await window.bol.generateFlashcardExamples({
      kind: vocabularyKind(text),
      word: text,
      language: elements.vocabularyLanguageInput.value.trim() || state.settings.targetLanguage || 'Hindi',
      context: {},
    });
    state.flashcards = result.cards;
    state.selectedFlashcardId = result.card.id;
    elements.vocabularyTextInput.value = '';
    renderFlashcards();
    showToast(VocabularyUsage.usageNeedsWarning(result.card.usage) ? 'Saved · check the usage note before practicing.' : result.created ? `${result.card.kind === 'phrase' ? 'Phrase' : 'Word'} saved with daily examples` : 'Already saved · vocabulary updated');
  } catch (error) {
    showToast(String(error.message || 'Could not add this vocabulary.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000);
  } finally {
    button.disabled = false;
    button.textContent = 'Add to vocab';
  }
}

function renderLyrics() {
  elements.emptyState.hidden = true;
  elements.lyricsScroll.hidden = false;
  elements.lyricsScroll.innerHTML = '';
  elements.syncStatus.hidden = false;
  elements.syncStatus.textContent = state.lyrics.synced ? 'Synced lyrics' : 'Plain lyrics · no timing';
  elements.syncStatus.classList.toggle('unsynced', !state.lyrics.synced);
  for (const line of state.lyrics.lines) {
    const analysis = analysisFor(line.index);
    const row = document.createElement('div');
    row.className = 'lyric-row';
    if (state.lyrics.synced) {
      row.classList.add('seekable');
      row.title = `Jump to ${formatTime(line.timeMs)}`;
    }
    if (analysis?.targetLanguageFit) row.classList.add(`language-${analysis.targetLanguageFit}`);
    row.dataset.index = line.index;
    const original = document.createElement('div');
    original.className = 'lyric-original';
    const originalText = document.createElement('span');
    appendGlossedWords(originalText, displayLyricText(line, analysis), analysis);
    original.appendChild(originalText);
    const label = languageLabel(analysis);
    if (label) {
      const languageTag = document.createElement('small');
      languageTag.className = `language-tag ${analysis.targetLanguageFit}`;
      languageTag.textContent = label;
      original.appendChild(languageTag);
    }
    const translation = document.createElement('div');
    translation.className = 'lyric-translation';
    if (translationFor(line.index)) translation.textContent = translationFor(line.index);
    else translation.innerHTML = '<span class="translation-placeholder"></span>';
    row.append(original, translation);
    row.addEventListener('mouseenter', () => {
      if (state.programmaticScroll) return;
      cancelCoachHoverExit();
      selectCoachLine(line.index, true);
    });
    row.addEventListener('mouseleave', scheduleCoachHoverExit);
    row.addEventListener('click', () => seekToLine(line));
    elements.lyricsScroll.appendChild(row);
  }
  updateRows();
  renderCurrentLineDock();
  lyricSearch.refresh();
  if (!state.analysis && !state.isAnalyzing && state.coachMode === 'coach') {
    elements.coachBody.innerHTML = analysisUnavailableHTML('get English translations and daily-speech guidance');
  } else if (state.coachMode === 'chat') {
    renderChat();
  }
}

function apiKeyGuidance(purpose) {
  if (state.settings.apiKeyStatus === 'unreadable') {
    return `Bol found your saved API key, but macOS can no longer decrypt it. Open Settings and enter the key again to ${purpose}.`;
  }
  if (state.settings.apiKey || state.settings.apiKeyStatus === 'saved') {
    return `Loading English translations and daily-speech guidance…`;
  }
  return `Add an API key, then analyze the song to ${purpose}.`;
}

function analysisUnavailableHTML(purpose = 'see daily-speech guidance') {
  if (state.analysisError) {
    return `<div class="analysis-error" role="alert">
      <strong>Analysis stopped</strong>
      <p>${escapeHTML(state.analysisError)}</p>
      <small>Use “Analyze this song” below to retry.</small>
    </div>`;
  }
  return `<div class="coach-intro"><p>${apiKeyGuidance(purpose)}</p></div>`;
}

function cancelCoachHoverExit() {
  clearTimeout(coachHoverExitTimer);
  coachHoverExitTimer = null;
}

function scheduleCoachHoverExit() {
  cancelCoachHoverExit();
  coachHoverExitTimer = setTimeout(() => {
    if (state.coachPinned || elements.lyricsScroll.matches(':hover')) return;
    state.hoveredIndex = null;
    updateRows();
    selectCoachLine(state.activeIndex, false);
  }, 700);
}

function updateCurrentLineDockVisibility() {
  const row = elements.lyricsScroll.querySelector(`[data-index="${state.activeIndex}"]`);
  if (!row || state.programmaticScroll || elements.lyricsScroll.hidden) {
    elements.currentLineDock.hidden = true;
    return;
  }
  const viewport = elements.lyricsScroll.getBoundingClientRect();
  const bounds = row.getBoundingClientRect();
  const visible = bounds.bottom > viewport.top && bounds.top < viewport.bottom;
  elements.currentLineDock.hidden = visible;
}

function renderCurrentLineDock() {
  const line = state.lyrics?.lines?.find((item) => item.index === state.activeIndex);
  if (!line) {
    elements.currentLineDock.hidden = true;
    elements.currentLineDock.innerHTML = '';
    return;
  }
  const analysis = analysisFor(line.index);
  const label = languageLabel(analysis);
  const languageTag = label ? `<small class="language-tag ${analysis.targetLanguageFit}">${escapeHTML(label)}</small>` : '';
  const translation = translationFor(line.index)
    ? escapeHTML(translationFor(line.index))
    : '<span class="translation-placeholder"></span>';
  elements.currentLineDock.innerHTML = `<span class="dock-original"><span class="dock-live">Live</span><span class="dock-copy"><span>${glossedWordsHTML(displayLyricText(line, analysis), analysis)}</span>${languageTag}</span></span><span class="dock-translation">${translation}</span>`;
  updateCurrentLineDockVisibility();
}

function scrollToActive() {
  const row = elements.lyricsScroll.querySelector(`[data-index="${state.activeIndex}"]`);
  if (!row) return;
  state.userBrowsing = false;
  state.programmaticScroll = true;
  updateCurrentLineDockVisibility();
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  setTimeout(() => {
    state.programmaticScroll = false;
    updateCurrentLineDockVisibility();
  }, 650);
}

function setCoachPinned(pinned) {
  state.coachPinned = pinned;
  elements.coachPanel.classList.toggle('pinned', pinned);
  updateRows();
}

function resumeLiveLine() {
  if (state.activeIndex < 0) return;
  cancelCoachHoverExit();
  clearTimeout(state.browseTimer);
  setCoachPinned(false);
  state.hoveredIndex = null;
  state.userBrowsing = false;
  updateRows();
  selectCoachLine(state.activeIndex, false);
  scrollToActive();
}

function setCoachMode(mode, focusInput = false) {
  state.coachMode = mode;
  elements.coachModeButton.classList.toggle('active', mode === 'coach');
  elements.chatModeButton.classList.toggle('active', mode === 'chat');
  syncAnalyzeButtonVisibility();
  if (mode === 'chat') renderChat(focusInput);
  else selectCoachLine(state.coachIndex >= 0 ? state.coachIndex : state.activeIndex, false);
}

function syncAnalyzeButtonVisibility() {
  elements.analyzeButton.hidden = state.coachMode !== 'coach' || !state.lyrics?.lines?.length || Boolean(state.analysis && !state.analysis.partial);
}

function chatMessageHTML(content) {
  const inline = (value) => escapeHTML(value)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  return String(content || '').replace(/\r\n/g, '\n').split('\n').map((line) => {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) return `<div class="chat-answer-heading">${inline(heading[1])}</div>`;
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) return `<div class="chat-answer-bullet"><span>•</span><span>${inline(bullet[1])}</span></div>`;
    if (!line.trim()) return '<div class="chat-answer-gap"></div>';
    return `<div>${inline(line)}</div>`;
  }).join('');
}

function readableChatLabel(label) {
  const value = String(label || '').trim();
  if (/^nearby[\s_:#.\[\]-]*\d*$/i.test(value)) return 'Surrounding lyric';
  if (/^focus(?:ed)?[\s_:#.\[\]-]*\d*$/i.test(value)) return 'Selected lyric';
  return value;
}

function chatLanguageBlocksHTML(blocks = []) {
  return blocks.map((block) => `<div class="chat-language-block">
    ${block.label ? `<small>${escapeHTML(readableChatLabel(block.label))}</small>` : ''}
    <strong>${escapeHTML(block.nativeScript)}</strong>
    <span class="chat-block-romanization">${escapeHTML(lowercaseRomanization(block.romanization))}</span>
    <span class="chat-block-translation">${escapeHTML(block.translation)}</span>
  </div>`).join('');
}

function chatHistoryContent(message) {
  const blocks = (message.languageBlocks || []).map((block) => [readableChatLabel(block.label), block.nativeScript, block.romanization, block.translation].filter(Boolean).join(' | '));
  return [message.content, ...blocks].filter(Boolean).join('\n');
}

function chatContext(index) {
  const line = state.lyrics.lines.find((item) => item.index === index);
  if (!line) return null;
  const analysis = analysisFor(index);
  const nearby = state.lyrics.lines
    .filter((item) => Math.abs(item.index - index) <= 4 && item.index !== index)
    .map((item) => {
      const itemAnalysis = analysisFor(item.index);
      return {
        index: item.index,
        text: item.text,
        nativeScript: itemAnalysis?.nativeScript || item.text,
        romanization: itemAnalysis?.romanization || '',
        translation: itemAnalysis?.translation || '',
        language: itemAnalysis?.language || '',
      };
    });
  return {
    line,
    focus: {
      index,
      text: line.text,
      nativeScript: analysis?.nativeScript || line.text,
      translation: analysis?.translation || '',
      romanization: analysis?.romanization || '',
      language: analysis?.language || '',
      register: analysis?.register || '',
      explanation: analysis?.explanation || '',
      dailyAlternative: analysis?.dailyAlternative || '',
      dailyAlternativeTranslation: analysis?.dailyAlternativeTranslation || '',
      wordGlosses: analysis?.wordGlosses || [],
    },
    nearby,
  };
}

function renderChat(focusInput = false) {
  const context = chatContext(state.coachIndex >= 0 ? state.coachIndex : state.activeIndex);
  if (!context) {
    elements.coachBody.innerHTML = '<div class="coach-intro"><p>Play a song, then ask about the lyric you are looking at.</p></div>';
    return;
  }
  const chat = currentChat();
  const messages = chat.messages.map((message) => `<div class="chat-message ${message.role}">${chatMessageHTML(message.content)}${chatLanguageBlocksHTML(message.languageBlocks)}</div>`).join('');
  const empty = messages ? '' : `<div class="chat-empty"><strong>Ask about this lyric</strong><span>Grammar, meaning, pronunciation, culture, or what people would actually say.</span><div class="chat-prompts">
    <button class="chat-prompt" type="button">Break down the grammar</button>
    <button class="chat-prompt" type="button">Would people say this in daily life?</button>
    <button class="chat-prompt" type="button">Explain every word</button>
  </div></div>`;
  const thinking = state.chatSending ? '<div class="chat-message assistant chat-thinking" aria-label="Thinking"><i></i><i></i><i></i></div>' : '';
  const error = state.chatError ? `<div class="chat-error">${escapeHTML(state.chatError)}</div>` : '';
  const focusWords = glossedWordsHTML(context.focus.nativeScript, { wordGlosses: context.focus.wordGlosses }, 'chat-context-word');
  elements.coachBody.innerHTML = `<div class="chat-shell">
    <div class="chat-context"><small>ASKING ABOUT</small><strong>${focusWords}</strong>${context.focus.romanization ? `<span class="chat-context-romanization">${escapeHTML(lowercaseRomanization(context.focus.romanization))}</span>` : ''}${context.focus.translation ? `<span class="chat-context-translation">${escapeHTML(context.focus.translation)}</span>` : ''}</div>
    <div class="chat-messages">${empty}${messages}${thinking}${error}</div>
    <form class="chat-composer"><textarea rows="1" aria-label="Ask about this lyric" placeholder="Ask about this lyric…">${escapeHTML(chat.draft || '')}</textarea><button class="chat-send" type="submit" aria-label="Send question" ${state.chatSending ? 'disabled' : ''}>↑</button></form>
  </div>`;
  const messageList = elements.coachBody.querySelector('.chat-messages');
  messageList.scrollTop = messageList.scrollHeight;
  const textarea = elements.coachBody.querySelector('textarea');
  textarea.addEventListener('input', () => { chat.draft = textarea.value; chat.updatedAt = Date.now(); saveChats(); });
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      elements.coachBody.querySelector('.chat-composer').requestSubmit();
    }
  });
  elements.coachBody.querySelector('.chat-composer').addEventListener('submit', (event) => {
    event.preventDefault();
    sendChatQuestion(textarea.value);
  });
  for (const prompt of elements.coachBody.querySelectorAll('.chat-prompt')) prompt.addEventListener('click', () => sendChatQuestion(prompt.textContent));
  if (focusInput) textarea.focus();
}

async function sendChatQuestion(rawQuestion) {
  const question = String(rawQuestion || '').trim();
  const index = state.coachIndex >= 0 ? state.coachIndex : state.activeIndex;
  const context = chatContext(index);
  if (!question || !context || state.chatSending) return;
  setCoachPinned(true);
  const chat = currentChat();
  const previousHistory = chat.messages.slice(-8).map((message) => ({ role: message.role, content: chatHistoryContent(message) }));
  chat.messages.push({ role: 'user', content: question, lineIndex: index, createdAt: Date.now() });
  chat.messages = chat.messages.slice(-40);
  chat.draft = '';
  chat.updatedAt = Date.now();
  state.chatSending = true;
  state.chatError = '';
  saveChats();
  renderChat();
  try {
    const result = await window.bol.askCoach({ track: state.track, focus: context.focus, nearby: context.nearby, history: previousHistory, question });
    chat.messages.push({ role: 'assistant', content: result.answer, languageBlocks: result.languageBlocks, lineIndex: index, createdAt: Date.now() });
    chat.messages = chat.messages.slice(-40);
    chat.updatedAt = Date.now();
    saveChats();
  } catch (error) {
    state.chatError = String(error.message || 'Could not answer that question.').replace(/^Error invoking remote method '[^']+': Error:\s*/, '');
  } finally {
    state.chatSending = false;
    renderChat(true);
  }
}

function updateRows() {
  for (const row of elements.lyricsScroll.querySelectorAll('.lyric-row')) {
    const index = Number(row.dataset.index);
    row.classList.toggle('active', index === state.activeIndex);
    row.classList.toggle('hovered', index === state.hoveredIndex);
    row.classList.toggle('pinned', state.coachPinned && index === state.coachIndex);
  }
}

function selectCoachLine(index, hovered = false) {
  if (hovered) state.hoveredIndex = index;
  updateRows();
  if (state.coachPinned && index !== state.coachIndex) return;
  state.coachIndex = index;
  if (state.coachMode === 'chat') {
    renderChat();
    return;
  }
  const line = state.lyrics.lines.find((item) => item.index === index);
  const analysis = analysisFor(index);
  if (!line || !analysis) {
    if (state.isAnalyzing) {
      elements.coachBody.innerHTML = `<div class="analysis-loading line-loading">
        <span class="analysis-spinner"></span>
        <strong>Preparing line coaching</strong>
        ${line ? `<p class="loading-source">${escapeHTML(line.text)}</p>` : ''}
        <span class="loading-detail">Word meanings and usage are on the way</span>
        <span class="loading-elapsed"></span>
      </div>`;
      updateAnalysisElapsed();
    } else {
      elements.coachBody.innerHTML = state.analysis && !state.analysisError
        ? '<div class="coach-intro"><p>This line has no analysis yet.</p></div>'
        : analysisUnavailableHTML();
    }
    return;
  }
  const alternative = analysis.dailyAlternative
    ? `<div class="alternative"><small>SAY THIS IN DAILY LIFE</small><p>${glossedWordsHTML(analysis.dailyAlternative, { wordGlosses: analysis.dailyAlternativeWordGlosses }, 'coach-word')}</p>${analysis.dailyAlternativeTranslation ? `<span class="alternative-translation">${escapeHTML(analysis.dailyAlternativeTranslation)}</span>` : ''}<button class="save-phrase-button" data-save-daily-phrase type="button">＋ Save daily phrase</button></div>` : '';
  const languageWarning = languageLabel(analysis);
  const languageBadge = languageWarning
    ? `<span class="coach-language-badge ${analysis.targetLanguageFit}">${escapeHTML(languageWarning)}</span>` : '';
  const verdict = learningVerdict(analysis);
  const quote = glossedWordsHTML(line.text, analysis, 'coach-word');
  elements.coachBody.innerHTML = `<div class="coach-card">
    <div class="learning-verdict ${verdict.className}"><span class="verdict-icon">${verdict.className === 'learn' ? '✓' : '!'}</span><span><strong>${verdict.title}</strong><small>${escapeHTML(verdict.detail)}</small></span></div>
    <div class="coach-focus">
      <div class="coach-badges"><span class="register-badge ${analysis.register}">${escapeHTML(analysis.register)}</span>${languageBadge}</div>
      <p class="coach-quote">${quote}</p>
      <div class="coach-translation"><small>ENGLISH</small><span>${escapeHTML(analysis.translation)}</span></div>
    </div>
    <button class="save-phrase-button" data-save-lyric-phrase type="button">＋ Save phrase</button>
    <div class="explanation-block"><small>WHY IT MATTERS</small><p>${escapeHTML(analysis.explanation)}</p></div>
    ${alternative}
    <button class="ask-line-button" type="button">✦ Ask a follow-up</button>
  </div>`;
  const quoteContainer = elements.coachBody.querySelector('.coach-quote');
  if (quoteContainer) attachCoachWordActions(quoteContainer, {
    text: line.text,
    translation: analysis.translation,
    wordGlosses: analysis.wordGlosses || [],
    language: analysis.language,
    timeMs: line.timeMs,
    lyricIndex: line.index,
  });
  const alternativeContainer = elements.coachBody.querySelector('.alternative p');
  if (alternativeContainer) attachCoachWordActions(alternativeContainer, {
    text: analysis.dailyAlternative,
    translation: analysis.dailyAlternativeTranslation,
    wordGlosses: analysis.dailyAlternativeWordGlosses || [],
    language: state.settings.targetLanguage,
    timeMs: line.timeMs,
    lyricIndex: line.index,
  });
  const lyricPhraseButton = elements.coachBody.querySelector('[data-save-lyric-phrase]');
  if (lyricPhraseButton) {
    lyricPhraseButton.dataset.originalLabel = '＋ Save phrase';
    lyricPhraseButton.addEventListener('click', () => saveVocabularyItem(phrasePayload(line.text, analysis, { timeMs: line.timeMs, lyricIndex: line.index }), lyricPhraseButton));
  }
  const dailyPhraseButton = elements.coachBody.querySelector('[data-save-daily-phrase]');
  if (dailyPhraseButton) {
    dailyPhraseButton.dataset.originalLabel = '＋ Save daily phrase';
    const dailyRomanization = (analysis.dailyAlternativeWordGlosses || []).map((gloss) => gloss.romanization).filter(Boolean).join(' ');
    dailyPhraseButton.addEventListener('click', () => saveVocabularyItem(phrasePayload(analysis.dailyAlternative, {
      romanization: dailyRomanization,
      translation: analysis.dailyAlternativeTranslation,
      language: state.settings.targetLanguage,
    }, { timeMs: line.timeMs, lyricIndex: line.index }), dailyPhraseButton));
  }
  elements.coachBody.querySelector('.ask-line-button').addEventListener('click', () => setCoachMode('chat', true));
}

function escapeHTML(value = '') { const div = document.createElement('div'); div.textContent = value; return div.innerHTML; }
function lowercaseRomanization(value = '') { return String(value).toLocaleLowerCase('en'); }

function setEmpty(title, message) {
  elements.lyricsScroll.hidden = true;
  elements.emptyState.hidden = false;
  elements.emptyTitle.textContent = title;
  elements.emptyMessage.textContent = message;
  if (state.coachMode === 'chat') renderChat();
  else elements.coachBody.innerHTML = '<div class="coach-intro"><p>Play a song to begin learning.</p></div>';
  elements.currentLineDock.hidden = true;
  elements.syncStatus.hidden = true;
}

function renderAlternateLyricsControl() {
  elements.alternateLyricsButton.disabled = state.alternateLyricsBusy || state.mode !== 'spotify';
  elements.alternateLyricsButton.textContent = state.alternateLyricsBusy ? 'Searching alternatives…' : '↻ Try alternate lyrics';
}

async function tryAlternateLyrics() {
  if (state.alternateLyricsBusy || state.mode !== 'spotify') return;
  const token = state.loadToken;
  const track = { ...state.track, positionMs: estimatedPosition(), observedAt: Date.now() };
  state.alternateLyricsBusy = true;
  renderAlternateLyricsControl();
  try {
    const lyrics = await window.bol.fetchAlternateLyrics({ track, excludedIds: state.triedLyricsIds, currentLines: state.lyrics.lines });
    if (token !== state.loadToken) return;
    if (!lyrics) {
      showToast('No other original-script lyrics found for this recording.', 5000);
      return;
    }
    showToast(lyrics.synced ? 'Found alternate lyrics in the original script.' : 'Found original-script lyrics without timing.', 5000);
    await loadTrack({ ...state.track, positionMs: estimatedPosition(), observedAt: Date.now() }, lyrics);
  } catch (error) {
    if (token === state.loadToken) showToast(String(error.message || 'Could not search for alternate lyrics.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''), 5000);
  } finally {
    if (token === state.loadToken) { state.alternateLyricsBusy = false; renderAlternateLyricsControl(); }
  }
}

async function loadTrack(track, replacement = null) {
  const token = ++state.loadToken;
  state.alternateLyricsBusy = false;
  if (!replacement) state.triedLyricsIds = [];
  cancelCoachHoverExit();
  state.track = track;
  state.positionBase = track.positionMs;
  state.positionObservedAt = track.observedAt || Date.now();
  state.lyrics = { synced: false, lines: [] };
  lyricSearch.refresh();
  state.translations = new Map();
  state.translationRequestId = '';
  state.analysis = null;
  state.analysisRequestId = '';
  state.isAnalyzing = false;
  state.analysisError = '';
  stopAnalysisTimer();
  elements.translationStatus.hidden = true;
  elements.syncStatus.hidden = true;
  elements.languageDetectionStatus.hidden = true;
  elements.languageDetectionStatus.title = '';
  state.activeIndex = -1;
  state.hoveredIndex = null;
  state.coachIndex = -1;
  setCoachPinned(false);
  state.chatError = '';
  elements.lyricsScroll.scrollTop = 0;
  renderTrack();
  setEmpty('Finding synchronized lyrics…', `${track.title} · ${track.artist}`);
  try {
    const lyrics = replacement || await window.bol.fetchLyrics(track);
    if (token !== state.loadToken) return;
    state.lyrics = lyrics;
    if (lyrics.id != null) state.triedLyricsIds.push(lyrics.id);
    if (!state.lyrics.lines.length) throw new Error('This track is instrumental.');
    renderLyrics();
    syncAnalyzeButtonVisibility();
    await translateCurrentSong(token);
    if (token === state.loadToken) await analyzeCurrentSong(true);
  } catch (error) {
    if (token !== state.loadToken) return;
    setEmpty('Lyrics weren’t found', String(error.message || 'Try another song.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''));
    elements.analyzeButton.hidden = true;
  }
}

async function translateCurrentSong(loadToken) {
  if (!state.lyrics?.lines?.length) return;
  const requestId = crypto.randomUUID();
  state.translationRequestId = requestId;
  elements.translationStatus.hidden = false;
  elements.translationStatus.textContent = 'Translating…';
  try {
    const result = await window.bol.translate({ track: state.track, lines: state.lyrics.lines, requestId });
    if (loadToken !== state.loadToken) return;
    applyTranslationLines(result.lines || []);
    renderLyrics();
    renderCurrentLineDock();
  } catch (error) {
    if (loadToken !== state.loadToken) return;
    const message = String(error.message || 'English translations could not load.').replace(/^Error invoking remote method '[^']+': Error:\s*/, '');
    showToast(message, 5000);
  } finally {
    if (loadToken === state.loadToken) elements.translationStatus.hidden = true;
  }
}

function applyTranslationLines(lines) {
  for (const line of lines) {
    state.translations.set(line.index, line.translation);
    const translation = elements.lyricsScroll.querySelector(`.lyric-row[data-index="${line.index}"] .lyric-translation`);
    if (translation) translation.textContent = line.translation;
  }
  renderCurrentLineDock();
  lyricSearch.refresh();
}

window.bol.onTranslationProgress(({ requestId, lines }) => {
  if (!requestId || requestId !== state.translationRequestId) return;
  applyTranslationLines(lines || []);
});

window.bol.onAnalysisProgress(({ requestId, lines, completed, total }) => {
  if (!requestId || requestId !== state.analysisRequestId || !state.isAnalyzing) return;
  state.analysis = { lines, partial: true };
  elements.languageDetectionStatus.textContent = `Coaching ${completed}/${total} lines`;
  elements.analyzeButton.innerHTML = `<span>✦</span> Coaching ${completed}/${total} lines…`;
  const selectedIndex = state.coachIndex >= 0 ? state.coachIndex : state.activeIndex;
  const scrollTop = elements.lyricsScroll.scrollTop;
  // Keep a conversation and its input intact while background coaching arrives.
  if (state.coachMode === 'coach') {
    renderLyrics();
    elements.lyricsScroll.scrollTop = scrollTop;
    selectCoachLine(selectedIndex, false);
  }
  lyricSearch.refresh();
});

async function analyzeCurrentSong(automatic = false) {
  if (!state.lyrics?.lines?.length || state.isAnalyzing || (state.analysis && !state.analysis.partial)) return;
  const loadToken = state.loadToken;
  const requestId = crypto.randomUUID();
  state.analysisRequestId = requestId;
  syncAnalyzeButtonVisibility();
  elements.analyzeButton.disabled = true;
  state.isAnalyzing = true;
  state.analysisError = '';
  startAnalysisTimer();
  elements.languageDetectionStatus.hidden = false;
  elements.languageDetectionStatus.classList.remove('unavailable');
  elements.languageDetectionStatus.textContent = 'Preparing coaching…';
  elements.languageDetectionStatus.title = '';
  elements.analyzeButton.innerHTML = '<span>✦</span> Reading the language…';
  if (state.coachMode === 'coach') elements.coachBody.innerHTML = `<div class="analysis-loading">
    <span class="analysis-spinner"></span>
    <strong>Preparing line coaching</strong>
    <p>Adding word meanings, pronunciation, and everyday usage.</p>
    <span class="loading-detail">Lines appear as they become ready</span>
    <span class="loading-elapsed">0s elapsed</span>
  </div>`;
  try {
    const analysis = await window.bol.analyze({ track: state.track, lines: state.lyrics.lines, requestId,
      priorityIndex: state.coachIndex >= 0 ? state.coachIndex : Math.max(0, state.activeIndex) });
    if (loadToken !== state.loadToken || requestId !== state.analysisRequestId) return;
    state.analysis = analysis;
    state.isAnalyzing = false;
    state.analysisError = '';
    stopAnalysisTimer();
    renderTrackLanguages();
    const scrollTop = elements.lyricsScroll.scrollTop;
    renderLyrics();
    elements.lyricsScroll.scrollTop = scrollTop;
    renderCurrentLineDock();
    selectCoachLine(state.coachIndex >= 0 ? state.coachIndex : Math.max(0, state.activeIndex), false);
    elements.analyzeButton.hidden = true;
    elements.languageDetectionStatus.title = '';
  } catch (error) {
    if (loadToken !== state.loadToken || requestId !== state.analysisRequestId) return;
    state.isAnalyzing = false;
    stopAnalysisTimer();
    elements.languageDetectionStatus.hidden = false;
    elements.languageDetectionStatus.classList.add('unavailable');
    elements.languageDetectionStatus.textContent = state.analysis?.lines?.length ? 'Coaching incomplete' : 'Language not analyzed';
    elements.analyzeButton.disabled = false;
    elements.analyzeButton.innerHTML = '<span>✦</span> Analyze this song';
    const message = String(error.message || 'Analysis failed. Please try again.')
      .replace(/^Error invoking remote method '[^']+':\s*(?:\w*Error:\s*)?/, '');
    state.analysisError = message;
    elements.languageDetectionStatus.title = message;
    if (state.coachMode === 'chat') renderChat();
    else elements.coachBody.innerHTML = analysisUnavailableHTML();
    syncAnalyzeButtonVisibility();
    if (!automatic || !/API key/i.test(message)) showToast(message, 6000);
  }
}

async function pollSpotify() {
  if (state.spotifyPollInFlight) return;
  state.spotifyPollInFlight = true;
  try {
    const spotify = await window.bol.spotifyState();
    if (!spotify.available) {
      setSource(spotify.reason, false);
      if (state.mode === 'waiting') setEmpty('Waiting for Spotify', spotify.reason);
      return;
    }
    setSource(spotify.isPlaying ? 'Listening to Spotify' : 'Spotify paused', true);
    const key = trackKey(spotify);
    state.mode = 'spotify';
    state.positionBase = spotify.positionMs;
    state.positionObservedAt = spotify.observedAt;
    state.track.isPlaying = spotify.isPlaying;
    state.track.positionMs = spotify.positionMs;
    if (state.repeatMode !== 'track') state.repeatMode = spotify.repeatMode || 'off';
    elements.playingBars.classList.toggle('paused', !spotify.isPlaying);
    renderRepeatControl();
    if (key !== state.lastRealTrackKey) {
      state.lastRealTrackKey = key;
      loadTrack(spotify);
      rememberTrack(spotify);
    }
  } catch (error) {
    setSource('Spotify connection unavailable', false);
  } finally {
    state.spotifyPollInFlight = false;
  }
}

async function cycleRepeatMode() {
  if (state.mode !== 'spotify') return;
  const previous = state.repeatMode;
  const modes = { off: 'context', context: 'track', track: 'off' };
  state.repeatMode = modes[previous] || 'off';
  state.repeatRestarting = false;
  renderRepeatControl();
  try {
    await window.bol.spotifyControl(state.repeatMode === 'off' ? 'repeatOff' : 'repeatContext');
    const messages = {
      off: 'Repeat off',
      context: 'Repeating this playlist or album',
      track: 'Repeating this track · Spotify repeat is on',
    };
    showToast(messages[state.repeatMode]);
    scheduleSpotifyPoll(250);
  } catch (error) {
    state.repeatMode = previous;
    renderRepeatControl();
    showToast(String(error.message || 'Could not change repeat mode.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''));
  }
}

async function controlPlayback(action) {
  if (state.mode !== 'spotify') return;
  try {
    if (action === 'playPause') {
      const currentPosition = estimatedPosition();
      state.track.isPlaying = !state.track.isPlaying;
      state.positionBase = currentPosition;
      state.positionObservedAt = Date.now();
      renderTrack();
    }
    await window.bol.spotifyControl(action);
    scheduleSpotifyPoll(250);
  } catch (error) {
    showToast(String(error.message || 'Spotify control failed.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''));
    await pollSpotify();
  }
}

async function seekToLine(line) {
  if (state.mode !== 'spotify' || !state.lyrics.synced || !Number.isFinite(line?.timeMs)) return;
  const positionMs = Math.max(0, line.timeMs);
  setCoachPinned(false);
  state.hoveredIndex = null;
  state.positionBase = positionMs;
  state.positionObservedAt = Date.now();
  state.track.positionMs = positionMs;
  state.track.isPlaying = true;
  state.activeIndex = line.index;
  state.userBrowsing = false;
  updateRows();
  renderCurrentLineDock();
  selectCoachLine(line.index, false);
  renderTrack();
  try {
    await window.bol.spotifySeek(positionMs, true);
    scheduleSpotifyPoll(250);
  } catch (error) {
    showToast(String(error.message || 'Could not jump to that lyric.').replace(/^Error invoking remote method '[^']+': Error:\s*/, ''));
    await pollSpotify();
  }
}

function tick() {
  const position = estimatedPosition();
  elements.elapsedTime.textContent = formatTime(position);
  const progress = state.track.durationMs ? Math.min(100, position / state.track.durationMs * 100) : 0;
  elements.progressFill.style.width = `${progress}%`;
  if (state.repeatMode === 'track'
    && state.track.isPlaying
    && state.track.durationMs > 0
    && state.track.durationMs - position <= 350
    && position > 1000
    && !state.repeatRestarting) {
    state.repeatRestarting = true;
    state.positionBase = 0;
    state.positionObservedAt = Date.now();
    state.track.positionMs = 0;
    window.bol.spotifySeek(0, true)
      .then(() => scheduleSpotifyPoll(250))
      .catch((error) => showToast(String(error.message || 'Could not repeat this track.').replace(/^Error invoking remote method '[^']+': Error:\s*/, '')))
      .finally(() => { state.repeatRestarting = false; });
  }
  if (!state.lyrics?.synced) return;
  let next = -1;
  for (const line of state.lyrics.lines) {
    if (line.timeMs > position) break;
    next = line.index;
  }
  if (next !== state.activeIndex) {
    state.activeIndex = next;
    updateRows();
    const row = elements.lyricsScroll.querySelector(`[data-index="${next}"]`);
    if (row && state.hoveredIndex === null && !state.userBrowsing && !lyricSearch.open) {
      scrollToActive();
    }
    renderCurrentLineDock();
    if (!state.coachPinned) selectCoachLine(next, false);
  }
}

function scheduleSpotifyPoll(delay) {
  clearTimeout(spotifyPollTimer);
  const nextDelay = delay ?? (document.hidden ? 10000 : state.track.isPlaying ? 3000 : 5000);
  spotifyPollTimer = setTimeout(async () => {
    await pollSpotify();
    scheduleSpotifyPoll();
  }, nextDelay);
}

function scheduleTick(delay) {
  clearTimeout(tickTimer);
  const nextDelay = delay ?? (state.repeatMode === 'track' && state.track.isPlaying ? 200 : document.hidden ? 1000 : state.track.isPlaying ? 250 : 1000);
  tickTimer = setTimeout(() => {
    tick();
    scheduleTick();
  }, nextDelay);
}

async function openSettings() {
  state.settings = await window.bol.loadSettings();
  elements.targetLanguageInput.value = state.settings.targetLanguage || 'Hindi';
  elements.modelInput.value = state.settings.model || 'gpt-4o-mini';
  elements.apiKeyInput.value = '';
  const keyUnreadable = state.settings.apiKeyStatus === 'unreadable';
  elements.apiKeyInput.placeholder = state.settings.apiKey ? 'Saved securely · enter to replace' : keyUnreadable ? 'Enter key again to restore access' : 'sk-…';
  elements.apiKeyStatus.textContent = keyUnreadable
    ? 'A saved key was found, but macOS can no longer decrypt it. Enter the key again to secure it with your current login keychain.'
    : 'Used for translation and daily-speech notes. Encrypted in macOS safe storage.';
  elements.apiKeyStatus.classList.toggle('settings-warning', keyUnreadable);
  elements.settingsDialog.showModal();
}

elements.settingsButton.addEventListener('click', openSettings);
elements.historyPopover.addEventListener('toggle', (event) => {
  const open = event.newState === 'open';
  elements.historyButton.setAttribute('aria-expanded', String(open));
  if (open) {
    renderRecentTracks();
    positionHistoryPopover();
  }
});
window.addEventListener('resize', () => {
  if (elements.historyPopover.matches(':popover-open')) positionHistoryPopover();
});
elements.flashcardsButton.addEventListener('click', openFlashcards);
elements.flashcardsCloseButton.addEventListener('click', () => elements.flashcardsDialog.close());
elements.browseFlashcardsTab.addEventListener('click', () => setFlashcardMode('browse'));
elements.studyFlashcardsTab.addEventListener('click', () => setFlashcardMode('study'));
elements.dialogueFlashcardsTab.addEventListener('click', () => setFlashcardMode('dialogue'));
elements.vocabularyAddForm.addEventListener('submit', addOwnVocabulary);
for (const dialog of [elements.flashcardsDialog, elements.settingsDialog]) {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}
elements.homeButton.addEventListener('click', pollSpotify);
elements.spotifyButton.addEventListener('click', () => state.track.spotifyUrl && window.bol.openExternal(state.track.spotifyUrl));
elements.apiKeyHelp.addEventListener('click', () => window.bol.openExternal('https://platform.openai.com/api-keys'));
elements.analyzeButton.addEventListener('click', () => analyzeCurrentSong(false));
elements.coachModeButton.addEventListener('click', () => setCoachMode('coach'));
elements.chatModeButton.addEventListener('click', () => setCoachMode('chat', true));
elements.previousButton.addEventListener('click', () => controlPlayback('previous'));
elements.playPauseButton.addEventListener('click', () => controlPlayback('playPause'));
elements.nextButton.addEventListener('click', () => controlPlayback('next'));
elements.repeatButton.addEventListener('click', cycleRepeatMode);
elements.alternateLyricsButton.addEventListener('click', tryAlternateLyrics);
elements.currentLineDock.addEventListener('click', resumeLiveLine);
elements.lyricsScroll.addEventListener('mouseleave', scheduleCoachHoverExit);
elements.lyricsScroll.addEventListener('scroll', () => {
  updateCurrentLineDockVisibility();
  if (state.programmaticScroll) return;
  state.userBrowsing = true;
  clearTimeout(state.browseTimer);
  state.browseTimer = setTimeout(() => { state.userBrowsing = false; }, 12000);
}, { passive: true });
new ResizeObserver(updateCurrentLineDockVisibility).observe(elements.lyricsScroll);
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    openLyricSearch();
    return;
  }
  if (lyricSearch.open && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'g') {
    event.preventDefault();
    lyricSearch.move(event.shiftKey ? -1 : 1);
    return;
  }
  if (event.key === 'Escape' && lyricSearch.open) {
    event.preventDefault();
    lyricSearch.close();
    return;
  }
  if (event.key === 'Escape' && elements.historyPopover.matches(':popover-open')) {
    event.preventDefault();
    elements.historyPopover.hidePopover();
    elements.historyButton.focus();
    return;
  }
  if (event.key === 'Escape' && !elements.settingsDialog.open && !elements.flashcardsDialog.open) {
    event.preventDefault();
    resumeLiveLine();
    return;
  }
  if (elements.flashcardsDialog.open && state.flashcardMode === 'study' && !event.repeat) {
    const target = event.target;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable;
    if (!typing && !state.studyRevealed && ['Space', 'Enter'].includes(event.code)) {
      event.preventDefault();
      revealStudyAnswer();
      return;
    }
    const ratings = { Digit1: 'again', Digit2: 'hard', Digit3: 'good', Digit4: 'easy' };
    if (!typing && state.studyRevealed && ratings[event.code]) {
      event.preventDefault();
      rateStudyCard(ratings[event.code]);
      return;
    }
    if (!typing && state.studyRevealed && ['Space', 'Enter'].includes(event.code)) {
      event.preventDefault();
      rateStudyCard('good');
      return;
    }
  }
  if (event.code !== 'Space' || event.repeat || state.mode !== 'spotify') return;
  const target = event.target;
  const isInteractive = target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLButtonElement
    || target?.isContentEditable
    || elements.settingsDialog.open
    || elements.flashcardsDialog.open;
  if (isInteractive) return;
  event.preventDefault();
  controlPlayback('playPause');
});
document.addEventListener('visibilitychange', () => {
  scheduleSpotifyPoll(document.hidden ? 10000 : 0);
  scheduleTick(0);
});
elements.coachPanel.addEventListener('pointerdown', () => {
  setCoachPinned(true);
  cancelCoachHoverExit();
});
elements.coachPanel.addEventListener('focusin', () => {
  setCoachPinned(true);
  cancelCoachHoverExit();
});
document.addEventListener('pointermove', (event) => {
  const word = event.target.closest?.('.coach-word, .lyric-word, .chat-context-word, .example-word');
  if (word) positionGlossAbovePointer(word, event);
});
elements.settingsForm.addEventListener('submit', async (event) => {
  if (event.submitter?.value !== 'default') return;
  event.preventDefault();
  const next = {
    targetLanguage: elements.targetLanguageInput.value.trim() || 'Hindi',
    model: elements.modelInput.value.trim() || 'gpt-4o-mini',
    apiKey: elements.apiKeyInput.value.trim() || state.settings.apiKey,
  };
  await window.bol.saveSettings(next);
  state.settings = next;
  elements.languageLabel.textContent = `Learning ${next.targetLanguage}`;
  elements.settingsDialog.close();
  showToast('Settings saved');
  if (state.mode === 'spotify' && !state.analysis) analyzeCurrentSong(true);
});

async function init() {
  state.chats = loadChats();
  try {
    const dialogue = JSON.parse(localStorage.getItem(dialogueStorageKey) || 'null');
    if (dialogue && Array.isArray(dialogue.turns) && Array.isArray(dialogue.vocabulary)) state.practiceDialogue = dialogue;
  } catch { state.practiceDialogue = null; }
  try {
    const saved = JSON.parse(localStorage.getItem(vocabularyChatStorageKey) || '{}');
    state.vocabularyChats = Object.fromEntries(Object.entries(saved || {}).filter(([, chat]) => Array.isArray(chat?.messages) && typeof chat.draft === 'string'));
  } catch { state.vocabularyChats = {}; }
  state.recentTracks = loadRecentTracks();
  renderRecentTracks();
  state.settings = await window.bol.loadSettings();
  state.flashcards = await window.bol.listFlashcards();
  updateFlashcardCount();
  elements.languageLabel.textContent = `Learning ${state.settings.targetLanguage || 'Hindi'}`;
  renderTrack();
  setSource('Finding Spotify…', false);
  setEmpty('Waiting for Spotify', 'Open Spotify on this Mac. Bol will follow the current track automatically.');
  await pollSpotify();
  scheduleSpotifyPoll();
  scheduleTick(0);
  setInterval(() => {
    if (elements.flashcardsDialog.open && state.flashcardMode === 'study' && !state.studyRevealed) renderFlashcards();
  }, 30000);
}

init();
