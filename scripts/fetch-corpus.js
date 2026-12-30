/**
 * Fetch Vietnamese wordlist (Viet74K) and Vietnamese Wikipedia plain-text articles
 * to train a corpus-backed N-gram language model.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = path.resolve(__dirname, '..', 'data', 'corpus');

const USER_AGENT = 'vn-pinyin-ime-prototype/0.2 (local research prototype)';

const SEED_TITLES = [
  'Việt Nam',
  'Tiếng Việt',
  'Hà Nội',
  'Thành phố Hồ Chí Minh',
  'Đà Nẵng',
  'Huế',
  'Ẩm thực Việt Nam',
  'Phở',
  'Bánh mì',
  'Cà phê',
  'Lịch sử Việt Nam',
  'Văn hóa Việt Nam',
  'Văn học Việt Nam',
  'Kinh tế Việt Nam',
  'Giáo dục Việt Nam',
  'Công nghệ thông tin',
  'Trí tuệ nhân tạo',
  'Khoa học máy tính',
  'Internet',
  'Điện thoại thông minh',
  'Bóng đá',
  'Âm nhạc',
  'Gia đình',
  'Tình yêu',
  'Hạnh phúc',
  'Thời tiết',
  'Khí hậu Việt Nam',
  'Sức khỏe',
  'Du lịch Việt Nam',
  'Tết Nguyên Đán',
  'Mạng xã hội',
  'Lập trình',
  'Ngôn ngữ học',
  'Chữ Quốc ngữ',
  'Bính âm Hán ngữ',
];

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchSeedArticles() {
  const texts = [];
  // Fetch in chunks of 10 titles
  for (let i = 0; i < SEED_TITLES.length; i += 10) {
    const batch = SEED_TITLES.slice(i, i + 10);
    const params = new URLSearchParams({
      action: 'query',
      titles: batch.join('|'),
      prop: 'extracts',
      explaintext: '1',
      redirects: '1',
      format: 'json',
    });
    const url = `https://vi.wikipedia.org/w/api.php?${params.toString()}`;
    const data = await fetchJson(url);
    const pages = data?.query?.pages ?? {};
    for (const page of Object.values(pages)) {
      if (page.extract && page.extract.length > 200) {
        texts.push(page.extract.normalize('NFC'));
      }
    }
  }
  return texts;
}

async function fetchRandomArticles(batches = 12, perBatch = 20) {
  const texts = [];
  const seenTitles = new Set();

  for (let b = 0; b < batches; b++) {
    const params = new URLSearchParams({
      action: 'query',
      generator: 'random',
      grnnamespace: '0',
      grnlimit: String(perBatch),
      prop: 'extracts',
      explaintext: '1',
      exintro: '0',
      format: 'json',
    });
    const url = `https://vi.wikipedia.org/w/api.php?${params.toString()}`;
    try {
      const data = await fetchJson(url);
      const pages = data?.query?.pages ?? {};
      for (const page of Object.values(pages)) {
        if (!page.extract || page.extract.length < 150) continue;
        if (seenTitles.has(page.title)) continue;
        seenTitles.add(page.title);
        texts.push(page.extract.normalize('NFC'));
      }
      process.stdout.write(
        `\rFetched random batch ${b + 1}/${batches} (total articles: ${texts.length})`
      );
    } catch (err) {
      console.warn(`\nBatch ${b + 1} failed: ${err.message}`);
    }
  }
  console.log('');
  return texts;
}

async function main() {
  await fs.mkdir(CORPUS_DIR, { recursive: true });

  console.log('1. Downloading Viet74K.txt wordlist...');
  const viet74k = await fetchText(
    'https://raw.githubusercontent.com/duyet/vietnamese-wordlist/master/Viet74K.txt'
  );
  const viet74kPath = path.join(CORPUS_DIR, 'viet74k.txt');
  await fs.writeFile(viet74kPath, viet74k.normalize('NFC'), 'utf8');
  console.log(`   Saved ${viet74k.split(/\r?\n/).length} entries to ${viet74kPath}`);

  console.log('2. Fetching curated seed articles from vi.wikipedia.org...');
  const seedTexts = await fetchSeedArticles();
  console.log(`   Fetched ${seedTexts.length} seed articles.`);

  console.log('3. Fetching random Vietnamese Wikipedia articles...');
  const randomTexts = await fetchRandomArticles(14, 20);
  console.log(`   Fetched ${randomTexts.length} random articles.`);

  const allArticles = [...seedTexts, ...randomTexts];
  const combinedWiki = allArticles.join('\n\n');
  const wikiPath = path.join(CORPUS_DIR, 'viwiki.txt');
  await fs.writeFile(wikiPath, combinedWiki, 'utf8');

  const approxWords = combinedWiki.split(/\s+/).length;
  console.log(
    `   Saved ${allArticles.length} Wikipedia articles (~${approxWords.toLocaleString()} words) to ${wikiPath}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
