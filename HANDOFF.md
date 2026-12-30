# Vietnamese Pinyin-Style IME — Project Handoff

A zero-dependency Node.js local prototype for a **Pinyin-style Vietnamese Input Method Editor (IME)** that restores diacritics and modifiers from unaccented (*không dấu*) input using sentence-level context, with inline Telex candidate forcing and a Modern/Traditional accent placement toggle.

- **Project path:** `c:\Users\ceekay\Documents\Personal projects\vn-pinyin-ime`
- **Runtime:** Node.js `>=20` (tested on `v24.14.0`, npm `11.9.0`, git `2.51.0.windows.1`)
- **Dependencies:** None (pure ESM JavaScript)
- **Status:** Working prototype, all tests and benchmarks passing.

---

## 1. Quick Start & Commands

```powershell
# Start the local web playground (http://127.0.0.1:3456)
npm start

# Run unit tests (10/10 passing)
npm test

# Run the 24-sentence CLI benchmark (24/24 passing)
npm run bench

# Interactive CLI REPL
node src/cli.js

# Retrain the N-gram language model from local corpora (~159s)
npm run train

# Benchmark against the cached 2013 Vietnamese Constitution (13,297 words)
node scripts/bench-url.js
```

> **Note (Windows):** Run `npm start` locally in your terminal to open `http://127.0.0.1:3456` in a browser.

---

## 2. File Map & Architecture

| Path | Responsibility |
| --- | --- |
| `package.json` | Zero-dependency ESM config and scripts (`start`, `test`, `bench`, `train`). |
| `src/phonology.js` | `stripAccents`, `applyCasePattern` (`TitleCase`, `ALLCAPS`, `lowercase`, `đ`/`Đ`), `applyToneToVowel`, `applyAccentStyle(word, style)` (`modern` = `hoà, toà, uỷ, khoẻ`; `traditional` = `hòa, tòa, ủy, khỏe`; preserves `qu`/`gi` and closed syllables), `isValidVietnameseAscii`. |
| `src/telex.js` | `parseTelexWord(rawToken, { accentStyle, lm })` supporting `aw/aa/ee/oo/ow/uw/w/uow/dd` and tone keys `s/f/r/x/j/z`. Validates against `lm.unigramCounts` and excludes `COMMON_ENGLISH_WORDS` (e.g., `test`, `server`, `now`, `how`, `raw`, `-st`, `-ow`). |
| `src/data/lexicon.js` | Curated Vietnamese syllable priors (`SYLLABLE_PRIORS`) and weighted conversational phrases (`PHRASES`), including `"với bạn"`, `"với bạn được"`, `"uống cà phê với bạn"`, `"điều đó đúng"`, `"phần mềm giỏi"`, `"kỹ sư giỏi"`, `"cửa hàng"`, `"bán rất nhiều đồ"`, `"tin nhắn qua"`. |
| `src/data/ngram-model.json` | Compiled statistical N-gram model (`7.43 MB`). |
| `src/lm.js` | `UserDictionary` (LRU max `500` entries, `version` counter for cache invalidation) and `LanguageModel` (zero-allocation nested `Map` trees: `bigramTree`, `trigramTree`, `skipTree`, plus precomputed `unigramProbs`). |
| `src/decoder.js` | `tokenize(text)` (preserves URLs, emails, `snake_case`, `camelCase`, numbers, punctuation) and `ViterbiDecoder`. |
| `src/imeEngine.js` | Stateful composition buffer modeling desktop TSF/IMK pre-edit lifecycle (`committedText`, `rawBuffer`, `pins`, `rawMode`, `decodeOnSpace`, `accentStyle`, `telexForce`, `focusedWordIndex`). |
| `src/cli.js` | Interactive CLI REPL and 24-sentence benchmark runner. |
| `server.js` | Zero-dependency HTTP server on `http://127.0.0.1:3456` serving `public/` and JSON APIs. |
| `public/index.html`, `styles.css`, `app.js` | Dark-mode interactive web playground with inline composition words, floating candidate bar, toggles, presets, telemetry pills, and live Batch Decoder & Token Inspector. |
| `scripts/fetch-corpus.js`, `fetch-extra-corpus.js` | Corpus download scripts for Wikipedia and Vietnamese news RSS feeds. |
| `scripts/train-lm.js` | Streams Wikipedia and news corpora, compresses Zipfian frequencies, blends `Viet74K` + `lexicon.js`, filters false proper-noun casing, outputs `src/data/ngram-model.json`. |
| `scripts/bench-url.js` | Fetches/caches URL text and reports exact, both-styles-equivalent, and case-insensitive word accuracy + latency + top 15 mismatches. |
| `tests/decoder.test.js` | 10 unit/integration tests via `node --test`. |

