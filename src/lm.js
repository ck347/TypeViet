import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYLLABLE_PRIORS, PHRASES } from './data/lexicon.js';
import { stripAccents } from './phonology.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_JSON_PATH = path.join(__dirname, 'data', 'ngram-model.json');

/**
 * Bounded LRU dictionary for session-level personalization (unigrams + bigrams).
 */
export class UserDictionary {
  /**
   * @param {number} maxEntries
   */
  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
    /** @type {Map<string, number>} */
    this.unigramBoosts = new Map();
    /** @type {Map<string, number>} */
    this.bigramBoosts = new Map();
    this.version = 0;
  }

  _bump(map, key, delta) {
    const prev = map.get(key) ?? 0;
    if (map.has(key)) map.delete(key);
    map.set(key, Math.min(prev + delta, 6.0));
    if (map.size > this.maxEntries) {
      const oldestKey = map.keys().next().value;
      map.delete(oldestKey);
    }
    this.version++;
  }

  learnSequence(accentedWords, strength = 0.6) {
    const clean = accentedWords
      .map((w) => w.trim().toLocaleLowerCase('vi-VN'))
      .filter(Boolean);

    for (let i = 0; i < clean.length; i++) {
      this._bump(this.unigramBoosts, clean[i], strength);
      if (i > 0) {
        this._bump(this.bigramBoosts, `${clean[i - 1]}\t${clean[i]}`, strength * 1.4);
      }
    }
  }

  learnOverride(prevWord, chosenWord) {
    const chosen = chosenWord.trim().toLocaleLowerCase('vi-VN');
    if (!chosen) return;
    this._bump(this.unigramBoosts, chosen, 1.8);
    if (prevWord) {
      const prev = prevWord.trim().toLocaleLowerCase('vi-VN');
      this._bump(this.bigramBoosts, `${prev}\t${chosen}`, 2.4);
    }
  }

  getUnigramBoost(wordLower) {
    return this.unigramBoosts.get(wordLower) ?? 0;
  }

  getBigramBoost(prevLower, currLower) {
    return this.bigramBoosts.get(`${prevLower}\t${currLower}`) ?? 0;
  }

  clear() {
    this.unigramBoosts.clear();
    this.bigramBoosts.clear();
    this.version++;
  }

  stats() {
    return {
      unigrams: this.unigramBoosts.size,
      bigrams: this.bigramBoosts.size,
    };
  }
}

/**
 * Statistical N-gram Language Model backed by trained Vietnamese Wikipedia + Viet74K corpus,
 * with Jelinek-Mercer interpolated smoothing + skip-1 bigram context.
 */
export class LanguageModel {
  constructor() {
    /** @type {Map<string, number>} */
    this.unigramCounts = new Map();
    /** @type {Map<string, number>} */
    this.unigramProbs = new Map();
    /** @type {Map<string, Map<string, number>>} */
    this.bigramTree = new Map();
    /** @type {Map<string, Map<string, Map<string, number>>>} */
    this.trigramTree = new Map();
    /** @type {Map<string, Map<string, number>>} */
    this.skipTree = new Map();
    /** @type {Map<string, Array<{ form: string, prior: number, count: number }>>} */
    this.asciiToCandidates = new Map();
    /** @type {Map<string, string[]>} */
    this.properPhrases = new Map();
    /** @type {Map<string, string>} */
    this.properWords = new Map();

    this.totalUnigramTokens = 0;
    this.vocabSize = 1;
    this.defaultUniProb = 1e-9;
    this.bigramSize = 0;
    this.trigramSize = 0;
    this.skipSize = 0;
    this.trainedMeta = null;

    this._load();
  }

  _setBigram(w1, w2, count) {
    let inner = this.bigramTree.get(w1);
    if (!inner) {
      inner = new Map();
      this.bigramTree.set(w1, inner);
    }
    if (!inner.has(w2)) this.bigramSize++;
    inner.set(w2, count);
  }

  _setTrigram(w0, w1, w2, count) {
    let m1 = this.trigramTree.get(w0);
    if (!m1) {
      m1 = new Map();
      this.trigramTree.set(w0, m1);
    }
    let m2 = m1.get(w1);
    if (!m2) {
      m2 = new Map();
      m1.set(w1, m2);
    }
    if (!m2.has(w2)) this.trigramSize++;
    m2.set(w2, count);
  }

