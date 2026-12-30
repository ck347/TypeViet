import {
  applyAccentStyle,
  applyCasePattern,
  applyToneToVowel,
  isValidVietnameseAscii,
} from './phonology.js';

const TONE_KEYS = new Map([
  ['s', 1],
  ['f', 2],
  ['r', 3],
  ['x', 4],
  ['j', 5],
  ['z', 0],
]);

// Common English words that could otherwise match Telex tone/double-vowel patterns
const COMMON_ENGLISH_WORDS = new Set([
  'is', 'as', 'us', 'or', 'for', 'nor', 'per', 'her', 'our', 'your', 'four', 'hour',
  'tour', 'sour', 'pour', 'car', 'bar', 'star', 'far', 'war', 'jar', 'tar', 'air',
  'fair', 'pair', 'hair', 'chair', 'care', 'share', 'rare', 'dare', 'bare', 'more',
  'core', 'store', 'score', 'bore', 'sore', 'pure', 'sure', 'cure', 'fire', 'hire',
  'wire', 'tire', 'beer', 'deer', 'peer', 'clear', 'near', 'dear', 'fear', 'gear',
  'hear', 'tear', 'wear', 'year', 'bear', 'see', 'tree', 'free', 'bee', 'fee', 'tee',
  'has', 'was', 'his', 'this', 'yes', 'gas', 'bus', 'plus', 'thus', 'box', 'fox',
  'tax', 'max', 'mix', 'fix', 'six', 'wax', 'lux', 'root', 'boot', 'foot', 'food',
  'good', 'book', 'look', 'took', 'cool', 'pool', 'tool', 'room', 'soon', 'moon',
  'loop', 'zoom', 'boom', 'noon', 'door', 'poor', 'floor', 'user', 'super', 'paper',
  'water', 'letter', 'better', 'never', 'ever', 'over', 'under', 'after', 'enter',
  'center', 'filter', 'router', 'server', 'layer', 'player', 'order', 'border',
  'telex', 'error', 'minor', 'major', 'prior', 'color', 'motor', 'factor', 'vector',
  'actor', 'sector', 'sensor', 'cursor', 'editor', 'author', 'status', 'focus',
  'how', 'now', 'low', 'row', 'cow', 'bow', 'wow', 'tow', 'sow', 'vow', 'mow',
  'down', 'town', 'brown', 'power', 'tower', 'follow', 'yellow', 'allow', 'shadow',
  'window', 'arrow', 'narrow', 'borrow', 'sorrow', 'tomorrow', 'show', 'know',
  'raw', 'law', 'saw', 'paw', 'jaw', 'draw', 'claw', 'straw',
  'test', 'best', 'rest', 'west', 'nest', 'fest', 'pest', 'fast', 'last', 'past',
  'vast', 'cast', 'list', 'mist', 'cost', 'host', 'lost', 'most', 'post', 'just',
  'must', 'rust', 'dust', 'trust', 'guest', 'chest', 'press', 'stress', 'less',
  'mess', 'dress', 'class', 'pass', 'glass', 'grass', 'mass', 'bias', 'alias',
]);

const ONSET_RE = /^(dd|ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnprstvx])(.*)$/i;

/**
 * Place tone mark onto the normalized (modifier-applied, un-toned) Vietnamese vowel cluster.
 */
function placeToneOnSyllable(onset, vowels, coda, tone, accentStyle) {
  if (tone === 0 || vowels.length === 0) {
    return onset + vowels + coda;
  }

  const vChars = [...vowels];
  let toneIdx = 0;

  if (vChars.length === 1) {
    toneIdx = 0;
  } else if (vChars.length === 2) {
    // Check if either vowel already carries a circumflex/horn/breve (â, ê, ô, ă, ơ, ư)
    const modifiedIdx = vChars.findIndex((c) => 'ăâêôơư'.includes(c));
    if (modifiedIdx !== -1) {
      // Special case: ươ -> tone goes on ơ (index 1)
      if (vChars[0] === 'ư' && vChars[1] === 'ơ') {
        toneIdx = 1;
      } else {
        toneIdx = modifiedIdx;
      }
    } else if (coda.length > 0) {
      // Closed syllable: tone goes on the second vowel (e.g. toán, tiền, cuộc)
      toneIdx = 1;
    } else {
      // Open 2-vowel syllable
      const pair = vChars.join('');
      if (pair === 'oa' || pair === 'oe' || pair === 'uy') {
        toneIdx = accentStyle === 'traditional' ? 0 : 1;
      } else {
        // e.g. ai, ao, au, ay, eo, eu, ia, iu, oi, ua, ui, uy... -> first vowel
        toneIdx = 0;
      }
    }
  } else {
    // 3-vowel syllable (oai, uay, uôi, ươi, iêu, yêu, uyê...): middle vowel
    toneIdx = 1;
  }

  vChars[toneIdx] = applyToneToVowel(vChars[toneIdx], tone);
  const combined = onset + vChars.join('') + coda;
  return applyAccentStyle(combined, accentStyle);
}

