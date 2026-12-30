/**
 * Vietnamese phonology, accent stripping, case restoration, accent placement styles,
 * and syllable phonotactics.
 */

const ACCENT_MAP = new Map([
  // a
  ['à', 'a'], ['á', 'a'], ['ả', 'a'], ['ã', 'a'], ['ạ', 'a'],
  ['ă', 'a'], ['ằ', 'a'], ['ắ', 'a'], ['ẳ', 'a'], ['ẵ', 'a'], ['ặ', 'a'],
  ['â', 'a'], ['ầ', 'a'], ['ấ', 'a'], ['ẩ', 'a'], ['ẫ', 'a'], ['ậ', 'a'],
  // e
  ['è', 'e'], ['é', 'e'], ['ẻ', 'e'], ['ẽ', 'e'], ['ẹ', 'e'],
  ['ê', 'e'], ['ề', 'e'], ['ế', 'e'], ['ể', 'e'], ['ễ', 'e'], ['ệ', 'e'],
  // i
  ['ì', 'i'], ['í', 'i'], ['ỉ', 'i'], ['ĩ', 'i'], ['ị', 'i'],
  // o
  ['ò', 'o'], ['ó', 'o'], ['ỏ', 'o'], ['õ', 'o'], ['ọ', 'o'],
  ['ô', 'o'], ['ồ', 'o'], ['ố', 'o'], ['ổ', 'o'], ['ỗ', 'o'], ['ộ', 'o'],
  ['ơ', 'o'], ['ờ', 'o'], ['ớ', 'o'], ['ở', 'o'], ['ỡ', 'o'], ['ợ', 'o'],
  // u
  ['ù', 'u'], ['ú', 'u'], ['ủ', 'u'], ['ũ', 'u'], ['ụ', 'u'],
  ['ư', 'u'], ['ừ', 'u'], ['ứ', 'u'], ['ử', 'u'], ['ữ', 'u'], ['ự', 'u'],
  // y
  ['ỳ', 'y'], ['ý', 'y'], ['ỷ', 'y'], ['ỹ', 'y'], ['ỵ', 'y'],
  // d
  ['đ', 'd'],
]);

/**
 * Strip all Vietnamese diacritics and đ/Đ to plain ASCII.
 * @param {string} input
 * @returns {string}
 */
