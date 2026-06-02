import { load, type CheerioAPI } from "cheerio";
import type { AnyNode, Element, Text } from "domhandler";

import { THEME } from "./theme.js";

export interface RichTextRun {
  text: string;
  options?: Record<string, unknown>;
}

export interface RichTextStyle {
  color?: string;
  bold?: boolean;
  fontFace?: string;
  breakLine?: boolean;
  baseline?: "superscript" | "subscript";
}

const accentSelectors = new Set(["accent-text"]);

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ");
}

function mergeStyle(parent: RichTextStyle, element: Element): RichTextStyle {
  const classes = new Set((element.attribs.class ?? "").split(/\s+/).filter(Boolean));
  const style = element.attribs.style ?? "";
  const tag = element.tagName.toLowerCase();
  const next: RichTextStyle = { ...parent };

  if ([...classes].some((className) => accentSelectors.has(className))) {
    next.color = THEME.colors.accent;
    next.bold = true;
  }
  if (/var\(--accent-color\)|#c0392b|#b91c1c/i.test(style)) {
    next.color = THEME.colors.accent;
  }
  if (/var\(--primary-accent\)|#1d4ed8/i.test(style)) {
    next.color = THEME.colors.primaryAccent;
  }
  if (/#ffd166/i.test(style)) {
    next.color = THEME.colors.yellowAccent;
  }
  if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style) || tag === "strong" || tag === "b") {
    next.bold = true;
  }
  if (tag === "sup") {
    next.baseline = "superscript";
  }
  if (tag === "sub") {
    next.baseline = "subscript";
  }
  if (classes.has("math")) {
    next.fontFace = THEME.fonts.math;
  }

  return next;
}

function styleOptions(style: RichTextStyle): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  if (style.color) {
    options.color = style.color;
  }
  if (style.bold) {
    options.bold = true;
  }
  if (style.fontFace) {
    options.fontFace = style.fontFace;
  }
  if (style.breakLine) {
    options.breakLine = true;
  }
  if (style.baseline) {
    options.vertAlign = style.baseline;
  }
  return options;
}

function appendRun(runs: RichTextRun[], text: string, style: RichTextStyle): void {
  if (!text) {
    return;
  }

  const options = styleOptions(style);
  const last = runs[runs.length - 1];
  if (
    last &&
    JSON.stringify(last.options ?? {}) === JSON.stringify(options) &&
    !style.breakLine
  ) {
    last.text += text;
    return;
  }

  const run: RichTextRun = { text };
  if (Object.keys(options).length > 0) {
    run.options = options;
  }
  runs.push(run);
}

function visitNode($: CheerioAPI, node: AnyNode, runs: RichTextRun[], style: RichTextStyle): void {
  if (node.type === "text") {
    appendRun(runs, normalizeText((node as Text).data), style);
    return;
  }

  if (node.type !== "tag") {
    return;
  }

  const element = node as Element;
  if (element.tagName.toLowerCase() === "br") {
    appendRun(runs, "\n", { ...style, breakLine: true });
    return;
  }

  const nextStyle = mergeStyle(style, element);
  for (const child of element.children) {
    visitNode($, child, runs, nextStyle);
  }
}

export function htmlToRichTextRuns(html: string, baseStyle: RichTextStyle = {}): RichTextRun[] {
  const $ = load(`<root>${html}</root>`, { xmlMode: false });
  const root = $("root").get(0);
  const runs: RichTextRun[] = [];

  if (!root) {
    return [];
  }

  for (const child of root.children) {
    visitNode($, child, runs, baseStyle);
  }

  return compactRuns(runs);
}

export function accentPhraseRuns(text: string, phrases: string[], accentColor: string = THEME.colors.accent): RichTextRun[] {
  const activePhrases = phrases.filter(Boolean).sort((a, b) => b.length - a.length);
  if (activePhrases.length === 0) {
    return [{ text }];
  }

  const runs: RichTextRun[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    const matches = activePhrases
      .map((phrase) => ({ phrase, index: remaining.indexOf(phrase) }))
      .filter((match) => match.index >= 0)
      .sort((a, b) => a.index - b.index || b.phrase.length - a.phrase.length);

    const match = matches[0];
    if (!match) {
      runs.push({ text: remaining });
      break;
    }

    if (match.index > 0) {
      runs.push({ text: remaining.slice(0, match.index) });
    }
    runs.push({
      text: match.phrase,
      options: {
        color: accentColor,
        bold: true
      }
    });
    remaining = remaining.slice(match.index + match.phrase.length);
  }

  return compactRuns(runs);
}

export function compactRuns(runs: RichTextRun[]): RichTextRun[] {
  const compacted: RichTextRun[] = [];
  for (const run of runs) {
    if (!run.text) {
      continue;
    }
    const last = compacted[compacted.length - 1];
    if (last && JSON.stringify(last.options ?? {}) === JSON.stringify(run.options ?? {})) {
      last.text += run.text;
    } else {
      compacted.push({ ...run });
    }
  }
  return compacted;
}
