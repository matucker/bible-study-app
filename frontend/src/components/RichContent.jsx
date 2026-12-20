import { useRef, useState } from 'react';
import MDEditor from '@uiw/react-md-editor';
import '@uiw/react-markdown-preview/markdown.css';
import { rehypeVerseRefs } from '../utils/rehypeVerseRefs.js';
import VerseHoverCard from './VerseHoverCard.jsx';

// Convert raw HTML before the preview library's rehype-raw step.
function literalHtml() {
  function visit(node) {
    if (node.type === 'html') node.type = 'text';
    node.children?.forEach(visit);
  }
  return visit;
}

export default function RichContent({ children, className = '', colorMode = 'dark', onVerseClick, onNavigate, bibleModule, imported = false, tagsOnly = false }) {
  const [hovered, setHovered] = useState(null); // { ref, rect }
  const closeTimer = useRef(null);

  if (!children?.trim()) return null;

  function scheduleClose() {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setHovered(null), 150);
  }

  function cancelClose() {
    clearTimeout(closeTimer.current);
  }

  function handleClick(e) {
    if (!onVerseClick) return;
    const ref = e.target.closest('.verse-ref')?.dataset?.ref;
    if (ref) onVerseClick(ref);
  }

  function handleMouseOver(e) {
    const span = e.target.closest('.verse-ref');
    if (span) {
      cancelClose();
      const ref = span.dataset.ref;
      if (hovered?.ref !== ref) {
        setHovered({ ref, rect: span.getBoundingClientRect() });
      }
    } else if (hovered) {
      scheduleClose();
    }
  }

  const wantRefs = Boolean(onVerseClick || bibleModule);

  return (
    <>
      <div
        data-color-mode={colorMode}
        className={className}
        onClick={onVerseClick ? handleClick : undefined}
        onKeyDown={onVerseClick ? (event) => {
          if (event.key === 'Enter' && event.target.matches('.verse-ref')) handleClick(event);
        } : undefined}
        onMouseOver={bibleModule ? handleMouseOver : undefined}
        onMouseLeave={bibleModule ? scheduleClose : undefined}
      >
        <MDEditor.Markdown
          source={children}
          remarkPlugins={imported ? [literalHtml] : []}
          rehypePlugins={[[rehypeVerseRefs, { tagsOnly: tagsOnly || !wantRefs, interactive: Boolean(onVerseClick) }]]}
          components={{
            ...(imported && { img: ({ alt }) => <span>{alt}</span> }),
            a: ({ href, children: linkChildren, ...props }) => {
              const isExternal = /^https?:\/\//.test(href || '');
              return (
                <a href={href} {...props} {...(isExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                  {linkChildren}
                </a>
              );
            },
          }}
        />
      </div>
      {hovered && bibleModule && (
        <VerseHoverCard
          refStr={hovered.ref}
          rect={hovered.rect}
          bibleModule={bibleModule}
          onNavigate={onNavigate ?? onVerseClick}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        />
      )}
    </>
  );
}
