import fs from 'node:fs/promises';
import path from 'node:path';

async function collectTextFiles(directory, files) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectTextFiles(filePath, files);
    } else if (entry.isFile() && entry.name.endsWith('.txt')) {
      files.push(filePath);
    }
  }
}

export async function listNewsCorpusFiles(corpusDir) {
  const files = [];
  const singleDump = path.join(corpusDir, 'news.txt');
  try {
    if ((await fs.stat(singleDump)).isFile()) files.push(singleDump);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  await collectTextFiles(path.join(corpusDir, 'news'), files);
  return files;
}
