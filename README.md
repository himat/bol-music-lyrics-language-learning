# Bol

Bol shows the lyrics of the song playing in Spotify alongside line-by-line English translations. Follow along as you listen, hover over words for pronunciation and meaning, and learn how to use the language in everyday conversation. Built for macOS.

## Features

- Reads the current song and live playback position from the Spotify desktop app (no Spotify developer account needed).
- Controls Spotify playback, including repeat off, repeat playlist/album, and repeat-one while Bol is open.
- Fetches synchronized lyrics from LRCLIB and follows the playing line.
- **Try alternate lyrics** searches other matching records for original-script lyrics. It keeps your current lyrics if no suitable alternative is found. When the source is romanized, original-script text also appears as language guidance becomes available.
- Shows line-by-line English translations and word-level romanization/meaning hovers.
- Searches the current song with **⌘F**: original lyrics, English translations, and available romanization. Search ignores case and Latin accents (`a` matches `ā`). Matching romanization appears under the original line. **Enter / Shift+Enter** or **⌘G / ⇧⌘G** moves between matching lines; **Esc** closes search. Live auto-scrolling pauses while search is open.
- Saves words and phrases to a vocabulary collection with flashcard reviews.
- Checks saved vocabulary against its meaning and source context for everyday use. Literary, rare, regional, restricted-sense, or uncertain usage gets a warning and an everyday alternative where useful. Normal grammar, commands, and politeness choices remain informational notes. You can dismiss a warning with **I want to learn this anyway**; the choice is remembered for that note. Existing cards are checked when opened or practiced.
- **Practice dialogues** randomly selects up to six saved items in your learning language and generates a short conversation for reading aloud. Each speaker turn includes native script, romanization, and English; pronunciation and translation can be hidden. Hover over any word for its pronunciation and contextual meaning. Used vocabulary is highlighted, and the latest dialogue is saved on your Mac. Words with usage warnings are excluded unless you explicitly include warnings you have dismissed.
- Lets you chat about each saved word or phrase to explore its meanings, grammar, pronunciation, and examples. Each conversation is saved locally with that vocabulary item.
- Lets you ask follow-up questions about a lyric, with surrounding lines as context.
- Keeps a recently played menu so you can return to songs in Spotify.
- Lets you click a synchronized lyric to play Spotify from that timestamp, including when paused.
- Explains whether a phrase sounds natural in everyday speech or is poetic, formal, or uncommon, and suggests a conversational alternative.
- Saves translations and language guidance locally so you can revisit analyzed songs without generating the same results again.

## Download the Mac app

Download the app ZIP from [GitHub Releases](https://github.com/himat/bol-music-lyrics-language-learning/releases/latest), unzip it, and drag **Bol - Language Learning** into Applications.

The current personal build is not Apple-notarized. On first launch, macOS may require right-clicking the app in Applications and choosing **Open**.

## Run it

1. Install dependencies: `npm install`
2. Launch: `npm start`
3. Open Settings in Bol and add an OpenAI API key. The key is encrypted with Electron's macOS safe storage.
4. Start playing a song in the Spotify desktop app. On first use, macOS may ask permission for Bol to communicate with Spotify.

Build the app with `npm run build`. The result is written under `dist/` on Apple Silicon; archive the `.app` bundle before sharing it.

## Notes

Spotify is used as the timing source rather than recording system audio. This is more accurate, works while muted, and avoids Screen Recording permission. Lyrics availability depends on LRCLIB. Bol does not scrape Spotify lyrics.

Bol sends lyric text and song details to OpenAI to generate translations and language guidance. When you ask a question, it also sends your question, the relevant conversation, and nearby lyrics. Vocabulary usage checks send the saved item, meaning, and source context; dialogue practice sends selected vocabulary and its usage notes. Cached translations and guidance, saved vocabulary, recent songs, chat history, and the latest practice dialogue are stored on your Mac. Cached song results are reused when the lyrics and settings match. New questions and vocabulary generation can still make API calls.