  _setSkip(w0, w2, count) {
    let inner = this.skipTree.get(w0);
    if (!inner) {
      inner = new Map();
      this.skipTree.set(w0, inner);
    }
    if (!inner.has(w2)) this.skipSize++;
    inner.set(w2, count);
  }

  _load() {
    if (fs.existsSync(MODEL_JSON_PATH)) {
      this._loadTrainedModel(MODEL_JSON_PATH);
    } else {
      this._buildFallbackFromLexicon();
    }
    this._indexAsciiCandidates();
  }

  _loadTrainedModel(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    this.trainedMeta = data.meta ?? null;

    for (const [k, v] of Object.entries(data.unigrams ?? {})) {
      this.unigramCounts.set(k, v);
      this.totalUnigramTokens += v;
    }

    let startTotal = 0;
    let commaTotal = 0;
    let endTotal = 0;
    for (const [k, v] of Object.entries(data.bigrams ?? {})) {
      const tab = k.indexOf('\t');
      const w1 = k.slice(0, tab);
      const w2 = k.slice(tab + 1);
      this._setBigram(w1, w2, v);
      if (w1 === '<s>') startTotal += v;
      else if (w1 === '<,>') commaTotal += v;
      if (w2 === '</s>') endTotal += v;
    }
    this.unigramCounts.set('<s>', Math.max(startTotal, 1000));
    this.unigramCounts.set('<,>', Math.max(commaTotal, 1000));
    this.unigramCounts.set('</s>', Math.max(endTotal, 1000));

    for (const [k, v] of Object.entries(data.trigrams ?? {})) {
      const t1 = k.indexOf('\t');
      const t2 = k.indexOf('\t', t1 + 1);
      this._setTrigram(k.slice(0, t1), k.slice(t1 + 1, t2), k.slice(t2 + 1), v);
    }

    for (const [k, v] of Object.entries(data.skipBigrams ?? {})) {
      const tab = k.indexOf('\t');
      this._setSkip(k.slice(0, tab), k.slice(tab + 1), v);
    }

    for (const [k, v] of Object.entries(data.properPhrases ?? {})) {
      this.properPhrases.set(k, v);
    }
    for (const [k, v] of Object.entries(data.properWords ?? {})) {
      this.properWords.set(k, v);
    }

    this.vocabSize = Math.max(this.unigramCounts.size, 1);
  }

  _buildFallbackFromLexicon() {
    const bumpUni = (k, inc) => {
      this.unigramCounts.set(k, (this.unigramCounts.get(k) ?? 0) + inc);
    };

    for (const [form, weight] of SYLLABLE_PRIORS) {
      const lower = form.normalize('NFC').toLocaleLowerCase('vi-VN');
      bumpUni(lower, weight * 2);
      this.totalUnigramTokens += weight * 2;
    }

    for (const [phrase, weight] of PHRASES) {
      const wordsOriginal = phrase.normalize('NFC').trim().split(/\s+/);
      const wordsLower = wordsOriginal.map((w) => w.toLocaleLowerCase('vi-VN'));
      if (wordsOriginal.some((w) => w !== w.toLocaleLowerCase('vi-VN'))) {
        this.properPhrases.set(wordsLower.join(' '), wordsOriginal);
      }
      const padded = ['<s>', '<s>', ...wordsLower, '</s>'];
      for (let i = 2; i < padded.length; i++) {
        const w0 = padded[i - 2];
        const w1 = padded[i - 1];
        const w2 = padded[i];
        if (w2 !== '</s>') {
          bumpUni(w2, weight);
          this.totalUnigramTokens += weight;
        }
        const prevBi = this.bigramTree.get(w1)?.get(w2) ?? 0;
        this._setBigram(w1, w2, prevBi + weight * 2);
        const prevTri = this.trigramTree.get(w0)?.get(w1)?.get(w2) ?? 0;
        this._setTrigram(w0, w1, w2, prevTri + weight * 2);
      }
    }
    this.vocabSize = Math.max(this.unigramCounts.size, 1);
  }

