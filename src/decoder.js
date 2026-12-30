import {
  applyAccentStyle,
  applyCasePattern,
  isValidVietnameseAscii,
  stripAccents,
} from './phonology.js';
import { parseTelexWord } from './telex.js';

const SENTENCE_BREAK_RE = /[.!?\n;:]/;
const MAX_SPAN_WORDS = 55;
const COOCCURRENCE_RADIUS = 8;

// High-frequency function words should not drive distant (>2 words) co-occurrence voting
const FUNCTION_WORDS = new Set([
  'là', 'và', 'của', 'có', 'một', 'các', 'những', 'trong', 'cho', 'với', 'được',
  'ở', 'tại', 'từ', 'đến', 'về', 'này', 'đó', 'ấy', 'thì', 'mà', 'nhưng', 'vì',
  'nên', 'rằng', 'nếu', 'khi', 'như', 'cũng', 'đã', 'đang', 'sẽ', 'không', 'rất',
]);

/**
 * Tokenize input text into word tokens and non-word segments while preserving exact offsets.
 * Words inside URLs, emails, snake_case, digits, or camelCase are kept as verbatim passthroughs.
 *
 * @param {string} text
 * @returns {Array<{ type: 'word' | 'sep', raw: string, start: number, end: number, wordIndex: number }>}
 */
export function tokenize(text) {
  const tokens = [];
  const re =
    /(?:https?:\/\/\S+|\S+@\S+|[A-Za-z0-9_]+(?:[._-][A-Za-z0-9_]+)+|[A-Za-zÀ-ỹ]+)|([^A-Za-zÀ-ỹ]+)/gu;

  let wordIndex = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;

    const isPureLetters = /^[A-Za-zÀ-ỹ]+$/u.test(raw);
    const hasMixedCamel = /[a-z][A-Z]/.test(raw);

    if (isPureLetters && !hasMixedCamel) {
      tokens.push({ type: 'word', raw, start, end, wordIndex: wordIndex++ });
    } else {
      tokens.push({ type: 'sep', raw, start, end, wordIndex: -1 });
    }
  }
  return tokens;
}

/**
 * Linear-time two-pass whole-sentence Vietnamese diacritic decoder:
 *  Pass 1: O(N) linked-list wide-beam Viterbi over interpolated trigram + bigram + unigram + skip-1.
 *  Pass 2: Bidirectional coordinate refinement with bounded ±12 distant co-occurrence.
 *  Supports Telex-forced words, modern vs. traditional accent placement, and sentence LRU caching.
 */
export class ViterbiDecoder {
  /**
   * @param {import('./lm.js').LanguageModel} lm
   * @param {import('./lm.js').UserDictionary} userDict
   * @param {{ beamWidth?: number, maxCandidatesPerWord?: number }} [options]
   */
  constructor(lm, userDict, options = {}) {
    this.lm = lm;
    this.userDict = userDict;
    this.beamWidth = options.beamWidth ?? 14;
    this.maxCandidatesPerWord = options.maxCandidatesPerWord ?? 8;
    /** @type {Map<string, Array<{ chosenLower: string, known: boolean, pinned: boolean, telexForced: boolean, raw: string, ascii: string, candidates: Array<{ form: string, score: number }> }>>} */
    this.sentenceCache = new Map();
    this.maxSentenceCacheSize = 256;
  }