export function stripAccents(input) {
  const nfc = input.normalize('NFC');
  let out = '';
  for (const ch of nfc) {
    const lower = ch.toLowerCase();
    const mapped = ACCENT_MAP.get(lower);
    if (mapped) {
      out += ch === lower ? mapped : mapped.toUpperCase();
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Apply the capitalization pattern of `rawToken` onto `accentedLower`.
 * Handles TitleCase, ALLCAPS, lowercase, and per-character fallback.
 * @param {string} accentedLower
 * @param {string} rawToken
 * @returns {string}
 */
export function applyCasePattern(accentedLower, rawToken) {
  if (!rawToken || !accentedLower) return accentedLower;

  if (rawToken === rawToken.toLowerCase()) {
    return accentedLower.toLowerCase();
  }
  if (rawToken === rawToken.toUpperCase() && /[A-ZÀ-Ỹ]/u.test(rawToken)) {
    return accentedLower.toLocaleUpperCase('vi-VN');
  }

  const rawChars = [...rawToken];
  const accChars = [...accentedLower.toLowerCase()];

  const isTitle =
    rawChars[0] === rawChars[0].toUpperCase() &&
    rawChars.slice(1).every((c) => c === c.toLowerCase());

  if (isTitle) {
    return accChars[0].toLocaleUpperCase('vi-VN') + accChars.slice(1).join('');
  }

  if (rawChars.length === accChars.length) {
    return accChars
      .map((ch, idx) =>
        rawChars[idx] === rawChars[idx].toUpperCase() &&
        rawChars[idx] !== rawChars[idx].toLowerCase()
          ? ch.toLocaleUpperCase('vi-VN')
          : ch
      )
      .join('');
  }

  return accentedLower;
}

// Tone extraction / application tables for base vowels (modern vs traditional oa/oe/uy)
const VOWEL_TONES = {
  a: ['a', 'á', 'à', 'ả', 'ã', 'ạ'],
  ă: ['ă', 'ắ', 'ằ', 'ẳ', 'ẵ', 'ặ'],
  â: ['â', 'ấ', 'ầ', 'ẩ', 'ẫ', 'ậ'],
  e: ['e', 'é', 'è', 'ẻ', 'ẽ', 'ẹ'],
  ê: ['ê', 'ế', 'ề', 'ể', 'ễ', 'ệ'],
  i: ['i', 'í', 'ì', 'ỉ', 'ĩ', 'ị'],
  o: ['o', 'ó', 'ò', 'ỏ', 'õ', 'ọ'],
  ô: ['ô', 'ố', 'ồ', 'ổ', 'ỗ', 'ộ'],
  ơ: ['ơ', 'ớ', 'ờ', 'ở', 'ỡ', 'ợ'],
  u: ['u', 'ú', 'ù', 'ủ', 'ũ', 'ụ'],
  ư: ['ư', 'ứ', 'ừ', 'ử', 'ữ', 'ự'],
  y: ['y', 'ý', 'ỳ', 'ỷ', 'ỹ', 'ỵ'],
};

const CHAR_TO_BASE_TONE = new Map();
for (const [base, forms] of Object.entries(VOWEL_TONES)) {
  forms.forEach((ch, toneIdx) => {
    CHAR_TO_BASE_TONE.set(ch, { base, tone: toneIdx });
    CHAR_TO_BASE_TONE.set(ch.toLocaleUpperCase('vi-VN'), {
      base: base.toLocaleUpperCase('vi-VN'),
      tone: toneIdx,
    });
  });
}

/**
 * Apply tone index (0=none, 1=sắc, 2=huyền, 3=hỏi, 4=ngã, 5=nặng) to a base vowel char.
 * @param {string} baseChar
 * @param {number} tone
 * @returns {string}
 */
export function applyToneToVowel(baseChar, tone) {
  const lower = baseChar.toLocaleLowerCase('vi-VN');
  const forms = VOWEL_TONES[lower];
  if (!forms) return baseChar;
  const accented = forms[tone] ?? lower;
  return baseChar === lower ? accented : accented.toLocaleUpperCase('vi-VN');
}

/**
 * Convert open oa / oe / uy tone placement between 'modern' (hòa, tòa, ủy)
 * and 'traditional' (hoà, toà, uỷ). Preserves `qu` + vowel (quý, quà) and `gi` + vowel (già, gió).
 *
 * @param {string} word
 * @param {'modern' | 'traditional'} [style='modern']
 * @returns {string}
 */
export function applyAccentStyle(word, style = 'modern') {
  if (!word) return word;
  const chars = [...word.normalize('NFC')];
  const lower = word.normalize('NFC').toLocaleLowerCase('vi-VN');

  // Match open oa, oe, uy at the end of the syllable (no final coda)
  const openDiphthongMatch = lower.match(/^([^aeiouyăâêôơư]*)(oa|o[áàảãạ]|oe|o[éèẻẽẹ]|uy|u[ýỳỷỹỵ]|[óòỏõọ][ae]|[úùủũụ]y)$/u);
  if (!openDiphthongMatch) {
    return word;
  }

  const onset = openDiphthongMatch[1];
  // Do not alter `qu` + vowel (e.g. quý, quỳ) or `gi`
  if (onset === 'qu' || onset === 'q') {
    return word;
  }

  const onsetLen = [...onset].length;
  const idx1 = onsetLen;
  const idx2 = onsetLen + 1;
  if (idx2 >= chars.length) return word;

  const info1 = CHAR_TO_BASE_TONE.get(chars[idx1]);
  const info2 = CHAR_TO_BASE_TONE.get(chars[idx2]);
  if (!info1 || !info2) return word;

  const tone = info1.tone || info2.tone;
  if (tone === 0) return word;

  const base1 = info1.base;
  const base2 = info2.base;

  if (style === 'traditional') {
    chars[idx1] = applyToneToVowel(base1, tone);
    chars[idx2] = base2;
  } else {
    chars[idx1] = base1;
    chars[idx2] = applyToneToVowel(base2, tone);
  }
  return chars.join('');
}

const VN_SYLLABLE_RE =
  /^(?:ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnprstvx])?[aeiouy]{1,3}(?:ch|ng|nh|[cmnpt])?$/;

/**
 * Quick phonotactic filter: returns false for tokens that cannot be native Vietnamese syllables.
 * @param {string} asciiWord
 * @returns {boolean}
 */
export function isValidVietnameseAscii(asciiWord) {
  if (!asciiWord || asciiWord.length > 7) return false;
  const lower = asciiWord.toLowerCase();
  if (!/^[a-z]+$/.test(lower)) return false;
  if (/[fjwz]/.test(lower)) return false;
  if (!VN_SYLLABLE_RE.test(lower)) return false;
  if (/([aeiouy])\1\1/.test(lower)) return false;
  return true;
}