  _indexAsciiCandidates() {
    const grouped = new Map();
    const denom = this.totalUnigramTokens + this.vocabSize * 0.5;
    this.defaultUniProb = 0.5 / denom;

    for (const [form, count] of this.unigramCounts.entries()) {
      this.unigramProbs.set(form, (count + 0.5) / denom);
      if (form === '<s>' || form === '</s>' || form === '<,>') continue;
      const prior = Math.log((count + 0.5) / denom);
      const ascii = stripAccents(form).toLowerCase();
      if (!ascii) continue;
      if (!grouped.has(ascii)) grouped.set(ascii, []);
      grouped.get(ascii).push({ form, prior, count });
    }

    for (const [ascii, list] of grouped.entries()) {
      list.sort((a, b) => b.count - a.count || a.form.localeCompare(b.form, 'vi'));
      this.asciiToCandidates.set(ascii, list);
    }
  }

  /**
   * Look up accented candidate forms for an ASCII token.
   * @param {string} asciiLower
   * @returns {Array<{ form: string, prior: number, count: number, isFallback?: boolean }>}
   */
  getCandidates(asciiLower) {
    const known = this.asciiToCandidates.get(asciiLower);
    if (!known || known.length === 0) {
      return [{ form: asciiLower, prior: -16.0, count: 0, isFallback: true }];
    }
    const hasPlain = known.some((c) => c.form === asciiLower);
    if (hasPlain) return known;
    return [...known, { form: asciiLower, prior: -15.5, count: 0, isFallback: true }];
  }

  /**
   * Zero-allocation smoothed log-probability P(w2 | w0, w1) via nested Map trees.
   * @param {string} w0
   * @param {string} w1
   * @param {string} w2
   * @returns {number}
   */
  scoreTransition(w0, w1, w2) {
    const pUni = this.unigramProbs.get(w2) ?? this.defaultUniProb;

    const biInner = this.bigramTree.get(w1);
    const cBi = biInner ? (biInner.get(w2) ?? 0) : 0;
    let pBi = 0;
    if (cBi > 0) {
      const c1 = this.unigramCounts.get(w1) ?? 0;
      if (c1 > 0) pBi = cBi / (c1 + 6);
    }

    let pTri = 0;
    const t0 = this.trigramTree.get(w0);
    if (t0) {
      const t1 = t0.get(w1);
      if (t1) {
        const cTri = t1.get(w2) ?? 0;
        if (cTri > 0) {
          const c01 =
            w0 === '<s>' && w1 === '<s>'
              ? this.unigramCounts.get('<s>') ?? 1000
              : this.bigramTree.get(w0)?.get(w1) ?? 0;
          if (c01 > 0) pTri = cTri / (c01 + 4);
        }
      }
    }

    const biWeight = w2 === '</s>' ? 0.08 : 0.28;
    const pInterp = 0.62 * pTri + biWeight * pBi + 0.08 * pUni;
    let score = Math.log(pInterp > 1e-12 ? pInterp : 1e-12);

    if (w0 && w0 !== '<s>' && w2 !== '</s>' && w2 !== '<,>') {
      const cSkip = this.skipTree.get(w0)?.get(w2) ?? 0;
      if (cSkip > 0) {
        const logVal = Math.log1p(cSkip);
        score += 0.22 * (logVal < 5.0 ? logVal : 5.0);
      }
    }

    return score;
  }

  /**
   * Zero-allocation pairwise co-occurrence affinity between two content words.
   * @param {string} a
   * @param {string} b
   * @returns {number}
   */
  getCooccurrenceScore(a, b) {
    const c1 = this.skipTree.get(a)?.get(b) ?? 0;
    const c2 = this.skipTree.get(b)?.get(a) ?? 0;
    const b1 = this.bigramTree.get(a)?.get(b) ?? 0;
    const b2 = this.bigramTree.get(b)?.get(a) ?? 0;
    const total = c1 + c2 + b1 + b2;
    if (total <= 0) return 0;
    const logVal = Math.log1p(total);
    return 0.12 * (logVal < 4.0 ? logVal : 4.0);
  }

  stats() {
    return {
      asciiKeys: this.asciiToCandidates.size,
      syllableForms: this.unigramCounts.size,
      bigrams: this.bigramSize,
      trigrams: this.trigramSize,
      skipBigrams: this.skipSize,
      corpusTokens: this.trainedMeta?.wikiTokens ?? 0,
      corpusSentences: this.trainedMeta?.wikiSentences ?? 0,
    };
  }
}