  /**
   * Decode a full input string.
   *
   * @param {string} text
   * @param {{
   *   pins?: Record<number, string>,
   *   decodeTrailing?: boolean,
   *   rawMode?: boolean,
   *   accentStyle?: 'modern' | 'traditional',
   *   telexForce?: boolean,
   * }} [options]
   */
  decode(text, options = {}) {
    const t0 = performance.now();
    const pins = options.pins ?? {};
    const decodeTrailing = options.decodeTrailing ?? true;
    const rawMode = options.rawMode ?? false;
    const accentStyle = options.accentStyle ?? 'modern';
    const telexForce = options.telexForce ?? true;

    const tokens = tokenize(text);
    const wordTokens = tokens.filter((t) => t.type === 'word');

    if (rawMode || wordTokens.length === 0) {
      return {
        input: text,
        decoded: text,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
        words: wordTokens.map((wt) => ({
          wordIndex: wt.wordIndex,
          raw: wt.raw,
          ascii: stripAccents(wt.raw).toLowerCase(),
          chosen: wt.raw,
          pinned: false,
          telexForced: false,
          known: false,
          candidates: [{ form: wt.raw, score: 0 }],
        })),
        tokens,
      };
    }

    const lastToken = tokens[tokens.length - 1];
    const hasTrailingIncompleteWord =
      !decodeTrailing && lastToken && lastToken.type === 'word';

    // Group tokens into sentence spans (splitting very long run-on spans at MAX_SPAN_WORDS)
    const sentences = [];
    let currentSpan = [];
    let wordCountInSpan = 0;

    for (const tok of tokens) {
      if (tok.type === 'word') {
        if (hasTrailingIncompleteWord && tok.wordIndex === lastToken.wordIndex) {
          continue;
        }
        currentSpan.push({ kind: 'word', tok });
        wordCountInSpan++;
        if (wordCountInSpan >= MAX_SPAN_WORDS) {
          sentences.push(currentSpan);
          currentSpan = [];
          wordCountInSpan = 0;
        }
      } else if (SENTENCE_BREAK_RE.test(tok.raw)) {
        if (currentSpan.length > 0) {
          sentences.push(currentSpan);
          currentSpan = [];
          wordCountInSpan = 0;
        }
      } else if (tok.raw.includes(',') && currentSpan.length > 0) {
        currentSpan.push({ kind: 'comma' });
      }
    }
    if (currentSpan.length > 0) {
      sentences.push(currentSpan);
    }

    const decodedByIndex = new Map();

    for (const span of sentences) {
      this._decodeSentenceSpanCached(
        span,
        pins,
        accentStyle,
        telexForce,
        decodedByIndex
      );
    }

    if (hasTrailingIncompleteWord) {
      const ascii = stripAccents(lastToken.raw).toLowerCase();
      const known = this.lm.asciiToCandidates.has(ascii);
      const rawCands = this.lm.getCandidates(ascii).slice(0, 7);
      decodedByIndex.set(lastToken.wordIndex, {
        chosenLower: lastToken.raw,
        known,
        pinned: false,
        telexForced: false,
        raw: lastToken.raw,
        ascii,
        candidates: rawCands.map((c) => ({
          form: applyAccentStyle(applyCasePattern(c.form, lastToken.raw), accentStyle),
          score: Number(c.prior.toFixed(2)),
        })),
        isPending: true,
      });
    }

    // Apply canonical proper-noun casing for multi-word proper phrases
    const properOverrides = new Map();
    for (const span of sentences) {
      const wordsOnly = span.filter((item) => item.kind === 'word').map((item) => item.tok);
      for (let i = 0; i < wordsOnly.length; i++) {
        for (const len of [4, 3, 2]) {
          if (i + len > wordsOnly.length) continue;
          const slice = wordsOnly.slice(i, i + len);
          const allLowerRaw = slice.every((wt) => wt.raw === wt.raw.toLowerCase());
          if (!allLowerRaw) continue;
          const phraseLower = slice
            .map((wt) => decodedByIndex.get(wt.wordIndex)?.chosenLower ?? wt.raw)
            .join(' ');
          const canonical = this.lm.properPhrases.get(phraseLower);
          if (canonical) {
            for (let k = 0; k < len; k++) {
              const info = decodedByIndex.get(slice[k].wordIndex);
              if (info && !info.pinned && !info.telexForced) {
                properOverrides.set(
                  slice[k].wordIndex,
                  applyAccentStyle(canonical[k], accentStyle)
                );
              }
            }
          }
        }
      }
    }

    let decoded = '';
    const wordsResult = [];
    for (const tok of tokens) {
      if (tok.type === 'sep') {
        decoded += tok.raw;
        continue;
      }
      const info = decodedByIndex.get(tok.wordIndex);
      if (!info) {
        decoded += tok.raw;
        continue;
      }
      let finalWord;
      if (info.isPending) {
        finalWord = tok.raw;
      } else if (info.pinned || info.telexForced) {
        finalWord = applyAccentStyle(info.chosenLower, accentStyle);
      } else if (properOverrides.has(tok.wordIndex)) {
        finalWord = properOverrides.get(tok.wordIndex);
      } else if (!info.known) {
        finalWord = tok.raw;
      } else {
        finalWord = applyAccentStyle(
          applyCasePattern(info.chosenLower, tok.raw),
          accentStyle
        );
      }

      decoded += finalWord;
      wordsResult.push({
        wordIndex: tok.wordIndex,
        raw: tok.raw,
        ascii: info.ascii,
        chosen: finalWord,
        pinned: info.pinned,
        telexForced: Boolean(info.telexForced),
        known: info.known,
        pending: Boolean(info.isPending),
        candidates: info.candidates,
      });
    }

    return {
      input: text,
      decoded,
      latencyMs: Number((performance.now() - t0).toFixed(3)),
      words: wordsResult,
      tokens,
    };
  }

