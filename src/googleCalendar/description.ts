/**
 * Google Agenda keeps the description of an event as HTML; the Life shows and edits plain text. Common text has "<" and "&"
 * too, so only real tags and entities are read as such: anything else stays exactly as written.
 */

const tagNames = 'a|abbr|article|b|big|blockquote|body|br|center|code|dd|del|div|dl|dt|em|font|footer|h[1-6]|header|hr|html|html-blob|i|img|ins|label|li|mark|o:p|ol|p|pre|s|section|small|span|strike|strong|sub|sup|table|tbody|td|tfoot|th|thead|tr|u|ul';
const attribute = `\\s+[a-z][\\w:-]*\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'<>]+)`;
const anyTag = new RegExp(`<(/?)(${tagNames})((?:${attribute})*)\\s*/?>`, 'gi');
/** What tells HTML from text that only looks like it: a line break or a tag that closes. */
const formatted = new RegExp(`<(?:br|hr)(?:${attribute})*\\s*/?>|</(?:${tagNames})\\s*>`, 'i');
const blocks = /^(?:article|blockquote|center|dd|div|dl|dt|footer|h[1-6]|header|hr|li|ol|p|pre|section|table|tr|ul)$/;

const named: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', ordf: 'ª', ordm: 'º', deg: '°', euro: '€', copy: '©', reg: '®', trade: '™', times: '×',
};
const accents: Record<string, string> = { grave: '\u0300', acute: '\u0301', circ: '\u0302', tilde: '\u0303', uml: '\u0308', cedil: '\u0327' };

const decoded = (text: string) => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
  if (name) {
    const [, letter, accent] = /^([a-z])(grave|acute|circ|tilde|uml|cedil)$/i.exec(name) ?? [];
    return named[name] ?? (letter && accent && accents[accent] ? `${letter}${accents[accent]}`.normalize('NFC') : whole);
  }
  const code = decimal ? Number(decimal) : parseInt(hex!, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

/** The address of a link, without Google's page in between; nothing when it is not one to open. */
function linkAddress(attributes: string) {
  const [, double, single, bare] = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(attributes) ?? [];
  const address = decoded(double ?? single ?? bare ?? '').trim();
  const [, target] = /^https?:\/\/www\.google\.com\/url\?(?:[^#]*&)?q=(https?[^&#]+)/i.exec(address) ?? [];
  if (!target) return /^(?:https?|mailto|tel):/i.test(address) ? address : '';
  try { return decodeURIComponent(target); } catch { return address; }
}

const bareAddress = (address: string) => address.replace(/^(?:https?:\/\/|mailto:|tel:)/i, '').replace(/\/$/, '').toLowerCase();

/** A description from Google as text: lines, lists, and each link with its address. Without formatting, it comes back untouched. */
export function plainDescription(description: string) {
  if (!formatted.test(description)) return decoded(description);
  let text = '';
  let read = 0;
  let link: { address: string; from: number } | undefined;
  /** Right after a line break or the mark of a list item, nothing else has to start a line. */
  let fresh = true;
  const lists: { next?: number }[] = [];
  const startLine = () => { if (!fresh) text += '\n'; fresh = true; };
  const write = (part: string) => {
    // The line breaks of the HTML itself, next to a tag that already breaks the line, are only its layout.
    const words = decoded(fresh ? part.replace(/^\s+/, '') : part);
    if (!words) return;
    text += words;
    fresh = words.endsWith('\n');
  };
  const closeLink = () => {
    if (!link) return;
    const { address, from } = link;
    const label = text.slice(from).trim();
    link = undefined;
    if (!address) return;
    if (bareAddress(label) !== bareAddress(address)) write(label ? ` (${address})` : address);
    else if (/^http/i.test(address)) text = text.slice(0, from) + address;
  };
  for (const { 0: tag, 1: slash, 2: name, 3: attributes, index } of description.matchAll(anyTag)) {
    write(description.slice(read, index));
    read = index + tag.length;
    const kind = name!.toLowerCase();
    const closing = !!slash;
    if (kind === 'a') {
      closeLink();
      if (!closing) link = { address: linkAddress(attributes ?? ''), from: text.length };
    } else if (kind === 'br') {
      text += '\n';
      fresh = true;
    } else if (kind === 'td' || kind === 'th') {
      if (closing) write(' ');
    } else if (blocks.test(kind)) {
      startLine();
      if (kind === 'ul' || kind === 'ol') {
        if (closing) lists.pop();
        else lists.push(kind === 'ol' ? { next: 1 } : {});
      } else if (kind === 'li' && !closing) {
        const list = lists.at(-1);
        text += `${'  '.repeat(Math.max(0, lists.length - 1))}${list?.next ? `${list.next++}.` : '•'} `;
      }
    }
  }
  write(description.slice(read));
  closeLink();
  return text.replace(/\u00a0/g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** What goes to Google for a description: when it says the same as the formatted one that was there, that one, with its formatting. */
export const googleDescription = (text: string, ...formattedOnes: (string | undefined)[]) =>
  formattedOnes.find(original => original !== undefined && plainDescription(original) === text) ?? text;
