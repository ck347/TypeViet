/**
 * Stream-train a statistical Vietnamese N-gram language model (1-gram, 2-gram, 3-gram, skip-1 bigram)
 * across Vietnamese Wikipedia and news corpora + Viet74K + conversational priors.
 *
 * Outputs a pruned, compact JSON model to `src/data/ngram-model.json`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidVietnameseAscii, stripAccents } from '../src/phonology.js';
import { PHRASES, SYLLABLE_PRIORS } from '../src/data/lexicon.js';
import { listNewsCorpusFiles } from './news-corpus.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CORPUS_DIR = path.join(ROOT, 'data', 'corpus');
const OUT_PATH = path.join(ROOT, 'src', 'data', 'ngram-model.json');

const HAS_DIACRITIC_RE = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;
const PURE_WORD_RE = /^[A-Za-zÀ-ỹ]+$/u;

function isVietnameseWord(word) {
  if (!PURE_WORD_RE.test(word)) return false;
  const ascii = stripAccents(word).toLowerCase();
  return isValidVietnameseAscii(ascii);
}

function addCount(map, key, inc = 1) {
  map.set(key, (map.get(key) ?? 0) + inc);
}

function pruneMapBelow(map, minCount) {
  for (const [k, v] of map.entries()) {
    if (v < minCount) map.delete(k);
  }
}

async function readIfExists(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return '';
  }
}

async function main() {
  const t0 = performance.now();

  const unigrams = new Map();
  const bigrams = new Map();
  const trigrams = new Map();
  const skipBigrams = new Map();
  const protectedNgrams = new Set(); // Curated / Viet74K N-grams kept regardless of wiki threshold

  const midCaseCounts = new Map();
  const properPhraseMap = new Map();

  let wikiSentences = 0;
  let wikiTokens = 0;
  let newsSentences = 0;
  let newsTokens = 0;

  function ingestProse(text, source = 'wiki') {
    // Strip MediaWiki section headers like "== Xem thêm =="
    const cleaned = text.replace(/^=+.*=+$/gm, '');
    const rawSentences = cleaned.split(/[.!?\n;:()[\]"""'«»—–/\\]+/u);

    for (const rawSent of rawSentences) {
      const trimmed = rawSent.trim();
      if (!trimmed) continue;

      const rawTokens = trimmed
        .replace(/,/g, ' <,> ')
        .split(/\s+/)
        .filter(Boolean);

      if (rawTokens.length < 2) continue;

      const sentTokens = ['<s>', '<s>'];
      let validVnCount = 0;
      let totalWordCount = 0;

      for (let idx = 0; idx < rawTokens.length; idx++) {
        const tok = rawTokens[idx].normalize('NFC');
        if (tok === '<,>') {
          sentTokens.push('<,>');
          continue;
        }
        totalWordCount++;
        if (!isVietnameseWord(tok)) {
          sentTokens.push('<unk>');
          continue;
        }

        const lower = tok.toLocaleLowerCase('vi-VN');
        if (HAS_DIACRITIC_RE.test(tok) || lower.length <= 4) {
          validVnCount++;
        }

        if (idx > 0 && tok.length > 1) {
          const isTitle =
            tok[0] === tok[0].toLocaleUpperCase('vi-VN') &&
            tok[0] !== tok[0].toLocaleLowerCase('vi-VN') &&
            tok.slice(1) === tok.slice(1).toLocaleLowerCase('vi-VN');
          if (isTitle) {
            const stat = midCaseCounts.get(lower) ?? { upper: 0, lower: 0 };
            stat.upper++;
            midCaseCounts.set(lower, stat);
          } else if (tok === lower) {
            const stat = midCaseCounts.get(lower) ?? { upper: 0, lower: 0 };
            stat.lower++;
            midCaseCounts.set(lower, stat);
          }
        }

        sentTokens.push(lower);
      }

      if (totalWordCount === 0 || validVnCount / totalWordCount < 0.5) continue;

      sentTokens.push('</s>');
      if (source === 'news') {
        newsSentences++;
      } else {
        wikiSentences++;
      }

      for (let i = 2; i < sentTokens.length; i++) {
        const w0 = sentTokens[i - 2];
        const w1 = sentTokens[i - 1];
        const w2 = sentTokens[i];

        if (w2 === '<unk>') continue;
        if (w2 !== '</s>' && w2 !== '<,>') {
          addCount(unigrams, w2, 1);
          if (source === 'news') {
            newsTokens++;
          } else {
            wikiTokens++;
          }
        }

        if (w1 !== '<unk>') {
          addCount(bigrams, `${w1}\t${w2}`, 1);
        }
        if (w0 !== '<unk>' && w1 !== '<unk>') {
          addCount(trigrams, `${w0}\t${w1}\t${w2}`, 1);
        }
        if (
          w0 !== '<unk>' &&
          w0 !== '<s>' &&
          w2 !== '</s>' &&
          w2 !== '<,>' &&
          w1 !== '<,>'
        ) {
          addCount(skipBigrams, `${w0}\t${w2}`, 1);
        }
      }
    }
  }

  // 1. Stream Wikipedia files
  const mainWiki = await readIfExists(path.join(CORPUS_DIR, 'viwiki.txt'));
  if (mainWiki) ingestProse(mainWiki);

  const repoDir = path.join(CORPUS_DIR, 'viwiki_repo', 'viwiki');
  let wikiFilesRead = 0;
  try {
    const entries = await fs.readdir(repoDir, { withFileTypes: true });
    const txtEntries = entries.filter((e) => e.isFile() && e.name.endsWith('.txt'));
    console.log(`Streaming ${txtEntries.length} Wikipedia files...`);

    for (const ent of txtEntries) {
      const content = await fs.readFile(path.join(repoDir, ent.name), 'utf8');
      ingestProse(content);
      wikiFilesRead++;

      // Periodically prune singletons so Maps stay well under V8 Map limits and low RAM
      if (wikiFilesRead % 600 === 0) {
        if (trigrams.size > 1_500_000) pruneMapBelow(trigrams, 2);
        if (skipBigrams.size > 1_200_000) pruneMapBelow(skipBigrams, 2);
        if (bigrams.size > 1_200_000) pruneMapBelow(bigrams, 2);
        process.stdout.write(
          `\r  processed ${wikiFilesRead}/${txtEntries.length} files (${wikiTokens.toLocaleString()} tokens)...`
        );
      }
    }
    console.log('');
  } catch {
    const extraWiki = await readIfExists(path.join(CORPUS_DIR, 'viwiki_extra.txt'));
    if (extraWiki) ingestProse(extraWiki);
  }

  console.log(
    `Wikipedia ingested: ${wikiSentences.toLocaleString()} sentences, ${wikiTokens.toLocaleString()} tokens`
  );

  const newsFiles = await listNewsCorpusFiles(CORPUS_DIR);
  for (const newsFile of newsFiles) {
    const content = await fs.readFile(newsFile, 'utf8');
    ingestProse(content, 'news');
  }
  console.log(
    `News ingested: ${newsSentences.toLocaleString()} sentences, ${newsTokens.toLocaleString()} tokens from ${newsFiles.length} dump(s)`
  );

  // Prune corpus noise and apply Zipfian power-law compression (c^0.78)
  // so formal prose doesn't overwhelm everyday conversational words
  pruneMapBelow(unigrams, 3);
  pruneMapBelow(bigrams, 2);
  pruneMapBelow(trigrams, 2);
  pruneMapBelow(skipBigrams, 3);

  for (const map of [unigrams, bigrams, trigrams, skipBigrams]) {
    for (const [k, v] of map.entries()) {
      map.set(k, Math.max(1, Math.round(Math.pow(v, 0.78))));
    }
  }

  // 2. Ingest Viet74K wordlist (broad syllable & compound coverage)
  const viet74kText = await readIfExists(path.join(CORPUS_DIR, 'viet74k.txt'));
  let dictEntries = 0;
  if (viet74kText) {
    for (const line of viet74kText.split(/\r?\n/)) {
      const entry = line.normalize('NFC').trim();
      if (!entry) continue;
      const parts = entry.split(/\s+/);
      if (parts.length > 5) continue;
      if (!parts.every((p) => isVietnameseWord(p))) continue;

      dictEntries++;
      const lowers = parts.map((p) => p.toLocaleLowerCase('vi-VN'));

      const hasUpper = parts.some((p) => p !== p.toLocaleLowerCase('vi-VN'));
      if (hasUpper && parts.length >= 2) {
        // Only treat Viet74K capitalized entries as proper phrases if they aren't common lowercase bigrams
        const firstBi = `${lowers[0]}\t${lowers[1]}`;
        const wikiBiCount = bigrams.get(firstBi) ?? 0;
        const looksProperInWiki = lowers.every((lw) => {
          const stat = midCaseCounts.get(lw);
          if (!stat) return false;
          const tot = stat.upper + stat.lower;
          return tot >= 10 && stat.upper / tot >= 0.55;
        });
        if (looksProperInWiki || wikiBiCount < 15) {
          properPhraseMap.set(lowers.join(' '), parts);
        }
      }

      for (let i = 0; i < lowers.length; i++) {
        addCount(unigrams, lowers[i], 15);
        if (i >= 1) {
          const biKey = `${lowers[i - 1]}\t${lowers[i]}`;
          addCount(bigrams, biKey, 20);
          protectedNgrams.add(biKey);
        }
        if (i >= 2) {
          const triKey = `${lowers[i - 2]}\t${lowers[i - 1]}\t${lowers[i]}`;
          addCount(trigrams, triKey, 25);
          protectedNgrams.add(triKey);
        }
      }
    }
  }
  console.log(`Viet74K ingested: ${dictEntries.toLocaleString()} valid entries`);

  // 3. Blend curated conversational priors & phrases
  for (const [form, weight] of SYLLABLE_PRIORS) {
    const lower = form.normalize('NFC').toLocaleLowerCase('vi-VN');
    if (!isVietnameseWord(lower)) continue;
    addCount(unigrams, lower, Math.round(weight * 2));
  }

  for (const [phrase, weight] of PHRASES) {
    const wordsOriginal = phrase.normalize('NFC').trim().split(/\s+/);
    const wordsLower = wordsOriginal.map((w) => w.toLocaleLowerCase('vi-VN'));
    if (wordsOriginal.some((w) => w !== w.toLocaleLowerCase('vi-VN'))) {
      properPhraseMap.set(wordsLower.join(' '), wordsOriginal);
    }

    const boost = Math.round(weight * 1.5);
    const padded = ['<s>', '<s>', ...wordsLower, '</s>'];
    for (let i = 2; i < padded.length; i++) {
      const w0 = padded[i - 2];
      const w1 = padded[i - 1];
      const w2 = padded[i];
      if (w2 !== '</s>') addCount(unigrams, w2, Math.round(boost * 0.5));
      const biKey = `${w1}\t${w2}`;
      addCount(bigrams, biKey, boost);
      protectedNgrams.add(biKey);

      const triKey = `${w0}\t${w1}\t${w2}`;
      addCount(trigrams, triKey, boost);
      protectedNgrams.add(triKey);

      if (w0 !== '<s>' && w2 !== '</s>') {
        const skKey = `${w0}\t${w2}`;
        addCount(skipBigrams, skKey, Math.round(boost * 0.4));
        protectedNgrams.add(skKey);
      }
    }
  }

  // Keep top N-grams bounded so JSON loads in < 150ms
  function toTopObject(map, maxEntries) {
    if (map.size <= maxEntries) {
      return Object.fromEntries(map.entries());
    }
    const entries = [...map.entries()].sort((a, b) => {
      const aProt = protectedNgrams.has(a[0]) ? 1 : 0;
      const bProt = protectedNgrams.has(b[0]) ? 1 : 0;
      if (aProt !== bProt) return bProt - aProt;
      return b[1] - a[1];
    });
    return Object.fromEntries(entries.slice(0, maxEntries));
  }

  const prunedUnigrams = toTopObject(unigrams, 25_000);
  const prunedBigrams = toTopObject(bigrams, 500_000);
  const prunedTrigrams = Object.fromEntries(trigrams.entries());
  const prunedSkipBigrams = Object.fromEntries(skipBigrams.entries());

  let totalUnigramTokens = 0;
  for (const c of Object.values(prunedUnigrams)) {
    totalUnigramTokens += c;
  }

  // Automatic single-word proper noun detection (strict threshold)
  const properWords = {};
  for (const [lower, stat] of midCaseCounts.entries()) {
    const total = stat.upper + stat.lower;
    if (total >= 40 && stat.upper / total >= 0.9) {
      properWords[lower] = lower[0].toLocaleUpperCase('vi-VN') + lower.slice(1);
    }
  }

  const properPhrases = Object.fromEntries(properPhraseMap.entries());

  const modelData = {
    meta: {
      trainedAt: new Date().toISOString(),
      wikiSentences,
      wikiTokens,
      newsSentences,
      newsTokens,
      dictEntries,
      totalUnigramTokens,
      counts: {
        unigrams: Object.keys(prunedUnigrams).length,
        bigrams: Object.keys(prunedBigrams).length,
        trigrams: Object.keys(prunedTrigrams).length,
        skipBigrams: Object.keys(prunedSkipBigrams).length,
        properPhrases: Object.keys(properPhrases).length,
      },
    },
    unigrams: prunedUnigrams,
    bigrams: prunedBigrams,
    trigrams: prunedTrigrams,
    skipBigrams: prunedSkipBigrams,
    properPhrases,
    properWords,
  };

  const json = JSON.stringify(modelData);
  await fs.writeFile(OUT_PATH, json, 'utf8');
  const sizeMb = (Buffer.byteLength(json) / (1024 * 1024)).toFixed(2);
  console.log(
    `Saved trained N-gram model (${sizeMb} MB) in ${((performance.now() - t0) / 1000).toFixed(2)}s`
  );
  console.log('Model counts:', modelData.meta.counts);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