/**
 * Attempt to parse a raw ASCII token as an intentional Vietnamese Telex word.
 * Returns `{ word, asciiBase }` if the token unambiguously represents a Telex-forced
 * Vietnamese syllable with at least one diacritic/đ, or `null` otherwise.
 *
 * @param {string} rawToken
 * @param {{ accentStyle?: 'modern' | 'traditional', lm?: import('./lm.js').LanguageModel }} [options]
 * @returns {{ word: string, asciiBase: string } | null}
 */
export function parseTelexWord(rawToken, options = {}) {
  if (!rawToken || rawToken.length < 2 || rawToken.length > 10) return null;
  if (!/^[A-Za-z]+$/.test(rawToken)) return null;

  const lower = rawToken.toLowerCase();
  if (COMMON_ENGLISH_WORDS.has(lower)) return null;

  // Quick pre-check: must contain at least one Telex modifier or post-initial tone key
  if (!/(?:dd|aa|ee|oo|aw|ow|uw|w|[aeiouy].*[sfrxjz])/i.test(lower)) {
    return null;
  }

  const accentStyle = options.accentStyle ?? 'modern';

  // 1. Extract onset (`dd` -> `đ`)
  let onset = '';
  let rest = lower;
  const onsetMatch = lower.match(ONSET_RE);
  if (onsetMatch) {
    onset = onsetMatch[1];
    rest = onsetMatch[2];
    // Handle `gi` + vowel vs `gi` as nucleus `i` (e.g., `gi` + `s` -> `gí`, `gi` + `a` + `s` -> `giá`)
    if (onset === 'gi' && (!rest || /^[sfrxjz]$/.test(rest))) {
      onset = 'g';
      rest = 'i' + rest;
    }
    if (onset === 'qu' && !rest) return null;
  }

  // Support trailing 'd' for 'đ' if onset was 'd' (e.g., `duocjd` -> `được`)
  let hasDd = false;
  if (onset === 'dd') {
    onset = 'đ';
    hasDd = true;
  } else if (onset === 'd' && rest.endsWith('d') && rest.length >= 2) {
    onset = 'đ';
    rest = rest.slice(0, -1);
    hasDd = true;
  }

  // 2. Scan post-onset characters: separate tone keys (last one wins) and apply vowel modifiers
  let tone = null;
  let body = '';
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (TONE_KEYS.has(ch) && body.length > 0) {
      // Allow 'r' only as tone key (Vietnamese has no 'r' coda!)
      tone = TONE_KEYS.get(ch);
    } else {
      body += ch;
    }
  }

  if (!body) return null;

  // Apply Telex vowel modifiers
  let transformed = body
    .replace(/uow/g, 'ươ')
    .replace(/aa/g, 'â')
    .replace(/aw/g, 'ă')
    .replace(/ee/g, 'ê')
    .replace(/oo/g, 'ô')
    .replace(/ow/g, 'ơ')
    .replace(/uw/g, 'ư');

  // Standalone 'w' right after onset or after vowel -> 'ư' (e.g. `tw` -> `tư`, `thw` -> `thư`, `uwi` -> `ưi`)
  if (transformed.includes('w')) {
    transformed = transformed.replace(/w/g, 'ư');
  }

  // Split transformed body into vowel nucleus + coda
  const bodyMatch = transformed.match(/^([aeiouyăâêôơư]{1,3})(ch|ng|nh|[cmnpt])?$/);
  if (!bodyMatch) return null;

  const vowels = bodyMatch[1];
  const coda = bodyMatch[2] ?? '';

  // Reject impossible raw ASCII shapes like `oo` without tone if `asciiBase` isn't valid VN
  const plainVowels = vowels
    .replace(/ă|â/g, 'a')
    .replace(/ê/g, 'e')
    .replace(/ô|ơ/g, 'o')
    .replace(/ư/g, 'u');
  const asciiBase = (hasDd ? 'd' : onset) + plainVowels + coda;

  if (!isValidVietnameseAscii(asciiBase)) return null;

  const finalTone = tone ?? 0;
  const accentedLower = placeToneOnSyllable(onset, vowels, coda, finalTone, accentStyle);

  // Must actually have changed from raw ASCII (at least one Vietnamese diacritic or đ)
  if (accentedLower === lower) return null;

  // Verify against LM vocabulary if provided (ensures random non-VN Telex combos don't force garbage)
  if (options.lm) {
    const plainBaseCheck = accentedLower.normalize('NFC');
    const modernVersion = applyAccentStyle(plainBaseCheck, 'modern').toLocaleLowerCase('vi-VN');
    if (!options.lm.unigramCounts.has(modernVersion) && !options.lm.unigramCounts.has(accentedLower)) {
      return null;
    }
  }

  return {
    word: applyCasePattern(accentedLower, rawToken),
    asciiBase,
  };
}
