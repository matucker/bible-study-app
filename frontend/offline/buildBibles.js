// Build only. Source and public-domain dedication documented in offline/README.md.
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { BIBLE_BOOKS } from '../src/utils/bibleBooks.js';

const codes = ('GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL ' +
  'MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV').split(' ');
const hash = data => createHash('sha256').update(data).digest('hex');
const flatten = node => typeof node === 'string' ? node : node.content.map(flatten).join('');

function convert(source, code, book) {
  const chapters = [];
  let titles = [], verse, notes;
  function append(node, style) {
    if (node.type === 'verse') {
      if (node.sid !== code + ' ' + chapters.length + ':' + node.number) throw Error(node.sid);
      verse = { verseNr: Number(node.number), titles, parts: [] };
      chapters.at(-1).push(verse);
      titles = [];
    } else if (typeof node === 'string') {
      if (verse && node.length) verse.parts.push([style, node]);
      else if (node.trim()) throw Error(code + ' unassigned text');
    } else if (node.type === 'note') {
      verse.parts.push(['note', flatten(node), ++notes]);
    } else {
      const inner = style === 'wj' && node.marker === 'add' ? 'wj-add' : node.marker || style;
      for (const child of node.content) append(child, inner);
    }
  }
  for (const node of source.content) {
    if (node.type === 'chapter') {
      if (Number(node.number) !== chapters.length + 1) throw Error(node.sid);
      chapters.push([]);
      verse = null;
      notes = 0;
    } else if (['s1', 's2', 'ms', 'qa', 'r'].includes(node.marker) ||
      (!verse && node.marker === 'd' && !node.content.some(item => item.type === 'verse'))) {
      titles.push(flatten(node));
    } else if (chapters.length && node.type === 'para' && node.content) {
      const first = node.content.find(item => typeof item !== 'string' || item.trim());
      if (verse && first && first.type !== 'verse') {
        verse.parts.push(['break', '']);
      }
      for (const item of node.content) append(item, '');
    }
  }
  if (chapters.length !== book.chapters || titles.length) throw Error(code);
  return { book: book.osis, chapters };
}

export function buildBibles(dir) {
  const archive = readFileSync(new URL('./BSB_usj.zip', import.meta.url));
  if (hash(archive) !== 'f7b2cb30d4cc527532252a2b527eb41de57487d37d4d00a737c9226879e2621f') throw Error('Unexpected BSB source');
  const files = unzipSync(archive);
  const out = join(dir, 'bibles', 'BSB');
  mkdirSync(out, { recursive: true });
  const books = {};
  let total = 0;
  for (const [index, book] of BIBLE_BOOKS.entries()) {
    const code = codes[index];
    const data = convert(JSON.parse(strFromU8(files[code + '.usj'])), code, book);
    const bytes = Buffer.from(JSON.stringify(data));
    const digest = hash(bytes);
    total += data.chapters.reduce((n, c) => n + c.length, 0);
    books[book.osis] = { digest, size: bytes.length, hashes: data.chapters.map(c => hash(JSON.stringify(c))) };
    writeFileSync(join(out, digest + '.json'), bytes);
  }
  if (total !== 31086) throw Error('Incomplete BSB');
  writeFileSync(join(out, 'manifest.json'), JSON.stringify({
    module: 'BSB', format: 1, revision: hash(JSON.stringify(books)), books,
    attribution: 'Berean Standard Bible · BSB Publishing v5.24 · Public domain',
  }));
}
