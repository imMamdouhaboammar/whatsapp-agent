import { logEvent } from '../observability/safe-log';

export interface MessageSplitterOptions {
  minLengthToSplit?: number;
  charsPerSecond?: number;
  minBubbleDelayMs?: number;
  maxBubbleDelayMs?: number;
}

const MAX_BUBBLES = 3;
const MERGE_LIMIT = 140;
const BUBBLE_MARKER = '|||';

/** A half-open [start, end) range of the trimmed reply. */
interface Span { start: number; end: number }

/**
 * #328: whitespace and the ||| marker are the only things a split may change.
 * Comparing with this form proves no character was added, dropped or reordered.
 */
export function normalizeForSplitCheck(text: string): string {
  return text.split(BUBBLE_MARKER).join('').replace(/\s+/g, '');
}

/**
 * #328: last line of defence before bubbles reach the send ledger. If the bubbles do not
 * hold exactly the reply's text, the reply goes out as one bubble and the mismatch is logged.
 */
export function enforceSplitInvariant(input: string, bubbles: string[]): string[] {
  if (normalizeForSplitCheck(bubbles.join('')) === normalizeForSplitCheck(input)) return bubbles;
  logEvent('warn', 'splitter_invariant_failed', { chars: input.length, bubbles: bubbles.length });
  const whole = input.trim().split(BUBBLE_MARKER).map((part) => part.trim()).filter(Boolean).join('\n');
  return whole ? [whole] : [];
}

const LIST_LINE = /^\s*(?:[-•*]|\d+[.)])\s/;

/**
 * Sentence ends inside one line: `؟ ? !` or a single `.` followed by whitespace.
 * Ellipses (`..`, `...`, `…`) and one-letter abbreviations (`د.`) are not sentence ends.
 * Decimals, times, versions and URLs have no whitespace after the dot, so they never match.
 */
function sentenceEnds(line: string, offset: number): number[] {
  const ends: number[] = [];
  const terminator = /[.؟?!…]+(?=\s)/g;
  for (const match of line.matchAll(terminator)) {
    const run = match[0];
    const at = match.index;
    if (run.includes('…') || run.includes('..')) continue;
    if (run === '.' && /(?:^|\s)\S$/u.test(line.slice(0, at))) continue;
    ends.push(offset + at + run.length);
  }
  return ends;
}

/** Splits the trimmed reply into ordered spans: list blocks stay whole, other lines split at sentence ends. */
function segmentSpans(text: string): Span[] {
  const spans: Span[] = [];
  let lineStart = 0;
  let listStart = -1;
  let introStart = -1;
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const start = lineStart;
    const end = start + line.length;
    lineStart = end + 1;
    if (!line.trim()) return;
    if (LIST_LINE.test(line)) {
      if (listStart < 0) listStart = introStart >= 0 ? introStart : start;
      introStart = -1;
      const nextIsList = LIST_LINE.test(lines[index + 1] ?? '');
      if (!nextIsList) {
        spans.push({ start: listStart, end });
        listStart = -1;
      }
      return;
    }
    // A line that introduces a list ("الباقات عندنا:") stays with the list below it.
    if (line.trimEnd().endsWith(':') && LIST_LINE.test(lines[index + 1] ?? '')) {
      introStart = start;
      return;
    }
    let from = start;
    for (const cut of sentenceEnds(line, start)) {
      spans.push({ start: from, end: cut });
      from = cut;
    }
    spans.push({ start: from, end });
  });
  return spans.filter((span) => text.slice(span.start, span.end).trim());
}

/** Merges neighbouring spans up to the bubble size, then caps the count. Merging slices the original text. */
function groupSpans(text: string, spans: Span[]): string[] {
  const groups: Span[] = [];
  for (const span of spans) {
    const last = groups.at(-1);
    const lastLength = last ? text.slice(last.start, last.end).trim().length : 0;
    const spanLength = text.slice(span.start, span.end).trim().length;
    if (last && lastLength + spanLength + 1 <= MERGE_LIMIT) last.end = span.end;
    else groups.push({ ...span });
  }
  if (groups.length > MAX_BUBBLES) {
    const tail = groups.slice(MAX_BUBBLES - 1);
    groups.splice(MAX_BUBBLES - 1, tail.length, { start: tail[0]?.start ?? 0, end: tail.at(-1)?.end ?? text.length });
  }
  return groups.map((group) => text.slice(group.start, group.end).trim()).filter(Boolean);
}

/** Caps a list of parts at three bubbles, keeping line breaks between the parts that are joined. */
function capParts(parts: string[], joiner: string): string[] {
  if (parts.length <= MAX_BUBBLES) return parts;
  return [...parts.slice(0, MAX_BUBBLES - 1), parts.slice(MAX_BUBBLES - 1).join(joiner)];
}

export class MessageSplitter {
  private minLengthToSplit: number;
  private charsPerSecond: number;
  private minBubbleDelayMs: number;
  private maxBubbleDelayMs: number;

  constructor(options: MessageSplitterOptions = {}) {
    this.minLengthToSplit = options.minLengthToSplit ?? 75;
    this.charsPerSecond = options.charsPerSecond ?? 28;
    this.minBubbleDelayMs = options.minBubbleDelayMs ?? 1000;
    this.maxBubbleDelayMs = options.maxBubbleDelayMs ?? 4000;
  }

  /**
   * Splits a model reply into 1 to 3 conversational bubbles. Boundaries are found as
   * positions and the bubbles are slices of the reply, so only whitespace at a boundary
   * (and the ||| marker) can change.
   */
  split(text: string): string[] {
    return enforceSplitInvariant(text, this.splitParts(text));
  }

  private splitParts(text: string): string[] {
    const trimmed = text.trim();
    if (!trimmed) return [];

    if (trimmed.includes(BUBBLE_MARKER)) {
      const parts = trimmed.split(BUBBLE_MARKER).map((part) => part.trim()).filter(Boolean);
      if (parts.length > 0) return capParts(parts, '\n');
    }

    if (trimmed.length < this.minLengthToSplit) return [trimmed];

    const paragraphs = trimmed.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
    if (paragraphs.length > 1) return capParts(paragraphs, '\n\n');

    return groupSpans(trimmed, segmentSpans(trimmed));
  }

  /**
   * Computes human typing delay in milliseconds for an individual bubble
   */
  calculateDelay(bubbleText: string, isFirstBubble = true): number {
    const chars = bubbleText.trim().length;
    const baseTime = (chars / this.charsPerSecond) * 1000;
    // First bubble includes reading/cognitive time, subsequent bubbles have typing cadence
    const pause = isFirstBubble ? Math.random() * 800 + 700 : Math.random() * 500 + 400;
    const total = Math.round(baseTime + pause);
    return Math.min(Math.max(total, this.minBubbleDelayMs), this.maxBubbleDelayMs);
  }
}
