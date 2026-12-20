import { prisma } from '../db/prisma.js';
import { toOsis, splitOsisSequence, osisVerseOrder } from './referenceParser.js';
import { getMarkdownScripture } from './markdownScripture.js';
import { publishedNoteSource } from './referenceOverlap.mjs';

function toBounds(item) {
  const [start, end = start] = item.split('-');
  return [osisVerseOrder(start), osisVerseOrder(end)];
}

export async function findScriptureNotes(userId, reference, includeBody = false) {
  const passage = toOsis(reference);
  if (!passage) return includeBody ? [] : {};
  const queryBounds = splitOsisSequence(passage).map(toBounds);
  const [[first, last]] = queryBounds;
  if (!includeBody && (queryBounds.length !== 1 || Math.floor(first / 1000) !== Math.floor(last / 1000))) return {};
  const notes = await prisma.note.findMany({
    where: { userId, OR: [{ tags: { has: 'tucker-markdown' } }, { reference: { not: null } }, { body: { contains: '[[' } }] },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    select: includeBody
      ? { id: true, reference: true, title: true, body: true, quote: true, tags: true }
      : { id: true, reference: true, body: true, tags: true },
  });

  const matches = [];
  const counts = {};
  const groups = new Map();
  for (const note of notes) {
    const source = publishedNoteSource(note);
    const key = source || note.id;
    if (!groups.has(key)) groups.set(key, { note, source, storedReferences: new Set() });
    if (source && note.tags.includes('tucker-markdown')) groups.get(key).note = note;
    if (note.reference) groups.get(key).storedReferences.add(note.reference);
  }
  for (const { note, source, storedReferences } of groups.values()) {
    // Imported associations are indexed once at transfer time.
    const { references, invalid } = source ? { references: new Map(), invalid: [] } : getMarkdownScripture(note.body);
    if (source) for (const tag of note.tags) {
      if (!tag.startsWith('tucker-ref:')) continue;
      const separator = tag.indexOf(':', 11);
      references.set(tag.slice(11, separator), tag.slice(separator + 1));
    }
    for (const reference of storedReferences) {
      if (/^(book|book-highlight|pdf-highlight):/i.test(reference)) continue;
      const osis = toOsis(reference);
      if (osis) for (const item of splitOsisSequence(osis)) references.set(item, reference);
    }
    const noteBounds = [...references.keys()].map(toBounds);
    if (includeBody) {
      if (noteBounds.some(([from, to]) => queryBounds.some(([start, end]) => from <= end && start <= to))) {
        matches.push({
          ...note,
          scriptureAssociations: [...new Set(references.values())],
          invalidScriptureTags: invalid,
        });
      }
      continue;
    }
    const verses = new Set();
    for (const [from, to] of noteBounds) {
      for (let verse = Math.max(first, from); verse <= Math.min(last, to); verse += 1) {
        verses.add(verse % 1000);
      }
    }
    for (const verse of verses) counts[verse] = (counts[verse] ?? 0) + 1;
  }
  return includeBody ? matches : counts;
}
