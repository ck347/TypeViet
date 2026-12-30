/**
 * Stateful IME Composition Buffer & Keystroke State Machine.
 * Mirrors desktop IME pre-edit lifecycle (TSF ITfComposition / macOS IMK setMarkedText).
 */
export class IMEEngine {
  /**
   * @param {import('./decoder.js').ViterbiDecoder} decoder
   * @param {import('./lm.js').UserDictionary} userDict
   * @param {{ decodeOnSpace?: boolean, accentStyle?: 'modern' | 'traditional', telexForce?: boolean }} [options]
   */
  constructor(decoder, userDict, options = {}) {
    this.decoder = decoder;
    this.userDict = userDict;
    this.committedText = '';
    this.rawBuffer = '';
    /** @type {Record<number, string>} */
    this.pins = {};
    this.rawMode = false;
    this.decodeOnSpace = options.decodeOnSpace ?? true;
    this.accentStyle = options.accentStyle ?? 'modern';
    this.telexForce = options.telexForce ?? true;
    this.focusedWordIndex = -1;
    this.lastResult = this.decoder.decode('');
  }

  _redecode() {
    this.lastResult = this.decoder.decode(this.rawBuffer, {
      pins: this.pins,
      decodeTrailing: !this.decodeOnSpace,
      rawMode: this.rawMode,
      accentStyle: this.accentStyle,
      telexForce: this.telexForce,
    });

    const words = this.lastResult.words;
    for (const key of Object.keys(this.pins)) {
      const idx = Number(key);
      if (idx >= words.length) {
        delete this.pins[idx];
      }
    }

    if (words.length === 0) {
      this.focusedWordIndex = -1;
    } else if (this.focusedWordIndex < 0 || this.focusedWordIndex >= words.length) {
      const lastDecoded = [...words].reverse().find((w) => !w.pending);
      this.focusedWordIndex = lastDecoded ? lastDecoded.wordIndex : words.length - 1;
    }
    return this.getState();
  }

  setRawBuffer(raw) {
    this.rawBuffer = raw;
    this._redecode();
    return this.getState();
  }

  handleKey(key, opts = {}) {
    if (key === 'Backspace') {
      if (this.rawBuffer.length > 0) {
        this.rawBuffer = this.rawBuffer.slice(0, -1);
        this.focusedWordIndex = -1;
        return this._redecode();
      }
      if (this.committedText.length > 0) {
        this.committedText = this.committedText.slice(0, -1);
      }
      return this.getState();
    }

    if (key === 'Enter') {
      this.commit();
      if (opts.appendNewlineOnEnter) {
        this.committedText += '\n';
      }
      return this.getState();
    }

    if (key === 'Escape') {
      if (this.rawBuffer.length > 0) {
        this.rawMode = !this.rawMode;
        return this._redecode();
      }
      return this.getState();
    }

    if (key === 'Tab') {
      const words = this.lastResult.words;
      if (words.length > 0) {
        this.focusedWordIndex = (this.focusedWordIndex + 1) % words.length;
      }
      return this.getState();
    }

    if (key.length === 1) {
      this.rawBuffer += key;
      this.focusedWordIndex = -1;

      if (key === '.' || key === '!' || key === '?') {
        this.commit();
        return this.getState();
      }
      return this._redecode();
    }

    return this.getState();
  }

  typeString(text) {
    for (const ch of text) {
      if (ch === '\n') {
        this.handleKey('Enter', { appendNewlineOnEnter: true });
      } else {
        this.handleKey(ch);
      }
    }
    return this.getState();
  }

  selectCandidate(wordIndex, candidateRef) {
    const wordInfo = this.lastResult.words.find((w) => w.wordIndex === wordIndex);
    if (!wordInfo) return this.getState();

    let chosenForm = null;
    if (typeof candidateRef === 'number') {
      chosenForm = wordInfo.candidates[candidateRef]?.form ?? null;
    } else if (typeof candidateRef === 'string') {
      chosenForm = candidateRef;
    }

    if (!chosenForm) return this.getState();

    this.pins[wordIndex] = chosenForm;
    this.focusedWordIndex = wordIndex;

    const prevWord =
      wordIndex > 0
        ? this.lastResult.words.find((w) => w.wordIndex === wordIndex - 1)?.chosen ?? ''
        : '';
    this.userDict.learnOverride(prevWord, chosenForm);

    return this._redecode();
  }

  commit() {
    if (!this.rawBuffer) return this.getState();

    const finalDecode = this.decoder.decode(this.rawBuffer, {
      pins: this.pins,
      decodeTrailing: true,
      rawMode: this.rawMode,
      accentStyle: this.accentStyle,
      telexForce: this.telexForce,
    });

    if (!this.rawMode) {
      this.userDict.learnSequence(
        finalDecode.words.filter((w) => w.known).map((w) => w.chosen),
        0.5
      );
    }

    this.committedText += finalDecode.decoded;
    this.rawBuffer = '';
    this.pins = {};
    this.rawMode = false;
    this.focusedWordIndex = -1;
    this.lastResult = this.decoder.decode('');
    return this.getState();
  }

  setMode({ decodeOnSpace, rawMode, accentStyle, telexForce } = {}) {
    if (typeof decodeOnSpace === 'boolean') {
      this.decodeOnSpace = decodeOnSpace;
    }
    if (typeof rawMode === 'boolean') {
      this.rawMode = rawMode;
    }
    if (accentStyle === 'modern' || accentStyle === 'traditional') {
      this.accentStyle = accentStyle;
    }
    if (typeof telexForce === 'boolean') {
      this.telexForce = telexForce;
    }
    return this._redecode();
  }

  focusWord(wordIndex) {
    if (wordIndex >= 0 && wordIndex < this.lastResult.words.length) {
      this.focusedWordIndex = wordIndex;
    }
    return this.getState();
  }

  reset() {
    this.committedText = '';
    this.rawBuffer = '';
    this.pins = {};
    this.rawMode = false;
    this.focusedWordIndex = -1;
    this.lastResult = this.decoder.decode('');
    return this.getState();
  }

  getState() {
    const preEditText = this.lastResult.decoded;
    return {
      committedText: this.committedText,
      rawBuffer: this.rawBuffer,
      preEditText,
      fullText: this.committedText + preEditText,
      words: this.lastResult.words,
      focusedWordIndex: this.focusedWordIndex,
      rawMode: this.rawMode,
      decodeOnSpace: this.decodeOnSpace,
      accentStyle: this.accentStyle,
      telexForce: this.telexForce,
      lastLatencyMs: this.lastResult.latencyMs,
      userDictStats: this.userDict.stats(),
    };
  }
}