  _decodeSentenceSpanCached(span, pins, accentStyle, telexForce, decodedByIndex) {
    // Build a deterministic cache key for this span + local pins + options
    const spanParts = [];
    const pinParts = [];
    let wordPos = 0;
    for (const item of span) {
      if (item.kind === 'comma') {
        spanParts.push(',');
      } else {
        spanParts.push(item.tok.raw);
        if (pins[item.tok.wordIndex]) {
          pinParts.push(`${wordPos}=${pins[item.tok.wordIndex]}`);
        }
        wordPos++;
      }
    }
    const cacheKey = `${this.userDict.version}|${accentStyle}|${telexForce ? 1 : 0}|${spanParts.join(' ')}|${pinParts.join(';')}`;

    const cached = this.sentenceCache.get(cacheKey);
    if (cached) {
      // Touch LRU order
      this.sentenceCache.delete(cacheKey);
      this.sentenceCache.set(cacheKey, cached);
      let idx = 0;
      for (const item of span) {
        if (item.kind === 'word') {
          decodedByIndex.set(item.tok.wordIndex, cached[idx++]);
        }
      }
      return;
    }

    const spanResults = this._decodeSentenceSpan(
      span,
      pins,
      accentStyle,
      telexForce,
      decodedByIndex
    );

    this.sentenceCache.set(cacheKey, spanResults);
    if (this.sentenceCache.size > this.maxSentenceCacheSize) {
      const oldest = this.sentenceCache.keys().next().value;
      this.sentenceCache.delete(oldest);
    }
  }

