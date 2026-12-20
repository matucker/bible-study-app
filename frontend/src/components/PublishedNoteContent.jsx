import { createElement, useMemo } from 'react';
import MarkdownContent from './MarkdownContent.jsx';

export const isPublishedNote = note => (note?.tags || []).includes('tucker-notes-published');

// Legacy imports contain rendered HTML. Parse into an
// inert template and construct only passive React elements. Never transfer
// attributes, URLs, event handlers or executable/embedded content.
const allowed = new Set(['p','h1','h2','h3','h4','h5','h6','ul','ol','li',
  'blockquote','pre','code','em','strong','b','i','s','del','br','hr',
  'table','thead','tbody','tfoot','tr','th','td','div','span','sub','sup']);
const blocked = new Set(['script','style','iframe','object','embed','svg','math',
  'template','img','video','audio','link','meta','base','form','input','button']);
function safeContent(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  function visit(node, key) {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1) return null;
    const tag = node.localName;
    if (blocked.has(tag)) return null;
    const children = Array.from(node.childNodes, (child,i) => visit(child,key+'.'+i));
    if (!allowed.has(tag)) return createElement('span',{key},children);
    if (tag === 'br' || tag === 'hr') return createElement(tag,{key});
    return createElement(tag,{key},children);
  }
  return Array.from(template.content.childNodes, (node,i)=>visit(node,String(i)));
}
export default function PublishedNoteContent({note, className=''}) {
  const body = note?.bodyMd ?? note?.body ?? '';
  const published = isPublishedNote(note) && !note.tags.includes('tucker-markdown');
  const content = useMemo(()=>published ? safeContent(body) : null,[body,published]);
  return published
    ? <div className={('markdown-body '+className).trim()}>{content}</div>
    : <MarkdownContent imported={isPublishedNote(note)} className={className}>{body}</MarkdownContent>;
}
