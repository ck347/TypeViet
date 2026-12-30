/**
 * Benchmark the language model on the full text of a Vietnamese web page:
 * fetches HTML, extracts plain text, strips accents, decodes with ViterbiDecoder,
 * and reports word accuracy (exact & case-insensitive), latency, and top error patterns.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyAccentStyle, stripAccents } from '../src/phonology.js';
import { LanguageModel, UserDictionary } from '../src/lm.js';
import { ViterbiDecoder } from '../src/decoder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE_PATH = path.join(ROOT, 'data', 'corpus', 'hien_phap_2013.txt');

const TARGET_URL =
  process.argv[2] ||
  'https://xaydungchinhsach.chinhphu.vn/toan-van-hien-phap-nuoc-cong-hoa-xa-hoi-chu-nghia-viet-nam-119231225213002261.htm';

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function extractArticleText(html) {
  // Try to narrow to main article body if present
  let body = html;
  const detailMatch =
    html.match(/<div[^>]+class="[^"]*(?:detail-content|article-content|content-detail|main-detail)[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<(?:div|section|footer)/i) ||
    html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  if (detailMatch) {
    body = detailMatch[1];
  }

  const cleaned = body
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(?:p|div|h[1-6]|li|tr|br)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const text = decodeHtmlEntities(cleaned).normalize('NFC');
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 3);
}

async function getLines() {
  try {
    const cached = await fs.readFile(CACHE_PATH, 'utf8');
    if (cached.trim().length > 1000) {
      return cached.split(/\r?\n/).filter(Boolean);
    }
  } catch {
    // Not cached yet
  }

  console.log(`Fetching ${TARGET_URL}...`);
  const res = await fetch(TARGET_URL, {
    headers: { 'User-Agent': 'vn-pinyin-ime-benchmark/0.2' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${TARGET_URL}`);
  }
  const html = await res.text();
  const lines = extractArticleText(html);

  await fs.mkdir(path.dirname(CACHE_PATH), { recursive: true });
  await fs.writeFile(CACHE_PATH, lines.join('\n'), 'utf8');
  return lines;
}

async function main() {
  const lines = await getLines();

  const tLoad = performance.now();
  const lm = new LanguageModel();
  const loadMs = performance.now() - tLoad;
  const decoder = new ViterbiDecoder(lm, new UserDictionary());

  // Warmup
  decoder.decode('xin chao cac ban');

  let totalWords = 0;
  let exactWords = 0;
  let orthoEquivalentWords = 0;
  let caseInsensitiveWords = 0;
  let exactLines = 0;
  let totalDecodeMs = 0;
  const lineLatencies = [];
  const errorCounts = new Map();

  for (const expectedLine of lines) {
    const unaccented = stripAccents(expectedLine);
    const res = decoder.decode(unaccented);
    totalDecodeMs += res.latencyMs;
    lineLatencies.push(res.latencyMs);

    if (res.decoded === expectedLine) {
      exactLines++;
    }

    const expTokens = expectedLine.split(/\s+/);
    const gotTokens = res.decoded.split(/\s+/);
    const len = Math.min(expTokens.length, gotTokens.length);

    for (let i = 0; i < len; i++) {
      const exp = expTokens[i];
      const got = gotTokens[i];
      totalWords++;
      const expNorm = applyAccentStyle(exp, 'modern');
      const gotNorm = applyAccentStyle(got, 'modern');

      if (got === exp) {
        exactWords++;
        orthoEquivalentWords++;
        caseInsensitiveWords++;
      } else if (gotNorm === expNorm) {
        orthoEquivalentWords++;
        caseInsensitiveWords++;
      } else if (gotNorm.toLocaleLowerCase('vi-VN') === expNorm.toLocaleLowerCase('vi-VN')) {
        caseInsensitiveWords++;
      } else {
        const key = `${exp} -> ${got}`;
        errorCounts.set(key, (errorCounts.get(key) ?? 0) + 1);
      }
    }
  }

  lineLatencies.sort((a, b) => a - b);
  const p95 = lineLatencies[Math.floor(lineLatencies.length * 0.95)] ?? 0;
  const maxMs = lineLatencies[lineLatencies.length - 1] ?? 0;

  console.log('=== URL Benchmark Report ===');
  console.log(`URL                  : ${TARGET_URL}`);
  console.log(`LM load time         : ${loadMs.toFixed(1)} ms`);
  console.log(`Lines / paragraphs   : ${lines.length.toLocaleString()}`);
  console.log(`Total words          : ${totalWords.toLocaleString()}`);
  console.log(
    `Exact line match     : ${exactLines}/${lines.length} (${((exactLines / lines.length) * 100).toFixed(1)}%)`
  );
  console.log(
    `Word accuracy (exact): ${exactWords.toLocaleString()}/${totalWords.toLocaleString()} (${((exactWords / totalWords) * 100).toFixed(2)}%)`
  );
  console.log(
    `Word accuracy (both) : ${orthoEquivalentWords.toLocaleString()}/${totalWords.toLocaleString()} (${((orthoEquivalentWords / totalWords) * 100).toFixed(2)}%)`
  );
  console.log(
    `Word accuracy (ci)   : ${caseInsensitiveWords.toLocaleString()}/${totalWords.toLocaleString()} (${((caseInsensitiveWords / totalWords) * 100).toFixed(2)}%)`
  );
  console.log(
    `Total decode time   : ${totalDecodeMs.toFixed(1)} ms (${(totalDecodeMs / lines.length).toFixed(2)} ms/line, p95=${p95.toFixed(2)} ms, max=${maxMs.toFixed(2)} ms)`
  );
  console.log('');
  console.log('Top 15 word mismatches (expected -> got):');
  const topErrors = [...errorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);
  for (const [pair, count] of topErrors) {
    console.log(`  ${String(count).padStart(4)}x  ${pair}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