---

## 3. HTTP API (`server.js`)

- `GET /api/stats` — Model statistics and telemetry.
- `POST /api/decode` — Batch decode (`{ text, accentStyle, telexForce }`).
- `POST /api/ime/{key,set-buffer,select,commit,mode,focus,reset}` — Stateful IME composition controls (forwards `accentStyle` and `telexForce`).
- `POST /api/user-dict/reset` — Clears the LRU `UserDictionary`.

---

## 4. Language Model & Training Pipeline

### Data Sources (`data/corpus/`)
- **`viwiki_repo/viwiki/`**: `7,862` `.txt` files (`81.05 MB`) from `undertheseanlp/corpus.viwiki` (`769,936` sentences, `11,852,083` tokens ingested).
- **`viwiki.txt`** (`45` articles, ~22K words) & **`viwiki_extra.txt`** (`50` files, ~31K words) from `vi.wikipedia.org` API.
- News prose is read from `data/corpus/news.txt` and every `.txt` dump under `data/corpus/news/`. `scripts/fetch-extra-corpus.js` saves title and summary text from VnExpress, Tuổi Trẻ, and Dân trí RSS feeds under `data/corpus/news/rss/`; repeated runs add new items without duplicating identical text.
- **`viet74k.txt`**: `73,902` dictionary entries (`68,987` valid entries blended).
- **`src/data/lexicon.js`**: Curated conversational priors and weighted phrases to offset Wikipedia's formal/3rd-person bias.
- **`hien_phap_2013.txt`**: Cached 2013 Vietnamese Constitution (`473` lines, `13,297` words) used for benchmarking.

### Compiled Model (`src/data/ngram-model.json`, `7.43 MB`, trained in `159.43s`)
- **Unigrams:** `8,813` (`8,816` with `<s>`, `<,>`, `</s>` across `2,304` ASCII keys)
- **Bigrams:** `180,000`
- **Trigrams:** `140,000`
- **Skip-1 bigrams:** `60,000`
- **Proper-noun phrases:** `3,473` (filtered against mid-sentence casing so words like `"thành công"` are not falsely capitalized as `"Thành Công"`)

### Scoring & Smoothing
- **Jelinek-Mercer interpolation:** `0.62 * pTri + biWeight * pBi + 0.08 * pUni` (`biWeight = 0.08` for `</s>`, otherwise `0.28`).
- **Zipfian power-law compression:** `c^0.78` during training to reduce dominance of formal Wikipedia terms (fixing `"bản"` > `"bạn"`, `"giới"` > `"giỏi"`, `"dùng"` > `"đúng"`, `"tới"` > `"tôi"`).
- **Skip-1 bigram bonus** + **pairwise content-word co-occurrence** (excluding `FUNCTION_WORDS`).

---

## 5. Decoder & IME Features

