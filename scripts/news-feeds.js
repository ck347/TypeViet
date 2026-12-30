import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const NEWS_FEEDS = [
  { name: 'VnExpress', url: 'https://vnexpress.net/rss/tin-moi-nhat.rss' },
  { name: 'Tuoi Tre', url: 'https://tuoitre.vn/home.rss' },
  { name: 'Dan tri', url: 'https://dantri.com.vn/rss/home.rss' },
];

function decodeXmlEntities(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, value) => {
    if (value[0] === '#') {
      const codePoint = value[1].toLowerCase() === 'x'
        ? Number.parseInt(value.slice(2), 16)
        : Number.parseInt(value.slice(1), 10);
      return Number.isInteger(codePoint) && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : entity;
    }

    const entities = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
      nbsp: ' ',
    };
    return entities[value.toLowerCase()] ?? entity;
  });
}

function cleanFeedText(value) {
  return decodeXmlEntities(value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6])\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function readTag(xml, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = xml.match(
    new RegExp(`<${escapedName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapedName}\\s*>`, 'i')
  );
  return match?.[1] ?? '';
}

export function parseRssItems(xml) {
  const items = [];
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item\s*>/gi)) {
    const title = cleanFeedText(readTag(match[1], 'title'));
    const description = cleanFeedText(readTag(match[1], 'description'));
    const text = [title, description].filter(Boolean).join('\n').normalize('NFC');
    if (text) items.push(text);
  }
  return items;
}

export async function downloadNewsFeeds(corpusDir, fetchImpl = fetch) {
  const newsDir = path.join(corpusDir, 'news', 'rss');
  await fs.mkdir(newsDir, { recursive: true });

  let feedsSucceeded = 0;
  let articlesAdded = 0;

  for (const feed of NEWS_FEEDS) {
    let items;
    try {
      const response = await fetchImpl(feed.url, {
        headers: { 'User-Agent': 'vn-pinyin-ime-prototype/0.2 (local language-model training)' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      items = parseRssItems(await response.text());
      if (items.length === 0) throw new Error('feed contained no readable items');
    } catch (error) {
      console.warn(`  ${feed.name} RSS failed: ${error.message}`);
      continue;
    }

    feedsSucceeded++;
    let addedFromFeed = 0;
    for (const item of items) {
      const key = item.toLocaleLowerCase('vi-VN').replace(/\s+/gu, ' ').trim();
      const filename = `${createHash('sha256').update(key).digest('hex')}.txt`;
      try {
        await fs.writeFile(path.join(newsDir, filename), `${item}\n`, {
          encoding: 'utf8',
          flag: 'wx',
        });
        articlesAdded++;
        addedFromFeed++;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    console.log(`  ${feed.name}: ${addedFromFeed} new item(s), ${items.length} in feed`);
  }

  if (feedsSucceeded === 0) {
    console.warn('No news feeds could be downloaded; no new news text was added.');
  } else {
    console.log(`News RSS: ${articlesAdded} new item(s) saved in ${newsDir}`);
  }

  return { feedsSucceeded, articlesAdded };
}
