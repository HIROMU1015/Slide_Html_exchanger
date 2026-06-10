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

export interface RichTextOptions {
  convertInlineEquations?: boolean;
}

const accentSelectors = new Set(["accent-text"]);
export const inlineEquationMarkerPrefix = "__INLINE_EQ_";

let inlineEquationMarkerIndex = 0;

function inlineEquationMarker(equationId: string): string {
  inlineEquationMarkerIndex += 1;
  return `${inlineEquationMarkerPrefix}${equationId}_${String(inlineEquationMarkerIndex).padStart(4, "0")}__`;
}

function isInlineEquationMarker(value: string): boolean {
  return value.startsWith(inlineEquationMarkerPrefix);
}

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
  if (style.baseline === "superscript") {
    options.superscript = true;
  }
  if (style.baseline === "subscript") {
    options.subscript = true;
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
    !style.breakLine &&
    !isInlineEquationMarker(text) &&
    !isInlineEquationMarker(last.text)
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

function appendBreak(runs: RichTextRun[]): void {
  const last = runs[runs.length - 1];
  if (!last || !last.text.endsWith("\n")) {
    runs.push({ text: "\n", options: { breakLine: true } });
  }
}

function visitNode($: CheerioAPI, node: AnyNode, runs: RichTextRun[], style: RichTextStyle, options: RichTextOptions): void {
  if (node.type === "text") {
    appendRun(runs, normalizeText((node as Text).data), style);
    return;
  }

  if (node.type !== "tag") {
    return;
  }

  const element = node as Element;
  const tag = element.tagName.toLowerCase();
  if (tag === "br") {
    appendRun(runs, "\n", { ...style, breakLine: true });
    return;
  }

  const classes = new Set((element.attribs.class ?? "").split(/\s+/).filter(Boolean));
  if (classes.has("inline-equation")) {
    const equationId = element.attribs["data-equation-id"]?.trim();
    if (equationId && options.convertInlineEquations !== false) {
      appendRun(runs, inlineEquationMarker(equationId), {
        ...style,
        fontFace: THEME.fonts.math
      });
      return;
    }
    for (const child of element.children) {
      visitNode($, child, runs, { ...style, fontFace: THEME.fonts.math }, options);
    }
    return;
  }

  const nextStyle = mergeStyle(style, element);
  if (tag === "li") {
    appendRun(runs, "• ", nextStyle);
  }
  for (const child of element.children) {
    visitNode($, child, runs, nextStyle, options);
  }
  if (tag === "p" || tag === "li") {
    appendBreak(runs);
  }
}

export function htmlToRichTextRuns(html: string, baseStyle: RichTextStyle = {}, options: RichTextOptions = {}): RichTextRun[] {
  const $ = load(`<root>${html}</root>`, { xmlMode: false });
  const root = $("root").get(0);
  const runs: RichTextRun[] = [];

  if (!root) {
    return [];
  }

  for (const child of root.children) {
    visitNode($, child, runs, baseStyle, options);
  }

  const compacted = compactRuns(runs);
  while (compacted.length > 0) {
    const last = compacted[compacted.length - 1];
    if (!last) {
      break;
    }
    last.text = last.text.replace(/\n+$/g, "");
    if (last.text) {
      break;
    }
    compacted.pop();
  }
  return compacted;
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
    if (
      last &&
      JSON.stringify(last.options ?? {}) === JSON.stringify(run.options ?? {}) &&
      !isInlineEquationMarker(last.text) &&
      !isInlineEquationMarker(run.text)
    ) {
      last.text += run.text;
    } else {
      compacted.push({ ...run });
    }
  }
  return compacted;
}