- **Linear-time `O(N)` Viterbi (`src/decoder.js`):** Linked-list backpointers, wide beam (`beamWidth = 14`, `maxCandidatesPerWord = 8`), `MAX_SPAN_WORDS = 55` for long unpunctuated runs.
- **Pass 2 bidirectional coordinate refinement:** `COOCCURRENCE_RADIUS = 8` (skips `FUNCTION_WORDS`).
- **Caching:** `sentenceCache` LRU (`256` entries) with `UserDictionary.version` invalidation and `hasUserDict` fast path.
- **Telex forcing (`src/telex.js`):** Enabled by default (`telexForce: true`). Lets users type strict Telex inline to force a candidate (e.g., `baanj vieecj vieets code` → `bận việc viết code`, `voi banj dduowcj` → `với bạn được`).
- **Accent placement toggle:**
  - `modern` (quy tắc mới): `hoà, toà, uỷ, khoẻ`
  - `traditional` (quy tắc cũ): `hòa, tòa, ủy, khỏe`
- **Interactive UI (`public/`):** Clickable inline words (`pinned` emerald, `telex-forced` cyan, `pending` dashed amber), floating candidate bar (`Alt+1..7` or click), **Decode on Space** toggle, **Telex Force** toggle, **Tone: Modern / Traditional** toggle, **Esc: Raw ASCII** toggle, preset simulated-typing chips, and latency/IPC/LM/LRU pills.

---

## 6. Verified Results

### Unit Tests (`node --test tests/decoder.test.js`)
- **10/10 passing** (`10,503.75 ms` total including per-test LM loads).

### CLI Benchmark (`node src/cli.js --bench`)
- **Sentences:** `24 / 24` (**100.0%**)
- **Words:** `172 / 172` (**100.0%**)
- **Decode latency:** `3.487 ms` avg / `11.489 ms` max
- **LM load time:** `1,922.9 ms`

### 2013 Constitution Benchmark (`node scripts/bench-url.js`, `13,297` words, `473` lines)
- **Exact word accuracy:** `12,825 / 13,297` (**96.45%**)
- **Both accent styles:** `12,969 / 13,297` (**97.53%**)
- **Case-insensitive:** `13,030 / 13,297` (**97.99%**)
- **Exact line match:** `272 / 473` (**57.5%**)
- **Total decode time:** `4,742.4 ms` (`10.03 ms/line`, `p95 = 28.11 ms`, `max = 84.98 ms`) — down from `14,263.3 ms`.
- **Top remaining mismatches:** `hóa, → hoá,` (8x, style variant), `tán → tân` (8x), `đình → định` (6x), `đó → do` (5x), `Kiểm → Kiêm` (5x), `toán → toàn` (5x), `họp → hợp` (5x), `cáo → cao` (4x), `họp, → hợp,` (4x).

### Long-Input Latency
- **600-word cold run-on decode:** `~169.91 ms` (down from ~700 ms per token).
- **600-word multi-sentence incremental edit:** `< 15 ms` via `sentenceCache`.

---

## 7. Known Trade-offs & Next Steps

### Known Trade-offs
- **Startup time (`~1.8–1.9s`):** Parsing `ngram-model.json` and building nested `Map` trees on startup.
- **Strict Telex ambiguity:** Requires `ee` for `ê` (`vieecj` → `việc`), `aa` for `â` (`baanj` → `bận`), `uow` for `ươ` (`dduowcj` → `được`).
- **Domain skew:** Training is still dominated by Wikipedia text, so rare legal/conversational distinctions (e.g., `tán`/`tân`, `đình`/`định`, `họp`/`hợp`) occasionally need overrides or user-dict learning.

### Suggested Next Steps
1. **Faster model loading:** Serialize the N-gram tables into a compact binary format (e.g., flat `TypedArray` + string table) to cut startup from `~1.9s` to `<100ms`.
2. **Conversational corpus:** Blend chat/subtitle/social-media corpora into `train-lm.js` to further reduce formal-register bias.
3. **Optional neural reranker:** Add a lightweight local ONNX reranker for ambiguous top-K candidates in long or informal sentences.
4. **Native OS shell:** Wrap `src/imeEngine.js` behind a Windows TSF or macOS IMK frontend over local IPC.
