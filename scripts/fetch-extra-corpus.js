/**
 * Fetch Vietnamese news RSS items and a sample of Wikipedia prose for language-model training.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadNewsFeeds } from './news-feeds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = path.resolve(__dirname, '..', 'data', 'corpus');

async function fetchViwikiRepoFiles(maxFiles = 40) {
  try {
    const res = await fetch(
      'https://api.github.com/repos/undertheseanlp/corpus.viwiki/contents/viwiki',
      { headers: { 'User-Agent': 'vn-pinyin-ime-prototype/0.2' } }
    );
    if (!res.ok) {
      console.log(`GitHub API viwiki returned ${res.status}`);
      return '';
    }
    const items = await res.json();
    if (!Array.isArray(items)) return '';

    const txtFiles = items
      .filter((f) => f.type === 'file' && f.download_url)
      .slice(0, maxFiles);
    console.log(`Found ${items.length} files in corpus.viwiki/viwiki, downloading ${txtFiles.length}...`);

    const chunks = [];
    // Download in parallel batches of 8
    for (let i = 0; i < txtFiles.length; i += 8) {
      const batch = txtFiles.slice(i, i + 8);
      const texts = await Promise.all(
        batch.map(async (f) => {
          const r = await fetch(f.download_url, {
            headers: { 'User-Agent': 'vn-pinyin-ime-prototype/0.2' },
          });
          return r.ok ? r.text() : '';
        })
      );
      chunks.push(...texts);
    }
    return chunks.join('\n\n');
  } catch (err) {
    console.log(`viwiki repo fetch error: ${err.message}`);
    return '';
  }
}

async function main() {
  await fs.mkdir(CORPUS_DIR, { recursive: true });

  console.log('Fetching latest Vietnamese news RSS items...');
  await downloadNewsFeeds(CORPUS_DIR);

  console.log('Fetching undertheseanlp/corpus.viwiki sample...');
  const viwikiExtra = await fetchViwikiRepoFiles(50);
  if (viwikiExtra) {
    const out = path.join(CORPUS_DIR, 'viwiki_extra.txt');
    await fs.writeFile(out, viwikiExtra.normalize('NFC'), 'utf8');
    console.log(`   Saved viwiki_extra (${(viwikiExtra.length / 1024 / 1024).toFixed(2)} MB, ~${viwikiExtra.split(/\s+/).length.toLocaleString()} words)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
