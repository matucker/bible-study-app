import { Marked } from 'marked';
import { findReferencesInText, parseExplicitScripture, splitOsisSequence } from './referenceParser.js';

const markdown = new Marked({
  extensions: [{
    name: 'scriptureTag',
    level: 'inline',
    start: (source) => source.indexOf('[['),
    tokenizer(source) {
      const match = /^\[\[([^\[\]\r\n]*)\]\](?![\[(])/.exec(source);
      if (match) return { type: 'scriptureTag', raw: match[0], reference: match[1].trim() };
    },
  }],
});

export function getMarkdownScripture(body, detect = false) {
  const references = new Map();
  const invalid = new Set();
  if (detect || body?.includes('[[')) {
    markdown.walkTokens(markdown.lexer(body), (token) => {
      if (detect && token.type === 'text' && !token.tokens) {
        for (const { osis, start, end } of findReferencesInText(token.text)) {
          for (const item of splitOsisSequence(osis)) references.set(item, token.text.slice(start, end));
        }
      }
      if (token.type !== 'scriptureTag') return;
      const osis = parseExplicitScripture(token.reference);
      if (!osis) invalid.add(token.reference || '[[ ]]');
      else for (const item of splitOsisSequence(osis)) references.set(item, token.reference);
    });
  }
  return { references, invalid: [...invalid] };
}

export function withScriptureWarnings(note) {
  const { invalid } = getMarkdownScripture(note.body);
  return invalid.length ? { ...note, invalidScriptureTags: invalid } : note;
}
