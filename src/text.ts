import { createHash } from 'node:crypto';

/** Version of the passage segmenter; changing it reinterprets old passages. */
export const SEGMENTER_VERSION = 'PASSAGE-v1';
export const TEXT_NORMALIZATION_VERSION = 'TEXT-v1';

/** NFC, CRLF -> LF, per-line trailing whitespace stripped (06 §4.1). */
export function normalizeText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
}

export function textHash(text: string): string {
  return createHash('sha256').update(normalizeText(text), 'utf8').digest('hex');
}

export interface PassageLocator {
  charStart: number;
  charEnd: number;
  page?: number;
  section?: string;
}

export interface Passage {
  passageId: string;
  text: string;
  ordinal: number;
  locator: PassageLocator;
}

/**
 * Deterministic paragraph segmentation over normalized text. Adjacent
 * paragraphs are merged up to maxChars; offsets always refer to the
 * normalized text, so any evidence quote can be located verbatim.
 */
export function segmentPassages(text: string, options: { maxChars?: number } = {}): Passage[] {
  const normalized = normalizeText(text);
  const maxChars = options.maxChars ?? 2000;
  const blocks: { start: number; end: number }[] = [];
  for (const match of normalized.matchAll(/[^\n]+(?:\n(?!\n)[^\n]+)*/g)) {
    blocks.push({ start: match.index!, end: match.index! + match[0].length });
  }
  const passages: Passage[] = [];
  let current: { start: number; end: number } | null = null;
  const flush = () => {
    if (!current) return;
    const ordinal = passages.length;
    passages.push({
      passageId: `${SEGMENTER_VERSION}:${ordinal}:${current.start}`,
      text: normalized.slice(current.start, current.end),
      ordinal,
      locator: { charStart: current.start, charEnd: current.end },
    });
    current = null;
  };
  for (const block of blocks) {
    if (!current) current = { ...block };
    else if (block.end - current.start <= maxChars) current.end = block.end;
    else { flush(); current = { ...block }; }
    if (current.end - current.start >= maxChars) flush();
  }
  flush();
  return passages;
}

/** Resolves a quote to exactly one passage, or returns null. */
export function locateQuote(passages: Passage[], quote: string): Passage | null {
  const needle = normalizeText(quote);
  const matches = passages.filter((p) => p.text.includes(needle));
  return matches.length === 1 ? matches[0] ?? null : null;
}
