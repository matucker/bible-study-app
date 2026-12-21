import { Marked } from 'marked';
import { findReferencesInText, parseExplicitScripture, splitOsisSequence } from './referenceParser.js';

function escapeText(value) {
  return value.replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
}

const markdown = new Marked({
  extensions: [{
    name: 'scriptureTag',
    level: 'inline',
    start: (source) => source.indexOf('[['),
    tokenizer(source) {
      if (this.lexer.state.inLink) return;
      const match = /^\[\[([^\[\]\r\n]*)\]\](?![\[(])/.exec(source);
      if (match) return { type: 'scriptureTag', raw: match[0], reference: match[1].trim() };
    },
    renderer({ reference, raw }) {
      const osis = parseExplicitScripture(reference);
      if (!osis) return escapeText(raw);
      return `<span class="verse-ref" data-ref="${osis}" role="link" tabindex="0">${escapeText(reference)}</span>`;
    },
  }],
});

export function renderScriptureMarkdown(body) {
  return markdown.parse(body);
}

export function getMarkdownScripture(body, detect = false) {
  const references = new Map();
  const invalid = new Set();
  if (detect || body?.includes('[[')) {
    markdown.walkTokens(markdown.lexer(body), (token) => {
      if (detect && token.type === 'text' && !token.tokens) {
        // A Markdown soft break can separate independent citations or list numbers.
        for (const line of token.text.split('\n')) {
          if (!/\d/.test(line)) continue;
          for (const { osis, start, end } of findReferencesInText(line)) {
            for (const item of splitOsisSequence(osis)) references.set(item, line.slice(start, end));
          }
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
