import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listNewsCorpusFiles } from '../scripts/news-corpus.js';
import { downloadNewsFeeds, parseRssItems } from '../scripts/news-feeds.js';

test('RSS parser extracts Vietnamese titles and descriptions from CDATA HTML', () => {
  const xml = `<?xml version="1.0"?>
    <rss><channel><item>
      <title><![CDATA[Tiêu đề &amp; tin mới]]></title>
      <description><![CDATA[<a href="https://example.com"><img src="x"></a><br/>Tóm tắt&nbsp;bài báo.]]></description>
      <link>https://example.com/news</link>
    </item></channel></rss>`;

  assert.deepEqual(parseRssItems(xml), ['Tiêu đề & tin mới\nTóm tắt bài báo.']);
});

test('RSS downloader stores unique item text as trainer-compatible news dumps', async (t) => {
  const corpusDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vn-pinyin-rss-'));
  t.after(() => fs.rm(corpusDir, { recursive: true, force: true }));

  const xml = '<rss><channel><item><title>Tin Việt</title><description>Tóm tắt tin.</description></item></channel></rss>';
  const result = await downloadNewsFeeds(corpusDir, async () => new Response(xml));
  const files = await listNewsCorpusFiles(corpusDir);

  assert.deepEqual(result, { feedsSucceeded: 3, articlesAdded: 1 });
  assert.equal(files.length, 1);
  assert.equal(await fs.readFile(files[0], 'utf8'), 'Tin Việt\nTóm tắt tin.\n');

  const repeated = await downloadNewsFeeds(corpusDir, async () => new Response(xml));
  assert.deepEqual(repeated, { feedsSucceeded: 3, articlesAdded: 0 });
});

test('news corpus discovery includes the legacy dump and nested text dumps in stable order', async (t) => {
  const corpusDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vn-pinyin-news-'));
  t.after(() => fs.rm(corpusDir, { recursive: true, force: true }));

  await fs.writeFile(path.join(corpusDir, 'news.txt'), 'legacy news');
  await fs.mkdir(path.join(corpusDir, 'news', '2024'), { recursive: true });
  await fs.writeFile(path.join(corpusDir, 'news', '2024', 'b.txt'), 'second dump');
  await fs.writeFile(path.join(corpusDir, 'news', '2024', 'a.txt'), 'first dump');
  await fs.writeFile(path.join(corpusDir, 'news', 'ignore.json'), '{}');

  assert.deepEqual(await listNewsCorpusFiles(corpusDir), [
    path.join(corpusDir, 'news.txt'),
    path.join(corpusDir, 'news', '2024', 'a.txt'),
    path.join(corpusDir, 'news', '2024', 'b.txt'),
  ]);
});

test('news corpus discovery returns an empty list when no news dumps exist', async (t) => {
  const corpusDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vn-pinyin-news-'));
  t.after(() => fs.rm(corpusDir, { recursive: true, force: true }));

  assert.deepEqual(await listNewsCorpusFiles(corpusDir), []);
});