  /**
   * Decode a sentence span using O(N) linked-list Viterbi + bounded ±12 Pass 2 refinement.
   */
  _decodeSentenceSpan(span, pins, accentStyle, telexForce, decodedByIndex) {
    const itemsMeta = span.map((item) => {
      if (item.kind === 'comma') {
        return {
          kind: 'comma',
          cands: [{ form: '<,>', prior: 0 }],
        };
      }

      const wt = item.tok;
      const pinValue = pins[wt.wordIndex];
      const ascii = stripAccents(wt.raw).toLowerCase();

      if (pinValue) {
        const lowerPin = pinValue.toLocaleLowerCase('vi-VN');
        const extra = this.lm.getCandidates(stripAccents(lowerPin).toLowerCase()).slice(0, 6);
        return {
          kind: 'word',
          wt,
          ascii,
          known: true,
          pinned: true,
          telexForced: false,
          cands: [{ form: lowerPin, prior: 0, exactPin: pinValue }],
          altCands: extra,
        };
      }

      // Check Telex forcing before N-gram lookup
      if (telexForce) {
        const telexHit = parseTelexWord(wt.raw, { accentStyle, lm: this.lm });
        if (telexHit) {
          const telexLower = telexHit.word.toLocaleLowerCase('vi-VN');
          const altCands = this.lm.getCandidates(telexHit.asciiBase).slice(0, 6);
          return {
            kind: 'word',
            wt,
            ascii: telexHit.asciiBase,
            known: true,
            pinned: false,
            telexForced: true,
            forcedWord: telexHit.word,
            cands: [{ form: telexLower, prior: 0, exactPin: telexHit.word }],
            altCands: [...altCands, { form: wt.raw, prior: -16.0, isFallback: true }],
          };
        }
      }

      const inDict = this.lm.asciiToCandidates.has(ascii);
      const validVn = isValidVietnameseAscii(ascii);

      if (!inDict) {
        return {
          kind: 'word',
          wt,
          ascii,
          known: false,
          pinned: false,
          telexForced: false,
          cands: [{ form: ascii, prior: 0, passthrough: true }],
        };
      }

      const base = this.lm.getCandidates(ascii).slice(0, this.maxCandidatesPerWord);
      const cands = validVn ? base : [...base, { form: ascii, prior: -2.0, isFallback: true }];
      return { kind: 'word', wt, ascii, known: true, pinned: false, telexForced: false, cands };
    });

    // Pass 1: O(N) linked-list Viterbi beam search
    let beam = [{ score: 0, prev2: '<s>', prev1: '<s>', word: '<s>', parent: null }];
    const hasUserDict = this.userDict.unigramBoosts.size > 0 || this.userDict.bigramBoosts.size > 0;
    const seenSuffix = new Set();

    for (let i = 0; i < itemsMeta.length; i++) {
      const meta = itemsMeta[i];
      const nextBeam = [];

      for (const state of beam) {
        const w0 = state.prev2;
        const w1 = state.prev1;

        for (const cand of meta.cands) {
          const w = cand.form;
          let stepScore;

          if (meta.kind === 'comma') {
            stepScore = this.lm.scoreTransition(w0, w1, '<,>');
          } else if (!meta.known) {
            stepScore = -6.0;
          } else {
            stepScore = this.lm.scoreTransition(w0, w1, w);
            if (hasUserDict) {
              stepScore += this.userDict.getUnigramBoost(w);
              if (w1 !== '<s>' && w1 !== '<,>') {
                stepScore += this.userDict.getBigramBoost(w1, w);
              }
            }
          }

          nextBeam.push({
            score: state.score + stepScore,
            prev2: w1,
            prev1: w,
            word: w,
            parent: state,
          });
        }
      }

      nextBeam.sort((a, b) => b.score - a.score);
      const kept = [];
      seenSuffix.clear();
      for (const item of nextBeam) {
        const suffix = `${item.prev2}\t${item.prev1}`;
        if (seenSuffix.has(suffix)) continue;
        seenSuffix.add(suffix);
        kept.push(item);
        if (kept.length >= this.beamWidth) break;
      }
      beam = kept;
    }

    for (const state of beam) {
      state.score += this.lm.scoreTransition(state.prev2, state.prev1, '</s>');
    }
    beam.sort((a, b) => b.score - a.score);

    // Reconstruct sequence in O(N) via backpointers
    const seq = new Array(itemsMeta.length);
    let node = beam[0];
    for (let i = itemsMeta.length - 1; i >= 0; i--) {
      seq[i] = node ? node.word : itemsMeta[i].cands[0].form;
      node = node ? node.parent : null;
    }

    // Pass 2: Bidirectional coordinate refinement with bounded ±12 co-occurrence window
    const scoreWordLocal = (idx, candForm, includeCooccurrence = true) => {
      const wM2 = idx >= 2 ? seq[idx - 2] : '<s>';
      const wM1 = idx >= 1 ? seq[idx - 1] : '<s>';
      const wP1 = idx + 1 < seq.length ? seq[idx + 1] : '</s>';
      const wP2 = idx + 2 < seq.length ? seq[idx + 2] : idx + 1 < seq.length ? '</s>' : null;

      let total = this.lm.scoreTransition(wM2, wM1, candForm);
      total += this.lm.scoreTransition(wM1, candForm, wP1);
      if (wP2 !== null) {
        total += this.lm.scoreTransition(candForm, wP1, wP2);
      }

      total += this.userDict.getUnigramBoost(candForm);
      if (wM1 !== '<s>' && wM1 !== '<,>') {
        total += this.userDict.getBigramBoost(wM1, candForm);
      }
      if (wP1 !== '</s>' && wP1 !== '<,>') {
        total += this.userDict.getBigramBoost(candForm, wP1);
      }

      if (includeCooccurrence && !FUNCTION_WORDS.has(candForm)) {
        const startJ = Math.max(0, idx - COOCCURRENCE_RADIUS);
        const endJ = Math.min(seq.length - 1, idx + COOCCURRENCE_RADIUS);
        for (let j = startJ; j <= endJ; j++) {
          if (Math.abs(j - idx) <= 2) continue;
          const other = seq[j];
          if (other === '<,>' || FUNCTION_WORDS.has(other)) continue;
          total += this.lm.getCooccurrenceScore(candForm, other);
        }
      }
      return total;
    };

    for (let pass = 0; pass < 2; pass++) {
      const forward = pass % 2 === 0;
      for (
        let i = forward ? 0 : itemsMeta.length - 1;
        forward ? i < itemsMeta.length : i >= 0;
        forward ? i++ : i--
      ) {
        const meta = itemsMeta[i];
        if (
          meta.kind !== 'word' ||
          !meta.known ||
          meta.pinned ||
          meta.telexForced ||
          meta.cands.length <= 1
        ) {
          continue;
        }
        let bestForm = seq[i];
        let bestScore = scoreWordLocal(i, bestForm, true);

        for (const cand of meta.cands) {
          if (cand.form === bestForm) continue;
          const s = scoreWordLocal(i, cand.form, true);
          if (s > bestScore + 1e-6) {
            bestScore = s;
            bestForm = cand.form;
          }
        }
        seq[i] = bestForm;
      }
    }

    const spanResults = [];
    const useCooccInCands = itemsMeta.length <= 24;

    for (let i = 0; i < itemsMeta.length; i++) {
      const meta = itemsMeta[i];
      if (meta.kind !== 'word') continue;
      const wt = meta.wt;

      const candPool = meta.altCands ? [...meta.cands, ...meta.altCands] : meta.cands;
      const rankedCands = candPool
        .map((c, idx) => {
          if (c.exactPin) {
            return {
              form: applyAccentStyle(c.exactPin, accentStyle),
              score: 0,
              _forcedOrder: idx === 0 ? 1 : 0,
            };
          }
          const s = meta.known ? scoreWordLocal(i, c.form, useCooccInCands) : 0;
          const formatted = c.isFallback && c.form === wt.raw
            ? wt.raw
            : applyAccentStyle(
                meta.known ? applyCasePattern(c.form, wt.raw) : wt.raw,
                accentStyle
              );
          return {
            form: formatted,
            score: Number(s.toFixed(2)),
            _forcedOrder: 0,
          };
        })
        .sort((a, b) => b._forcedOrder - a._forcedOrder || b.score - a.score);

      const uniqueCands = [];
      const seen = new Set();
      for (const rc of rankedCands) {
        if (!seen.has(rc.form)) {
          seen.add(rc.form);
          uniqueCands.push({ form: rc.form, score: rc.score });
        }
      }

      const chosenLower = meta.pinned
        ? pins[wt.wordIndex]
        : meta.telexForced
          ? meta.forcedWord
          : seq[i];

      const info = {
        chosenLower,
        known: meta.known,
        pinned: meta.pinned,
        telexForced: meta.telexForced,
        raw: wt.raw,
        ascii: meta.ascii,
        candidates: uniqueCands.slice(0, 7),
      };

      decodedByIndex.set(wt.wordIndex, info);
      spanResults.push(info);
    }

    return spanResults;
  }
}
