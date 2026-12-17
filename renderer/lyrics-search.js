(function (root) {
  function foldedText(value) {
    let text = '';
    const starts = [], ends = [];
    for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(String(value || ''))) {
      let folded = segment.normalize('NFKD').toLocaleLowerCase('en');
      if (/^\p{Script=Latin}/u.test(folded)) folded = folded.replace(/\p{M}/gu, '');
      for (const character of folded) {
        const part = /\s/u.test(character) ? ' ' : character;
        if (part === ' ' && text.endsWith(' ')) { ends[ends.length - 1] = index + segment.length; continue; }
        text += part;
        for (let i = 0; i < part.length; i++) { starts.push(index); ends.push(index + segment.length); }
      }
    }
    return { text, starts, ends };
  }

  function findTextMatches(value, query) {
    const source = foldedText(value), needle = foldedText(query).text.trim();
    if (!needle) return [];
    const matches = [];
    let at = 0;
    while ((at = source.text.indexOf(needle, at)) !== -1) {
      const start = source.starts[at], end = source.ends[at + needle.length - 1];
      if (!matches.length || start >= matches.at(-1).end) matches.push({ start, end });
      at += needle.length;
    }
    return matches;
  }

  class LyricsSearch {
    constructor({ pane, bar, input, count, previous, next, close, getLine, onNavigate, onClose }) {
      Object.assign(this, { pane, bar, input, count, previous, next, getLine, onNavigate, onClose });
      this.results = [];
      this.current = -1;
      input.addEventListener('input', () => { this.current = -1; this.refresh(true); });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); this.move(event.shiftKey ? -1 : 1); }
      });
      previous.addEventListener('click', () => this.move(-1));
      next.addEventListener('click', () => this.move(1));
      close.addEventListener('click', () => this.close());
    }

    get open() { return !this.bar.hidden; }

    show() {
      this.bar.hidden = false;
      this.input.focus();
      this.input.select();
      this.refresh();
    }

    close() {
      this.bar.hidden = true;
      this.clearHighlights();
      this.input.blur();
      this.onClose?.();
    }

    clearHighlights() {
      CSS.highlights.delete('lyric-find');
      CSS.highlights.delete('lyric-find-current');
      this.pane.querySelectorAll('.lyric-find-romanization').forEach((element) => element.remove());
      this.pane.querySelectorAll('.lyric-find-hit, .lyric-find-current').forEach((row) => row.classList.remove('lyric-find-hit', 'lyric-find-current'));
    }

    rangesFor(element) {
      if (!element) return [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let node, length = 0;
      while ((node = walker.nextNode())) { nodes.push({ node, start: length, end: length + node.length }); length += node.length; }
      return findTextMatches(element.textContent, this.input.value).map(({ start, end }) => {
        const first = nodes.find((item) => item.end > start);
        const last = nodes.find((item) => item.end >= end);
        const range = document.createRange();
        range.setStart(first.node, start - first.start);
        range.setEnd(last.node, end - last.start);
        return range;
      });
    }

    refresh(scroll = false) {
      const previousIndex = this.results[this.current]?.index;
      this.clearHighlights();
      this.results = [];
      if (!this.open) return;
      for (const row of this.pane.querySelectorAll('.lyric-row')) {
        const index = Number(row.dataset.index), line = this.getLine(index);
        if (!line) continue;
        const fields = [line.original, line.rawOriginal, line.translation, line.nativeScript, line.romanization];
        if (!fields.some((field) => findTextMatches(field, this.input.value).length)) continue;
        row.classList.add('lyric-find-hit');
        const original = row.querySelector('.lyric-original > span');
        const translation = row.querySelector('.lyric-translation');
        const ranges = [...this.rangesFor(original), ...this.rangesFor(translation)];
        // Romanization may only exist in the analysis/hover data. Reveal it on
        // matching rows so the learner can see why a Latin-script query matched.
        if (findTextMatches(line.romanization, this.input.value).length && !findTextMatches(line.original, this.input.value).length) {
          const romanization = document.createElement('span');
          romanization.className = 'lyric-find-romanization';
          romanization.textContent = line.romanization;
          row.querySelector('.lyric-original').append(romanization);
          ranges.push(...this.rangesFor(romanization));
        }
        this.results.push({ index, row, ranges });
      }
      const preserved = this.results.findIndex((result) => result.index === previousIndex);
      this.current = preserved >= 0 ? preserved : this.results.length ? 0 : -1;
      this.paint();
      if (scroll) this.scrollToCurrent();
    }

    paint() {
      this.pane.querySelectorAll('.lyric-find-current').forEach((row) => row.classList.remove('lyric-find-current'));
      CSS.highlights.set('lyric-find', new Highlight(...this.results.flatMap((result) => result.ranges)));
      const selected = this.results[this.current];
      CSS.highlights.set('lyric-find-current', new Highlight(...(selected?.ranges || [])));
      selected?.row.classList.add('lyric-find-current');
      this.count.textContent = this.results.length ? `${this.current + 1} of ${this.results.length} lines` : this.input.value.trim() ? 'No matches' : 'Search this song';
      this.previous.disabled = this.next.disabled = !this.results.length;
    }

    move(direction) {
      if (!this.results.length) return;
      this.current = (this.current + direction + this.results.length) % this.results.length;
      this.paint();
      this.scrollToCurrent();
    }

    scrollToCurrent() {
      const selected = this.results[this.current];
      if (!selected) return;
      this.onNavigate?.();
      selected.row.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }

  if (typeof module !== 'undefined') module.exports = { findTextMatches };
  else root.LyricsSearch = LyricsSearch;
})(globalThis);
