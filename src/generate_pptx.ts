import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { load } from "cheerio";

import { currentChapterPaths } from "./chapter_paths.js";
import {
  colors,
  fonts,
  pxToInX,
  pxToInY,
  regions,
  slideCanvas,
  titleRule,
  typography,
  type Box
} from "./layout_rules.js";
import { applyNativeEquationsToPptx, nativeEquationObjectName } from "./office_math.js";
import { accentPhraseRuns, htmlToRichTextRuns, type RichTextOptions, type RichTextRun, type RichTextStyle } from "./rich_text.js";
import {
  templateForCard,
  templateForEquation,
  templateForKeyLine,
  templateForNote,
  templateForToc,
  type PanelTemplate
} from "./shape_templates.js";
import type {
  Slide,
  SlideCardStructure,
  SlideComparisonStructure,
  SlideData,
  SlideElementLayout,
  SlideFlowStructure
} from "./types.js";

type PptxTextRun = {
  text: string;
  options?: Record<string, unknown>;
};

type PptxSlide = {
  addShape(shapeName: string, options?: Record<string, unknown>): PptxSlide;
  addText(text: string | PptxTextRun[], options?: Record<string, unknown>): PptxSlide;
  addNotes(notes: string): PptxSlide;
};

type PptxPresentation = {
  layout: string;
  author: string;
  company: string;
  subject: string;
  theme: Record<string, unknown>;
  title: string;
  addSlide(): PptxSlide;
  writeFile(props: { fileName: string; compression?: boolean }): Promise<string>;
};

type PptxConstructor = new () => PptxPresentation;

interface GenerationOptions {
  slideDataPath?: string;
  outputPath?: string;
  reportPath?: string;
  slideBackgroundColor?: string;
}

interface GenerationResult {
  outputPath: string;
  slideCount: number;
  fileSizeBytes: number;
  slideBackgroundColor: string;
  warnings: string[];
  nativeEquationExpectedCount: number;
  nativeEquationMarkerCount: number;
  nativeEquationCount: number;
  inlineNativeEquationExpectedCount: number;
  inlineNativeEquationMarkerCount: number;
  inlineNativeEquationCount: number;
  inlineNativeEquationMarkersLeft: number;
  nativeEquationXmlCount: number;
  nativeEquationRegistryPath?: string;
}

interface TextBoxOptions {
  fontSize?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
  fontFace?: string;
  margin?: number;
  fit?: "shrink" | "resize";
  breakLine?: boolean;
  rotate?: number;
  lineSpacingMultiple?: number | false;
  objectName?: string;
}

interface CardOptions {
  fill?: string;
  line?: string;
  lineWidth?: number;
  color?: string;
  headerColor?: string;
  headerSize?: number;
  bodySize?: number;
  accent?: boolean;
  leftBarColor?: string;
  leftBarWidth?: number;
  leftBarInsetY?: number;
  leftBarStyle?: "layered" | "rule";
  topBarColor?: string;
  topBarHeight?: number;
  topBarInsetX?: number;
  rectRadius?: number;
  shadow?: boolean;
}

type BodyBlock = Slide["body"][number];
type EquationInput = string | { text: string; html?: string; equationId?: string };

interface NestedEquationPanel {
  text: string;
  html?: string;
  equationId?: string;
  labelText?: string;
  labelHtml?: string;
}

interface DenseDerivationLine {
  text: string;
  html: string;
  kind: "label" | "formula";
}

interface TocItem {
  number: string;
  title: string;
  subtitle: string;
  subtitleHtml?: string;
  active?: boolean;
}

interface RenderOptions {
  backgroundColor: string;
}

const outputPptxPath = "output/deck.pptx";
const fixReportPath = "output/fix_report.md";
const accentPhrases = [
  "基底状態エネルギー",
  "非Clifford操作",
  "1ステップのゲート数が増大",
  "固定目標精度での総コスト",
  "現実的なエネルギー目標誤差"
];
const primaryAccentPhrases = [
  "3. 回転ゲート列として実装",
  "Product formula",
  "Product Formula",
  "PF",
  "total gate count (F)",
  "RZ-rotation layer depth"
];

function normalizeText(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function layoutToBox(layout: SlideElementLayout): Box {
  return {
    x: pxToInX(layout.x),
    y: pxToInY(layout.y),
    w: pxToInX(layout.w),
    h: pxToInY(layout.h)
  };
}

function cssColorToPpt(value: string | undefined, fallback: string): string {
  if (!value || value === "transparent") {
    return fallback;
  }
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex?.[1]) {
    const raw = hex[1];
    return raw.length === 3
      ? raw.split("").map((part) => `${part}${part}`).join("").toUpperCase()
      : raw.toUpperCase();
  }
  const rgba = value.match(/rgba?\(([^)]+)\)/i);
  if (!rgba?.[1]) {
    return fallback;
  }
  const parts = rgba[1].split(",").map((part) => Number.parseFloat(part.trim()));
  const alpha = parts[3] ?? 1;
  if (alpha <= 0) {
    return fallback;
  }
  const [r = 0, g = 0, b = 0] = parts;
  return [r, g, b]
    .map((part) => Math.max(0, Math.min(255, Math.round(part))).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function normalizePptxHexColor(value: string | undefined, fallback: string): string {
  const raw = (value ?? fallback).trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return raw.split("").map((part) => `${part}${part}`).join("").toUpperCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) {
    return raw.toUpperCase();
  }
  throw new Error(`Invalid PPTX slide background color: ${value}. Use #RRGGBB or RRGGBB.`);
}

function resolveSlideBackgroundColor(options: GenerationOptions): string {
  return normalizePptxHexColor(
    options.slideBackgroundColor ?? process.env.PPTX_SLIDE_BACKGROUND,
    colors.background
  );
}

function fontSizeFromLayout(layout: SlideElementLayout | undefined, fallback: number): number {
  return layout?.fontSize ? layout.fontSize * 0.75 : fallback;
}

function bodySizedFontSize(value: number | undefined = typography.bodySize): number {
  return Math.max(typography.bodySize, value);
}

function measuredBox(block: BodyBlock | { layout?: SlideElementLayout } | undefined): Box | undefined {
  return block?.layout ? layoutToBox(block.layout) : undefined;
}

function measuredContainerBox(block: BodyBlock): Box | undefined {
  return block.layout?.container ? layoutToBox(block.layout.container) : undefined;
}

function hasMeasuredLayout(data: Slide): boolean {
  return data.body.some((block) => Boolean(block.layout));
}

async function loadPptxConstructor(): Promise<PptxConstructor> {
  const moduleValue = (await import("pptxgenjs")) as unknown as { default?: unknown };
  const constructorValue = moduleValue.default ?? moduleValue;
  return constructorValue as PptxConstructor;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function textOptions(options: TextBoxOptions = {}): Record<string, unknown> {
  const resolvedOptions: Record<string, unknown> = {
    fontFace: options.fontFace ?? fonts.sans,
    fontSize: options.fontSize ?? typography.bodySize,
    color: options.color ?? colors.text,
    bold: options.bold ?? false,
    italic: options.italic ?? false,
    align: options.align ?? "left",
    valign: options.valign ?? "top",
    margin: options.margin ?? 0.08,
    breakLine: options.breakLine ?? false,
    fit: options.fit ?? "shrink",
    rotate: options.rotate
  };
  if (options.objectName) {
    resolvedOptions.objectName = options.objectName;
  }
  if (options.lineSpacingMultiple !== false) {
    resolvedOptions.lineSpacingMultiple = options.lineSpacingMultiple ?? typography.lineSpacingMultiple;
  }
  return resolvedOptions;
}

function addBackground(slide: PptxSlide, backgroundColor: string = colors.background): void {
  slide.addShape("rect", {
    x: 0,
    y: 0,
    w: slideCanvas.widthInches,
    h: slideCanvas.heightInches,
    fill: { color: backgroundColor },
    line: { color: backgroundColor, transparency: 100 }
  });
}

function addTitle(slide: PptxSlide, slideData: Slide): void {
  const title = slideData.title ?? "";
  const titleOptions = {
    ...textOptions({
      fontSize: typography.titleSize,
      color: colors.primary,
      bold: true,
      margin: 0,
      lineSpacingMultiple: false
    }),
    ...regions.title
  };
  if (slideData.titleHtml) {
    slide.addText(richRunsFromHtmlOrText(slideData.titleHtml, title, {
      bold: true,
      color: colors.primary
    }) as PptxTextRun[], titleOptions);
    return;
  }

  slide.addText(title, titleOptions);
}

function addTitleRule(slide: PptxSlide, y: number = titleRule.y): void {
  slide.addShape("line", {
    x: titleRule.x,
    y: y + titleRule.shadow.offsetY,
    w: titleRule.w,
    h: titleRule.h,
    line: {
      color: titleRule.shadow.color,
      width: titleRule.shadow.widthPt,
      transparency: titleRule.shadow.transparency
    }
  });
  slide.addShape("line", {
    x: titleRule.x,
    y,
    w: titleRule.w,
    h: titleRule.h,
    line: {
      color: titleRule.color,
      width: titleRule.widthPt
    }
  });
}

function addBaseSlide(slide: PptxSlide, slideData: Slide, options: RenderOptions): void {
  addBackground(slide, options.backgroundColor);
  addTitle(slide, slideData);
  if (!slideData.lead?.text) {
    addTitleRule(slide);
  }
  slide.addNotes(
    [
      `source slide index: ${slideData.index}`,
      `data-chapter: ${slideData.chapter ?? ""}`,
      `data-slide: ${slideData.slide ?? ""}`,
      `layout: ${slideData.visualStructure.layoutTypes.join(", ")}`
    ].join("\n")
  );
}

function addLead(slide: PptxSlide, slideData: Slide): void {
  if (!slideData.lead?.text) {
    return;
  }

  const leadBlock = slideData.body.find((block) => isSlideLeadBlock(slideData, block));
  const measuredLeadBox = measuredBox(leadBlock);
  const leadBox = measuredLeadBox ?? {
    x: regions.body.x,
    y: regions.title.y + regions.title.h + 0.05,
    w: regions.body.w,
    h: 0.46
  };
  const leadColor = cssColorToPpt(leadBlock?.layout?.color, colors.primaryAccent);
  const leadHtml = leadBlock?.html ?? slideData.lead.html;
  addRichTextBox(slide, richRunsFromHtmlOrText(leadHtml, slideData.lead.text, {
    bold: true,
    color: leadColor
  }), leadBox, {
    fontSize: typography.leadSize,
    color: leadColor,
    bold: true,
    margin: 0,
    fit: "shrink"
  });
  addTitleRule(slide, measuredLeadBox ? leadBox.y + leadBox.h - 0.02 : leadBox.y + leadBox.h + 0.11);
}

function addTextBox(slide: PptxSlide, text: string, box: Box, options: TextBoxOptions = {}): void {
  slide.addText(text, {
    ...textOptions(options),
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h
  });
}

function addRichTextBox(slide: PptxSlide, runs: RichTextRun[], box: Box, options: TextBoxOptions = {}): void {
  slide.addText(runs as PptxTextRun[], {
    ...textOptions(options),
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h
  });
}

function richStyleOptions(style: RichTextStyle): Record<string, unknown> {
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

function richRunsFromHtmlOrText(
  html: string | undefined,
  text: string,
  baseStyle: RichTextStyle = {},
  richTextOptions: RichTextOptions = {}
): RichTextRun[] {
  if (html) {
    const runs = htmlToRichTextRuns(html, baseStyle, richTextOptions);
    if (runs.length > 0) {
      return runs;
    }
  }

  const run: RichTextRun = { text };
  const options = richStyleOptions(baseStyle);
  if (Object.keys(options).length > 0) {
    run.options = options;
  }
  return [run];
}

function panelShadowOptions(enabled: boolean | undefined): Record<string, unknown> {
  if (!enabled) {
    return {};
  }

  return {
    shadow: {
      type: "outer",
      color: "0F172A",
      opacity: 0.14,
      blur: 4,
      angle: 45,
      offset: 2
    }
  };
}

function addBox(slide: PptxSlide, box: Box, options: CardOptions = {}): void {
  const rectRadius = options.rectRadius ?? 0.08;
  if (options.leftBarColor && options.leftBarStyle === "layered") {
    const revealWidth = options.leftBarWidth ?? 0.07;
    slide.addShape("roundRect", {
      x: box.x - revealWidth,
      y: box.y,
      w: box.w,
      h: box.h,
      rectRadius,
      fill: { color: options.leftBarColor },
      line: { color: options.leftBarColor, width: options.lineWidth ?? 1 },
      ...panelShadowOptions(options.shadow)
    });
    slide.addShape("roundRect", {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      rectRadius,
      fill: { color: options.fill ?? colors.card },
      line: {
        color: options.line ?? colors.border,
        width: options.lineWidth ?? 1
      }
    });
  } else {
    slide.addShape("roundRect", {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      rectRadius,
      fill: { color: options.fill ?? colors.card },
      line: {
        color: options.line ?? colors.border,
        width: options.lineWidth ?? 1
      },
      ...panelShadowOptions(options.shadow)
    });
    if (options.leftBarColor) {
      const leftBarInsetY = options.leftBarInsetY ?? 0.08;
      slide.addShape("rect", {
        x: box.x,
        y: box.y + leftBarInsetY,
        w: options.leftBarWidth ?? 0.07,
        h: Math.max(0, box.h - leftBarInsetY * 2),
        fill: { color: options.leftBarColor },
        line: { color: options.leftBarColor, transparency: 100 }
      });
    }
  }
  if (options.topBarColor) {
    const topBarInsetX = options.topBarInsetX ?? 0.08;
    slide.addShape("rect", {
      x: box.x + topBarInsetX,
      y: box.y,
      w: Math.max(0, box.w - topBarInsetX * 2),
      h: options.topBarHeight ?? 0.07,
      fill: { color: options.topBarColor },
      line: { color: options.topBarColor, transparency: 100 }
    });
  }
}

function cardOptionsFromTemplate(template: PanelTemplate, overrides: CardOptions = {}): CardOptions {
  const options: CardOptions = {
    fill: template.fill,
    line: template.line,
    lineWidth: template.lineWidth,
    rectRadius: template.rectRadius
  };

  if (template.leftBarColor) {
    options.leftBarColor = template.leftBarColor;
  }
  if (template.leftBarWidth !== undefined) {
    options.leftBarWidth = template.leftBarWidth;
  }
  if (template.leftBarInsetY !== undefined) {
    options.leftBarInsetY = template.leftBarInsetY;
  }
  if (template.leftBarStyle) {
    options.leftBarStyle = template.leftBarStyle;
  }
  if (template.topBarColor) {
    options.topBarColor = template.topBarColor;
  }
  if (template.topBarHeight !== undefined) {
    options.topBarHeight = template.topBarHeight;
  }
  if (template.topBarInsetX !== undefined) {
    options.topBarInsetX = template.topBarInsetX;
  }
  if (template.headerColor) {
    options.headerColor = template.headerColor;
  }
  if (template.bodyColor) {
    options.color = template.bodyColor;
  }
  if (template.headerSize !== undefined) {
    options.headerSize = template.headerSize;
  }
  if (template.bodySize !== undefined) {
    options.bodySize = template.bodySize;
  }
  if (template.shadow !== undefined) {
    options.shadow = template.shadow;
  }

  return { ...options, ...overrides };
}

function addPanelText(slide: PptxSlide, text: string, box: Box, options: TextBoxOptions = {}): void {
  addTextBox(slide, text, box, {
    fontSize: typography.bodySize,
    color: colors.text,
    margin: 0.12,
    ...options
  });
}

function bulletText(items: string[]): string {
  return items.map((item) => `\u2022 ${item}`).join("\n");
}

function addBulletList(
  slide: PptxSlide,
  items: string[],
  box: Box,
  options: TextBoxOptions = {}
): void {
  addTextBox(slide, bulletText(items), box, {
    fontSize: typography.bodySize,
    color: colors.text,
    margin: 0.08,
    ...options
  });
}

function addRichBulletList(
  slide: PptxSlide,
  items: string[],
  box: Box,
  phrases: string[],
  options: TextBoxOptions = {},
  itemHtmls: string[] = []
): void {
  const runs: RichTextRun[] = [];
  items.forEach((item, index) => {
    runs.push({ text: "\u2022 " });
    const itemHtml = itemHtmls[index];
    runs.push(...(itemHtml ? richRunsFromHtmlOrText(itemHtml, item) : accentPhraseRuns(item, phrases)));
    if (index < items.length - 1) {
      runs.push({ text: "\n" });
    }
  });

  addRichTextBox(slide, runs, box, {
    fontSize: typography.bodySize,
    color: colors.text,
    margin: 0.08,
    ...options
  });
}

function unique(values: string[]): string[] {
  return [...new Set(values.map(normalizeText).filter(Boolean))];
}

function removeFirst(value: string, part: string | undefined): string {
  const text = normalizeText(value);
  const target = normalizeText(part);
  if (!target) {
    return text;
  }
  return normalizeText(text.replace(target, ""));
}

function cardBody(card: SlideCardStructure, equations: string[] = []): string {
  let text = normalizeText(card.text);
  text = removeFirst(text, card.number);
  text = removeFirst(text, card.header);
  for (const equation of equations) {
    text = removeFirst(text, equation);
  }
  for (const item of card.items) {
    text = removeFirst(text, item);
  }
  return normalizeText(text);
}

function textFromFragmentHtml(html: string | undefined): string {
  if (!html) {
    return "";
  }
  const $ = load(`<root>${html}</root>`);
  $("br").replaceWith("\n");
  return $("root").text()
    .split(/\r?\n/)
    .map((line) => normalizeText(line))
    .filter(Boolean)
    .join("\n");
}

function cardSubtitleHtml(card: SlideCardStructure): string | undefined {
  if (!card.html) {
    return undefined;
  }

  const $ = load(`<root>${card.html}</root>`);
  $("root").find(".number, .card-number, .card-title, .card-header").remove();
  return compactHtml($("root").html());
}

function normalizeTemplateId(value: string | undefined): string {
  return normalizeText(value).toLowerCase().replace(/[_\s]+/g, "-");
}

function isTocTemplate(data: Slide): boolean {
  const template = normalizeTemplateId(data.template);
  return ["toc", "toc-divider", "table-content", "table-of-contents", "contents"].includes(template);
}

function isTocDividerTemplate(data: Slide): boolean {
  return normalizeTemplateId(data.template) === "toc-divider";
}

function formattedTocNumber(index: number, value: string | undefined): string {
  const text = normalizeText(value);
  if (text) {
    return text;
  }
  return String(index + 1).padStart(2, "0");
}

function splitTocLine(text: string): { title: string; subtitle: string } {
  const normalized = normalizeText(text);
  const withoutNumber = normalized.replace(/^(\d{1,2}|[A-Za-z])[\.\s:：\-–]+/, "").trim();
  const parts = withoutNumber
    .split(/\s+[|／/]\s+|\s+-\s+|\s+–\s+|：|:/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return {
      title: parts[0] ?? withoutNumber,
      subtitle: parts.slice(1).join(" ")
    };
  }
  return { title: withoutNumber, subtitle: "" };
}

function tocItemsFromCards(data: Slide): TocItem[] {
  return data.visualStructure.cards.map((card, index) => {
    const fallback = splitTocLine(card.text);
    const subtitleHtml = cardSubtitleHtml(card);
    const subtitle = textFromFragmentHtml(subtitleHtml) || cardBody(card) || card.items.join(" / ") || fallback.subtitle;
    return {
      number: formattedTocNumber(index, card.number),
      title: normalizeText(card.header) || fallback.title || `Section ${index + 1}`,
      subtitle,
      ...(subtitleHtml ? { subtitleHtml } : {}),
      active: Boolean(card.active)
    };
  });
}

function tocItemsFromLists(data: Slide): TocItem[] {
  const listItems = data.body
    .filter((block) => block.role === "list" && block.items)
    .flatMap((block) => block.items ?? []);

  return listItems.map((item, index) => {
    const numberMatch = normalizeText(item).match(/^(\d{1,2}|[A-Za-z])[\.\s:：\-–]+/);
    const split = splitTocLine(item);
    return {
      number: formattedTocNumber(index, numberMatch?.[1]),
      title: split.title || `Section ${index + 1}`,
      subtitle: split.subtitle
    };
  });
}

function tocItems(data: Slide): TocItem[] {
  const cardItems = tocItemsFromCards(data);
  if (cardItems.length > 0) {
    return cardItems;
  }
  return tocItemsFromLists(data);
}

function compactHtml(value: string | null | undefined): string | undefined {
  const compacted = (value ?? "").replace(/\s+/g, " ").trim();
  return compacted || undefined;
}

function nestedEquationPanelsFromHtml(html: string | undefined): NestedEquationPanel[] {
  if (!html || !html.includes("equation-box")) {
    return [];
  }

  const $ = load(`<root>${html}</root>`);
  const panels: NestedEquationPanel[] = [];
  const pendingLabelHtml: string[] = [];

  const flushLabel = (): { labelText?: string; labelHtml?: string } => {
    const labelHtml = compactHtml(pendingLabelHtml.join(" "));
    pendingLabelHtml.length = 0;
    if (!labelHtml) {
      return {};
    }

    const labelText = normalizeText(load(`<root>${labelHtml}</root>`)("root").text());
    return labelText ? { labelText, labelHtml } : {};
  };

  $("root").contents().each((_, node) => {
    const selection = $(node);
    if (selection.hasClass("equation-box")) {
      const text = normalizeText(selection.text());
      if (!text) {
        return;
      }
      const panel: NestedEquationPanel = { text, ...flushLabel() };
      const equationHtml = compactHtml(selection.html());
      if (equationHtml) {
        panel.html = equationHtml;
      }
      const equationId = selection.attr("data-equation-id")?.trim();
      if (equationId) {
        panel.equationId = equationId;
      }
      panels.push(panel);
      return;
    }

    const nodeHtml = node.type === "text" ? node.data : $.html(node);
    if (compactHtml(nodeHtml)) {
      pendingLabelHtml.push(nodeHtml);
    }
  });

  if (panels.length > 0) {
    return panels;
  }

  return $("root").find(".equation-box").toArray()
    .map((element) => {
      const equation = $(element);
      const text = normalizeText(equation.text());
      if (!text) {
        return undefined;
      }
      const panel: NestedEquationPanel = { text };
      const equationHtml = compactHtml(equation.html());
      if (equationHtml) {
        panel.html = equationHtml;
      }
      const equationId = equation.attr("data-equation-id")?.trim();
      if (equationId) {
        panel.equationId = equationId;
      }
      return panel;
    })
    .filter((panel): panel is NestedEquationPanel => Boolean(panel));
}

function shouldKeepInlineEquationsAsText(block: BodyBlock): boolean {
  return Boolean(
    block.html?.includes("inline-equation") &&
    (
      block.html.includes("ui_derivative_definition") ||
      block.html.includes("schrodinger_equation_for_u")
    )
  );
}

function denseDerivationLinesFromHtml(html: string | undefined): DenseDerivationLine[] {
  if (!html) {
    return [];
  }

  const $ = load(`<root>${html}</root>`);
  const lines: DenseDerivationLine[] = [];
  const pushLine = (lineHtml: string): void => {
    const compacted = compactHtml(lineHtml);
    if (!compacted) {
      return;
    }

    const text = normalizeText(load(`<root>${compacted}</root>`)("root").text());
    if (!text) {
      return;
    }

    const hasFormulaMarkup = /inline-equation|<sub\b|<sup\b|=|\+|-|\/dt/i.test(compacted);
    lines.push({
      text,
      html: compacted,
      kind: hasFormulaMarkup ? "formula" : "label"
    });
  };

  $("root").find("p").each((_, paragraph) => {
    let current = "";
    $(paragraph).contents().each((__, node) => {
      const nodeName = "tagName" in node ? node.tagName?.toLowerCase() : undefined;
      if (nodeName === "br") {
        pushLine(current);
        current = "";
        return;
      }
      current += node.type === "text" ? node.data : $.html(node);
    });
    pushLine(current);
  });

  return lines;
}

function cardBodyHtml(card: SlideCardStructure): string | undefined {
  if (!card.html) {
    return undefined;
  }

  const $ = load(`<root>${card.html}</root>`);
  $("root").find(".card-title").remove();
  $("root").find(".equation-box").remove();
  return compactHtml($("root").html());
}

function textBlockBodyHtmlWithoutEquationBoxes(block: BodyBlock): string | undefined {
  if (!block.html) {
    return undefined;
  }

  const $ = load(`<root>${block.html}</root>`);
  $("root").find(".equation-box").remove();
  return compactHtml($("root").html());
}

function cardIntroHtml(card: SlideCardStructure): string | undefined {
  if (!card.html) {
    return undefined;
  }

  const $ = load(`<root>${card.html}</root>`);
  $("root").find(".card-title").remove();
  $("root").find(".equation-box").remove();
  $("root").find("ul, ol").remove();
  return compactHtml($("root").html());
}

function richRunsForCardIntro(card: SlideCardStructure, fallbackText: string): RichTextRun[] {
  const html = cardIntroHtml(card);
  if (html) {
    const runs = htmlToRichTextRuns(html);
    if (runs.length > 0) {
      return runs;
    }
  }
  return accentPhraseRuns(fallbackText, accentPhrases);
}

function richRunsForCardBody(card: SlideCardStructure, fallbackText: string): RichTextRun[] {
  const html = cardBodyHtml(card);
  if (html) {
    const runs = htmlToRichTextRuns(html);
    if (runs.length > 0) {
      return runs;
    }
  }
  return accentPhraseRuns(fallbackText, accentPhrases);
}

function columnSubtitle(column: SlideComparisonStructure["columns"][number]): string {
  let text = removeFirst(column.text, column.header);
  for (const item of column.items) {
    text = removeFirst(text, item);
  }
  return normalizeText(text);
}

function equationText(equation: { text: string; html?: string }): string {
  let value = equation.html ?? equation.text;
  value = value.replace(/&nbsp;/g, " ");
  value = value.replace(/&rArr;/g, "⇒");
  value = value.replace(/&asymp;/g, "≈");
  value = value.replace(/&Sigma;/g, "Σ");
  value = value.replace(/&Pi;/g, "Π");
  value = value.replace(/&psi;/g, "ψ");
  value = value.replace(/&rang;/g, "⟩");
  value = value.replace(/<br\s*\/?>/gi, "\n");
  value = value.replace(/<sub>(.*?)<\/sub>/g, "_$1");
  value = value.replace(/<sup>(.*?)<\/sup>/g, "^{$1}");
  value = value.replace(/<[^>]+>/g, " ");
  value = value.replace(/[ \t\f\v]+/g, " ");
  value = value.replace(/ *\n */g, "\n");
  value = value.replace(/\n{2,}/g, "\n");
  return value.trim();
}

function equationInput(equation: { text: string; html?: string; equationId?: string }): EquationInput {
  const input: Exclude<EquationInput, string> = { text: equation.text };
  if (equation.html) {
    input.html = equation.html;
  }
  if (equation.equationId) {
    input.equationId = equation.equationId;
  }
  return input;
}

function addEquation(slide: PptxSlide, equation: EquationInput, box: Box, fontSize: number = typography.equationSize): void {
  const template = templateForEquation();
  const panelOptions = cardOptionsFromTemplate(template);
  const text = typeof equation === "string" ? equation : equationText(equation);
  const objectName = typeof equation === "string" ? undefined : nativeEquationObjectName(equation.equationId);
  addBox(slide, box, panelOptions);
  if (typeof equation !== "string" && equation.html) {
    const equationOptions: TextBoxOptions = {
      fontFace: fonts.serif,
      fontSize,
      color: template.bodyColor ?? colors.primary,
      bold: true,
      align: "center",
      valign: "middle",
      margin: 0.1,
      fit: "shrink",
      lineSpacingMultiple: false
    };
    if (objectName) {
      equationOptions.objectName = objectName;
    }
    addRichTextBox(slide, richRunsFromHtmlOrText(equation.html, text, {
      bold: true,
      fontFace: fonts.serif
    }), box, equationOptions);
    return;
  }

  const equationOptions: TextBoxOptions = {
    fontFace: fonts.serif,
    fontSize,
    color: template.bodyColor ?? colors.primary,
    bold: true,
    align: "center",
    valign: "middle",
    margin: 0.1,
    lineSpacingMultiple: false
  };
  if (objectName) {
    equationOptions.objectName = objectName;
  }
  addTextBox(slide, text, box, equationOptions);
}

function estimateNestedLabelHeight(panel: NestedEquationPanel, boxW: number): number {
  if (!panel.labelText) {
    return 0;
  }

  const labelHtml = panel.labelHtml ?? "";
  const paragraphCount = (labelHtml.match(/<p\b/gi) ?? []).length;
  const breakCount = (labelHtml.match(/<br\b/gi) ?? []).length;
  const charsPerLine = Math.max(22, Math.floor(boxW * 4.4));
  const wrappedLines = Math.max(1, Math.ceil(normalizeText(panel.labelText).length / charsPerLine));
  const estimatedLines = Math.max(1, wrappedLines + Math.max(0, paragraphCount - 1) + breakCount);
  return Math.min(1.78, Math.max(0.34, estimatedLines * 0.31 + paragraphCount * 0.08));
}

function addNestedEquationPanels(slide: PptxSlide, panels: NestedEquationPanel[], box: Box, fontSize: number): void {
  if (panels.length === 0) {
    return;
  }

  const labelHeights = panels.map((panel) => estimateNestedLabelHeight(panel, box.w));
  const labelGap = 0.07;
  const gap = panels.length > 1 ? 0.12 : 0;
  const totalLabelH = labelHeights.reduce((sum, height) => sum + height + (height > 0 ? labelGap : 0), 0);
  const availableH = Math.max(0.42, box.h - totalLabelH - gap * (panels.length - 1));
  const panelH = panels.length > 1
    ? Math.min(0.68, Math.max(0.44, availableH / panels.length))
    : Math.min(0.78, Math.max(0.52, availableH));

  let y = box.y;
  panels.forEach((panel, index) => {
    const labelH = labelHeights[index] ?? 0;
    if (panel.labelText && labelH > 0) {
      addRichTextBox(slide, richRunsFromHtmlOrText(panel.labelHtml, panel.labelText, {}, { convertInlineEquations: false }), {
        x: box.x,
        y,
        w: box.w,
        h: labelH
      }, {
        fontSize: typography.bodySize,
        color: colors.text,
        margin: 0,
        fit: "shrink",
        lineSpacingMultiple: false
      });
      y += labelH + labelGap;
    }

    addEquation(
      slide,
      panel.html || panel.equationId ? equationInput(panel) : panel.text,
      { x: box.x, y, w: box.w, h: panelH },
      fontSize
    );
    y += panelH + (index < panels.length - 1 ? gap : 0);
  });
}

function addCard(
  slide: PptxSlide,
  card: SlideCardStructure,
  box: Box,
  options: CardOptions = {}
): void {
  const resolvedOptions = cardOptionsFromTemplate(templateForCard(card), options);
  const boxOptions: CardOptions = {
    fill: resolvedOptions.fill ?? colors.card,
    line: resolvedOptions.line ?? colors.border,
    lineWidth: resolvedOptions.lineWidth ?? 1.1
  };
  if (resolvedOptions.shadow !== undefined) {
    boxOptions.shadow = resolvedOptions.shadow;
  }
  if (resolvedOptions.rectRadius !== undefined) {
    boxOptions.rectRadius = resolvedOptions.rectRadius;
  }
  if (resolvedOptions.leftBarColor) {
    boxOptions.leftBarColor = resolvedOptions.leftBarColor;
  }
  if (resolvedOptions.leftBarWidth !== undefined) {
    boxOptions.leftBarWidth = resolvedOptions.leftBarWidth;
  }
  if (resolvedOptions.leftBarInsetY !== undefined) {
    boxOptions.leftBarInsetY = resolvedOptions.leftBarInsetY;
  }
  if (resolvedOptions.leftBarStyle) {
    boxOptions.leftBarStyle = resolvedOptions.leftBarStyle;
  }
  if (resolvedOptions.topBarColor) {
    boxOptions.topBarColor = resolvedOptions.topBarColor;
  }
  if (resolvedOptions.topBarHeight !== undefined) {
    boxOptions.topBarHeight = resolvedOptions.topBarHeight;
  }
  if (resolvedOptions.topBarInsetX !== undefined) {
    boxOptions.topBarInsetX = resolvedOptions.topBarInsetX;
  }
  addBox(slide, box, boxOptions);

  const headerParts: string[] = [];
  if (card.number) {
    headerParts.push(card.number);
  }
  if (card.header) {
    headerParts.push(card.header);
  }
  const header = headerParts.join("  ");
  if (header) {
    const headerBox = { x: box.x + 0.28, y: box.y + 0.22, w: box.w - 0.56, h: 0.45 };
    const headerOptions: TextBoxOptions = {
      fontSize: resolvedOptions.headerSize ?? typography.cardHeaderSize,
      color: resolvedOptions.headerColor ?? colors.primary,
      bold: true,
      margin: 0,
      lineSpacingMultiple: false
    };
    if (card.headerHtml) {
      addRichTextBox(slide, richRunsFromHtmlOrText(card.headerHtml, header, {
        bold: true,
        color: resolvedOptions.headerColor ?? colors.primary
      }), headerBox, headerOptions);
    } else {
      addTextBox(slide, header, headerBox, headerOptions);
    }
  }

  const bodyY = header ? box.y + 0.9 : box.y + 0.28;
  const bodyH = box.h - (header ? 1.08 : 0.56);
  const nestedEquations = nestedEquationPanelsFromHtml(card.html);
  const body = cardBody(card, nestedEquations.map((equation) => equation.text));
  if (card.items.length > 0) {
    const introH = body ? Math.min(0.38, bodyH * 0.28) : 0;
    if (body) {
      addRichTextBox(slide, richRunsForCardIntro(card, body), { x: box.x + 0.3, y: bodyY, w: box.w - 0.6, h: introH }, {
        fontSize: resolvedOptions.bodySize ?? typography.cardBodySize,
        color: resolvedOptions.color ?? colors.text,
        margin: 0.04,
        fit: "shrink"
      });
    }
    addRichBulletList(slide, card.items, {
      x: box.x + 0.3,
      y: bodyY + introH + (body ? 0.08 : 0),
      w: box.w - 0.6,
      h: Math.max(0.2, bodyH - introH - (body ? 0.08 : 0))
    }, accentPhrases, {
      fontSize: resolvedOptions.bodySize ?? typography.cardBodySize,
      color: resolvedOptions.color ?? colors.text
    }, card.itemHtmls);
    return;
  }

  if (nestedEquations.length > 0) {
    const equationAreaH = Math.min(0.82 * nestedEquations.length, bodyH);
    addNestedEquationPanels(slide, nestedEquations, {
      x: box.x + 0.3,
      y: bodyY + 0.04,
      w: box.w - 0.6,
      h: equationAreaH
    }, Math.max(typography.equationSize, Math.min(26, (resolvedOptions.bodySize ?? typography.cardBodySize) + 6)));

    if (body) {
      addRichTextBox(slide, richRunsForCardBody(card, body), {
        x: box.x + 0.3,
        y: bodyY + equationAreaH + 0.18,
        w: box.w - 0.6,
        h: Math.max(0.2, bodyH - equationAreaH - 0.18)
      }, {
        fontSize: resolvedOptions.bodySize ?? typography.cardBodySize,
        color: resolvedOptions.color ?? colors.text,
        margin: 0.08,
        fit: "shrink"
      });
    }
    return;
  }

  if (body) {
    addRichTextBox(slide, richRunsForCardBody(card, body), { x: box.x + 0.3, y: bodyY, w: box.w - 0.6, h: bodyH }, {
      fontSize: resolvedOptions.bodySize ?? typography.cardBodySize,
      color: resolvedOptions.color ?? colors.text,
      margin: 0.12
    });
  }
}

function addFlowHorizontal(
  slide: PptxSlide,
  flow: SlideFlowStructure,
  box: Box,
  options: {
    accentLast?: boolean;
    fontSize?: number;
    container?: boolean;
    itemFill?: string;
    itemLine?: string;
    padding?: number;
    arrowColor?: string;
    arrowSize?: number;
    accentColor?: string;
    accentFill?: string;
    showArrows?: boolean;
  } = {}
): void {
  const items = flow.items;
  if (items.length === 0) {
    return;
  }

  const hasContainer = options.container ?? true;
  const padding = hasContainer ? options.padding ?? 0.28 : 0;
  if (hasContainer) {
    addBox(slide, box, {
      fill: colors.card,
      line: colors.border,
      lineWidth: 1
    });
  }

  const inner = {
    x: box.x + padding,
    y: box.y + padding,
    w: box.w - padding * 2,
    h: box.h - padding * 2
  };
  const showArrows = options.showArrows ?? flow.arrows.length > 0;
  const arrowW = showArrows ? (items.length >= 4 ? 0.34 : 0.48) : 0;
  const gap = showArrows ? 0.08 : 0.12;
  const itemW = (inner.w - (items.length - 1) * (arrowW + gap * 2)) / items.length;
  let x = inner.x;

  items.forEach((item, index) => {
    const isLast = index === items.length - 1;
    const accentColor = options.accentColor ?? colors.accent;
    addBox(slide, { x, y: inner.y, w: itemW, h: inner.h }, {
      fill: options.accentLast && isLast ? options.accentFill ?? colors.lightAccent : options.itemFill ?? colors.muted,
      line: options.accentLast && isLast ? accentColor : options.itemLine ?? colors.border,
      lineWidth: options.accentLast && isLast ? 1.4 : 1
    });
    addRichTextBox(slide, richRunsFromHtmlOrText(flow.itemHtmls?.[index], item, { bold: true }), { x: x + 0.12, y: inner.y + 0.08, w: itemW - 0.24, h: inner.h - 0.16 }, {
      fontSize: bodySizedFontSize(options.fontSize),
      color: options.accentLast && isLast ? accentColor : colors.primary,
      align: "center",
      valign: "middle",
      margin: 0.04
    });

    if (showArrows && index < items.length - 1) {
      const arrowText = flow.arrows[index] ?? "\u2192";
      addTextBox(slide, arrowText, { x: x + itemW + gap, y: inner.y, w: arrowW, h: inner.h }, {
      fontSize: arrowText === "but" ? Math.max(11, (options.arrowSize ?? 20) - 5) : options.arrowSize ?? 24,
      color: options.arrowColor ?? colors.border,
      bold: true,
      align: "center",
      valign: "middle",
      margin: 0,
      lineSpacingMultiple: false
      });
    }
    x += itemW + arrowW + gap * 2;
  });
}

function addHorizontalCardFlow(slide: PptxSlide, cards: SlideCardStructure[], arrows: string[], box: Box): void {
  const firstCard = cards[0];
  if (!firstCard) {
    return;
  }

  const secondCard = cards[1];
  if (!secondCard) {
    addCard(slide, firstCard, box, {
      bodySize: typography.cardBodySize,
      headerSize: typography.cardHeaderSize
    });
    return;
  }

  const arrowText = arrows[0] ?? "\u2192";
  const arrowW = 0.42;
  const gap = 0.12;
  const cardW = (box.w - arrowW - gap * 2) / 2;
  const leftBox = { x: box.x, y: box.y, w: cardW, h: box.h };
  const arrowBox = { x: box.x + cardW + gap, y: box.y, w: arrowW, h: box.h };
  const rightBox = { x: arrowBox.x + arrowW + gap, y: box.y, w: cardW, h: box.h };

  addCard(slide, firstCard, leftBox, {
    bodySize: typography.cardBodySize,
    headerSize: typography.cardHeaderSize
  });
  addTextBox(slide, arrowText, arrowBox, {
    fontSize: 24,
    color: colors.primaryAccent,
    bold: true,
    align: "center",
    valign: "middle",
    margin: 0,
    lineSpacingMultiple: false
  });
  addCard(slide, secondCard, rightBox, {
    bodySize: typography.cardBodySize,
    headerSize: typography.cardHeaderSize
  });
}

function splitLabelAndBody(value: string): { label: string; body: string } {
  const text = normalizeText(value);
  const knownLabels = [
    "Problem (課題)",
    "Approach (アプローチ)",
    "Evaluation (評価設計)",
    "問題設定",
    "対象系",
    "評価軸"
  ];
  const stepMatch = text.match(/^(STEP\s+\d+:\s*[^\s]+)\s+(.+)$/);
  if (stepMatch) {
    return {
      label: stepMatch[1] ?? "",
      body: normalizeText(stepMatch[2] ?? "")
    };
  }
  for (const label of knownLabels) {
    if (text.startsWith(`${label} `)) {
      return {
        label,
        body: normalizeText(text.slice(label.length))
      };
    }
  }
  const firstSpace = text.indexOf(" ");
  if (firstSpace <= 0) {
    return { label: "", body: text };
  }
  return {
    label: text.slice(0, firstSpace),
    body: normalizeText(text.slice(firstSpace + 1))
  };
}

function flowItemBodyHtml(itemHtml: string | undefined): string | undefined {
  if (!itemHtml) {
    return undefined;
  }
  const parts = itemHtml.split(/<br\s*\/?>/i);
  if (parts.length <= 1) {
    return undefined;
  }
  return compactHtml(parts.slice(1).join("<br>"));
}

function flowItemLabelHtml(itemHtml: string | undefined): string | undefined {
  if (!itemHtml) {
    return undefined;
  }
  const [labelHtml] = itemHtml.split(/<br\s*\/?>/i);
  return compactHtml(labelHtml);
}

function addFlowVertical(
  slide: PptxSlide,
  flow: SlideFlowStructure,
  box: Box,
  options: {
    itemH?: number;
    gap?: number;
    labelW?: number;
    fontSize?: number;
    labelSize?: number;
    showArrows?: boolean;
    showLeftBars?: boolean;
    splitLabels?: boolean;
    leftBarColors?: string[];
    fillColors?: string[];
  } = {}
): void {
  if (flow.items.length === 0) {
    return;
  }

  const showArrows = options.showArrows ?? flow.arrows.length > 0;
  const arrowH = showArrows ? 0.18 : 0;
  const gap = options.gap ?? 0.12;
  const itemH = options.itemH ?? ((box.h - (flow.items.length - 1) * (gap + arrowH)) / flow.items.length);
  const labelW = options.labelW ?? 2.1;
  const showLeftBars = options.showLeftBars ?? true;
  const splitLabels = options.splitLabels ?? true;
  let y = box.y;
  flow.items.forEach((item, index) => {
    const flowBox = { x: box.x, y, w: box.w, h: itemH };
    const parts = splitLabels ? splitLabelAndBody(item) : { label: "", body: item };
    const leftBarColor = options.leftBarColors?.[index] ?? colors.primaryAccent;
    const flowBoxOptions: CardOptions = {
      fill: options.fillColors?.[index] ?? colors.card,
      line: colors.border,
      lineWidth: 1
    };
    if (showLeftBars) {
      flowBoxOptions.leftBarColor = leftBarColor;
    }
    addBox(slide, flowBox, flowBoxOptions);
    if (parts.label) {
      const labelHtml = flowItemLabelHtml(flow.itemHtmls?.[index]);
      const bodyHtml = flowItemBodyHtml(flow.itemHtmls?.[index]);
      const labelBox = { x: box.x + 0.22, y: y + 0.16, w: labelW, h: itemH - 0.32 };
      const labelOptions: TextBoxOptions = {
        fontSize: bodySizedFontSize(options.labelSize ?? typography.labelSize),
        color: leftBarColor,
        bold: true,
        align: "center",
        valign: "middle",
        margin: 0,
        lineSpacingMultiple: false
      };
      if (labelHtml?.includes("inline-equation")) {
        addRichTextBox(slide, richRunsFromHtmlOrText(labelHtml, parts.label, { bold: true, color: leftBarColor }), labelBox, labelOptions);
      } else {
        addTextBox(slide, parts.label, labelBox, labelOptions);
      }
      addRichTextBox(slide, bodyHtml ? richRunsFromHtmlOrText(bodyHtml, parts.body) : accentPhraseRuns(parts.body, accentPhrases), { x: box.x + labelW + 0.4, y: y + 0.16, w: box.w - labelW - 0.66, h: itemH - 0.32 }, {
        fontSize: bodySizedFontSize(options.fontSize ?? typography.denseBodySize),
        color: colors.text,
        valign: "middle",
        margin: 0.04
      });
    } else {
      addRichTextBox(slide, richRunsFromHtmlOrText(flow.itemHtmls?.[index], item), { x: box.x + 0.25, y: y + 0.16, w: box.w - 0.5, h: itemH - 0.32 }, {
        fontSize: bodySizedFontSize(options.fontSize ?? typography.denseBodySize),
        color: colors.text,
        valign: "middle",
        margin: 0.04
      });
    }
    y += itemH;
    if (showArrows && index < flow.items.length - 1) {
      addTextBox(slide, "\u2193", { x: box.x, y, w: box.w, h: arrowH }, {
        fontSize: 15,
        color: colors.primaryAccent,
        bold: true,
        align: "center",
        valign: "middle",
        margin: 0,
        lineSpacingMultiple: false
      });
      y += arrowH;
    }
    y += gap;
  });
}

function comparisonLabel(comparison: SlideComparisonStructure): string {
  return unique(comparison.dividers)[0] ?? "";
}

function addComparison(slide: PptxSlide, comparison: SlideComparisonStructure, box: Box, options: { rightAccent?: boolean } = {}): void {
  const centerW = 0.62;
  const gap = 0.31;
  const columnW = (box.w - centerW - gap * 2) / 2;
  const leftBox = { x: box.x, y: box.y, w: columnW, h: box.h };
  const centerBox = { x: box.x + columnW + gap, y: box.y, w: centerW, h: box.h };
  const rightBox = { x: centerBox.x + centerW + gap, y: box.y, w: columnW, h: box.h };
  const columnBoxes = [leftBox, rightBox];

  comparison.columns.slice(0, 2).forEach((column, index) => {
    const columnBox = columnBoxes[index];
    if (!columnBox) {
      return;
    }
    const isRightAccent = Boolean(options.rightAccent && index === 1);
    addBox(slide, columnBox, {
      fill: isRightAccent ? colors.lightAccent : colors.card,
      line: isRightAccent ? colors.accent : colors.border,
      lineWidth: isRightAccent ? 1.8 : 1.1
    });
    addTextBox(slide, column.header ?? "", { x: columnBox.x + 0.3, y: columnBox.y + 0.3, w: columnBox.w - 0.6, h: 0.55 }, {
      fontSize: 20,
      color: isRightAccent ? colors.accent : colors.primary,
      bold: true,
      align: "center",
      margin: 0,
      lineSpacingMultiple: false
    });

    const subtitle = columnSubtitle(column);
    const subtitleH = subtitle ? 0.44 : 0;
    if (subtitle) {
      addTextBox(slide, subtitle, { x: columnBox.x + 0.34, y: columnBox.y + 0.98, w: columnBox.w - 0.68, h: subtitleH }, {
        fontSize: typography.bodySize,
        color: colors.mutedText,
        align: "center",
        margin: 0,
        lineSpacingMultiple: false
      });
    }

    addRichBulletList(slide, column.items, {
      x: columnBox.x + 0.35,
      y: columnBox.y + 1.18 + subtitleH,
      w: columnBox.w - 0.7,
      h: columnBox.h - 1.45 - subtitleH
    }, accentPhrases, {
      fontSize: 18,
      color: colors.text,
      margin: 0.05
    });
  });

  slide.addShape("line", {
    x: centerBox.x + centerW / 2,
    y: centerBox.y + 0.4,
    w: 0,
    h: centerBox.h - 0.8,
    line: { color: colors.border, width: 1.2 }
  });
  const label = comparisonLabel(comparison);
  if (label) {
    addBox(slide, { x: centerBox.x + 0.06, y: centerBox.y + centerBox.h / 2 - 0.34, w: centerBox.w - 0.12, h: 0.68 }, {
      fill: colors.background,
      line: colors.border,
      lineWidth: 1
    });
    addTextBox(slide, label, { x: centerBox.x + 0.08, y: centerBox.y + centerBox.h / 2 - 0.25, w: centerBox.w - 0.16, h: 0.5 }, {
      fontSize: typography.bodySize,
      color: colors.primary,
      bold: true,
      align: "center",
      valign: "middle",
      margin: 0,
      rotate: 90,
      lineSpacingMultiple: false
    });
  }
}

function findListItems(slide: Slide, index = 0): string[] {
  return slide.body.filter((block) => block.role === "list")[index]?.items ?? [];
}

function findEquationTexts(slide: Slide): string[] {
  return slide.visualStructure.equations.map(equationText);
}

function findEquationInputs(slide: Slide): EquationInput[] {
  return slide.visualStructure.equations.map(equationInput);
}

function contentBox(): Box {
  return {
    x: regions.body.x,
    y: 1.92,
    w: regions.body.w,
    h: slideCanvas.heightInches - 1.92 - 0.5
  };
}

function bodyBlockText(slide: Slide, source: string): string | undefined {
  return slide.body.find((block) => block.source === source)?.text;
}

function addLeadAndGetContent(slide: PptxSlide, data: Slide): Box {
  addLead(slide, data);
  return contentBox();
}

function addPrimaryRichText(slide: PptxSlide, text: string, box: Box, options: TextBoxOptions = {}): void {
  addRichTextBox(slide, accentPhraseRuns(text, primaryAccentPhrases, colors.primaryAccent), box, options);
}

function addLeadParagraph(slide: PptxSlide, text: string, box: Box): void {
  addPrimaryRichText(slide, text, box, {
    fontSize: typography.bodySize,
    color: colors.primaryAccent,
    bold: true,
    valign: "middle",
    margin: 0.08,
    fit: "shrink"
  });
}

function addEmphasisCardText(slide: PptxSlide, text: string, box: Box): void {
  addPrimaryRichText(slide, text, box, {
    fontSize: typography.bodySize,
    color: colors.primaryAccent,
    bold: true,
    align: "center",
    valign: "middle",
    margin: 0.1,
    fit: "shrink"
  });
}

function addNumberCard(slide: PptxSlide, card: SlideCardStructure, box: Box): void {
  addBox(slide, box, cardOptionsFromTemplate(templateForCard(card)));
  addTextBox(slide, card.number ?? "", { x: box.x + 0.22, y: box.y + 0.24, w: box.w - 0.44, h: 0.42 }, {
    fontSize: 26,
    color: colors.primarySoft,
    bold: true,
    margin: 0,
    lineSpacingMultiple: false
  });
  addTextBox(slide, card.header ?? "", { x: box.x + 0.22, y: box.y + 0.78, w: box.w - 0.44, h: 0.42 }, {
    fontSize: typography.cardHeaderSize,
    color: colors.primary,
    bold: true,
    align: "center",
    margin: 0,
    fit: "shrink",
    lineSpacingMultiple: false
  });
  const body = cardBody(card);
  if (body) {
    addPanelText(slide, body, { x: box.x + 0.25, y: box.y + 1.25, w: box.w - 0.5, h: box.h - 1.45 }, {
      fontSize: typography.cardBodySize,
      color: colors.text,
      margin: 0.06,
      fit: "shrink"
    });
  }
}

function addTwoColumnCards(
  slide: PptxSlide,
  cards: SlideCardStructure[],
  box: Box,
  rightTone: "none" | "accent" | "primary" = "none"
): void {
  const gap = 0.34;
  const cardW = (box.w - gap) / 2;
  cards.slice(0, 2).forEach((card, index) => {
    const isRightTone = rightTone !== "none" && index === 1;
    const toneColor = rightTone === "accent" ? colors.accent : colors.primaryAccent;
    const toneFill = rightTone === "accent" ? colors.accentSoft : colors.primarySoft;
  const cardOptions: CardOptions = {
      bodySize: typography.cardBodySize,
      headerSize: typography.cardHeaderSize
    };
    if (isRightTone) {
      cardOptions.fill = toneFill;
      cardOptions.line = toneColor;
      cardOptions.lineWidth = 1.3;
      cardOptions.leftBarColor = toneColor;
      cardOptions.headerColor = toneColor;
    }
    addCard(slide, card, {
      x: box.x + index * (cardW + gap),
      y: box.y,
      w: cardW,
      h: box.h
    }, cardOptions);
  });
}

function bodyBlocksBySource(data: Slide, source: string): string[] {
  return data.body
    .filter((block) => block.source === source)
    .map((block) => normalizeText(block.text))
    .filter(Boolean);
}

function noteBlocks(data: Slide): Slide["body"] {
  return data.body.filter((block) => block.role === "note" || block.role === "connector");
}

function isSlideLeadBlock(data: Slide, block: BodyBlock): boolean {
  return Boolean(
    data.lead &&
    block.role === "lead" &&
    block.source === data.lead.source &&
    normalizeText(block.text) === normalizeText(data.lead.text)
  );
}

function renderableBlocks(data: Slide): BodyBlock[] {
  return data.body.filter((block) => !isSlideLeadBlock(data, block));
}

function blockHasClass(block: BodyBlock, className: string): boolean {
  return Boolean(block.classes?.includes(className) || block.parentClasses?.includes(className));
}

function isLooseMeasuredTextBlock(block: BodyBlock): boolean {
  const parentClasses = block.parentClasses ?? [];
  return block.source === ".text-block" &&
    block.role === "paragraph" &&
    parentClasses.includes("content") &&
    !parentClasses.some((className) => ["grid-2", "grid-3", "card", "soft-section"].includes(className));
}

function adjustedMeasuredBox(block: BodyBlock, box: Box): Box {
  if (!isLooseMeasuredTextBlock(block) || box.x > regions.body.x + 0.08) {
    return box;
  }

  return {
    ...box,
    w: Math.max(box.w, regions.body.w)
  };
}

function bodyFontSizeForBlock(_block: BodyBlock): number {
  return typography.bodySize;
}

function lineSpacingForBlock(block: BodyBlock): number {
  return isLooseMeasuredTextBlock(block) ? 1.08 : typography.lineSpacingMultiple;
}

function blockHeader(block: BodyBlock): string {
  let text = normalizeText(block.text);
  for (const item of block.items ?? []) {
    text = removeFirst(text, item);
  }
  return text;
}

function richRunsForBlock(block: BodyBlock): RichTextRun[] {
  if (block.html) {
    const runs = htmlToRichTextRuns(block.html, {}, { convertInlineEquations: !shouldKeepInlineEquationsAsText(block) });
    if (runs.length > 0) {
      return runs;
    }
  }
  return accentPhraseRuns(block.text, primaryAccentPhrases);
}

function addDenseDerivationBlock(slide: PptxSlide, block: BodyBlock, box: Box): boolean {
  if (!shouldKeepInlineEquationsAsText(block)) {
    return false;
  }

  const lines = denseDerivationLinesFromHtml(block.html);
  if (lines.length < 4) {
    return false;
  }

  const lineHeights = lines.map((line) => {
    if (line.kind === "label") {
      return 0.35;
    }
    return normalizeText(line.text).length > 58 ? 0.46 : 0.41;
  });
  const gaps = lines.map((line, index) => {
    const next = lines[index + 1];
    if (!next) {
      return 0;
    }
    if (line.kind === "formula" && next.kind === "label") {
      return 0.34;
    }
    return 0.12;
  });
  const totalH = lineHeights.reduce((sum, height, index) => sum + height + (gaps[index] ?? 0), 0);
  const scale = Math.min(1, box.h / totalH);
  let y = box.y;

  lines.forEach((line, index) => {
    const h = (lineHeights[index] ?? 0.4) * scale;
    const isLongFormula = line.kind === "formula" && normalizeText(line.text).length > 58;
    const fontSize = line.kind === "label" ? 18 : (isLongFormula ? 15.6 : 17.2);
    addRichTextBox(slide, richRunsFromHtmlOrText(line.html, line.text, {}, { convertInlineEquations: false }), {
      x: box.x,
      y,
      w: box.w,
      h
    }, {
      fontSize,
      color: cssColorToPpt(block.layout?.color, colors.text),
      margin: 0,
      fit: "shrink",
      lineSpacingMultiple: false
    });
    y += h + (gaps[index] ?? 0) * scale;
  });

  return true;
}

function estimateTextBlockHeight(block: BodyBlock): number {
  const textLength = normalizeText(block.text).length;
  const itemCount = block.items?.length ?? 0;
  const isSoft = blockHasClass(block, "soft-section");
  if (itemCount > 0) {
    return isSoft ? Math.min(1.9, 0.55 + itemCount * 0.29) : Math.min(1.45, 0.44 + itemCount * 0.27);
  }
  if (isSoft) {
    return Math.min(1.35, Math.max(0.72, 0.55 + textLength / 260));
  }
  return Math.min(1.18, Math.max(0.38, 0.28 + textLength / 360));
}

function estimateBlockHeight(block: BodyBlock): number {
  if (block.source === ".hero" || block.source === ".hero-area") {
    return 0.82;
  }
  if (block.role === "equation") {
    return normalizeText(block.text).length > 95 ? 1.02 : 0.82;
  }
  if (block.role === "flow") {
    return block.source === ".v-flow" || block.source === ".flow-vertical" ? 3.45 : 0.96;
  }
  if (block.role === "list" || block.role === "paragraph") {
    return estimateTextBlockHeight(block);
  }
  return 0.78;
}

function addStructuredTextBlock(slide: PptxSlide, block: BodyBlock, box: Box): void {
  const isSoft = blockHasClass(block, "soft-section");
  const isMeasured = Boolean(block.layout);
  if (isSoft) {
    const containerBox = measuredContainerBox(block) ?? box;
    const containerLayout = block.layout?.container ?? block.layout;
    const fill = cssColorToPpt(containerLayout?.backgroundColor, colors.muted);
    const borderWidthPx = Math.max(
      containerLayout?.borderTopWidth ?? 0,
      containerLayout?.borderLeftWidth ?? 0
    );
    addBox(slide, containerBox, {
      fill,
      line: borderWidthPx > 0 ? cssColorToPpt(containerLayout?.borderColor, fill) : fill,
      lineWidth: borderWidthPx > 0 ? Math.max(0.5, borderWidthPx * 0.75) : 0,
      rectRadius: containerLayout?.borderRadius ? pxToInY(containerLayout.borderRadius) : 0.08,
      shadow: false
    });
  }

  const padX = isSoft ? 0.28 : 0.04;
  const padY = isSoft ? 0.18 : 0.03;
  let inner = isMeasured ? box : {
    x: box.x + padX,
    y: box.y + padY,
    w: box.w - padX * 2,
    h: box.h - padY * 2
  };
  if (isSoft && isMeasured) {
    const containerBox = measuredContainerBox(block) ?? box;
    if (block.source === ".soft-section" && block.layout) {
      const paddingLeft = pxToInX(block.layout.paddingLeft ?? 0);
      const paddingRight = pxToInX(block.layout.paddingRight ?? 0);
      const paddingTop = pxToInY(block.layout.paddingTop ?? 0);
      const paddingBottom = pxToInY(block.layout.paddingBottom ?? 0);
      inner = {
        x: box.x + paddingLeft,
        y: box.y + paddingTop,
        w: Math.max(0.1, box.w - paddingLeft - paddingRight),
        h: Math.max(0.1, box.h - paddingTop - paddingBottom)
      };
    }
    inner = {
      ...inner,
      h: Math.max(inner.h, containerBox.y + containerBox.h - inner.y - 0.08)
    };
  }

  if (addDenseDerivationBlock(slide, block, inner)) {
    return;
  }

  const nestedEquations = block.source === ".text-block" ? nestedEquationPanelsFromHtml(block.html) : [];
  if (nestedEquations.length > 0) {
    const bodyHtml = textBlockBodyHtmlWithoutEquationBoxes(block);
    const bodyText = bodyHtml ? normalizeText(load(`<root>${bodyHtml}</root>`)("root").text()) : "";
    const hasBody = bodyHtml && bodyText.length > 0;
    const equationAreaH = hasBody
      ? Math.min(inner.h * 0.42, Math.max(0.78, nestedEquations.length * 0.82))
      : inner.h;
    addNestedEquationPanels(
      slide,
      nestedEquations,
      { ...inner, h: equationAreaH },
      Math.max(typography.equationSize, fontSizeFromLayout(block.layout, typography.equationSize))
    );
    if (hasBody) {
      addRichTextBox(slide, htmlToRichTextRuns(bodyHtml), {
        x: inner.x,
        y: inner.y + equationAreaH + 0.16,
        w: inner.w,
        h: Math.max(0.2, inner.h - equationAreaH - 0.16)
      }, {
        fontSize: bodyFontSizeForBlock(block),
        color: cssColorToPpt(block.layout?.color, colors.text),
        align: block.layout?.textAlign === "center" ? "center" : "left",
        margin: 0.02,
        fit: "shrink",
        lineSpacingMultiple: lineSpacingForBlock(block)
      });
    }
    return;
  }

  if (block.html) {
    addRichTextBox(slide, richRunsForBlock(block), inner, {
      fontSize: bodyFontSizeForBlock(block),
      color: cssColorToPpt(block.layout?.color, colors.text),
      align: block.layout?.textAlign === "center" ? "center" : "left",
      margin: 0.02,
      fit: "shrink",
      lineSpacingMultiple: block.items && block.items.length > 0 ? 0.88 : lineSpacingForBlock(block)
    });
    return;
  }

  if (block.items && block.items.length > 0) {
    const header = blockHeader(block);
    const headerH = header ? 0.34 : 0;
    if (header) {
      addRichTextBox(slide, accentPhraseRuns(header, primaryAccentPhrases), {
        x: inner.x,
        y: inner.y,
        w: inner.w,
        h: headerH
      }, {
        fontSize: bodyFontSizeForBlock(block),
        color: cssColorToPpt(block.layout?.color, colors.text),
        bold: true,
        margin: 0,
        fit: "shrink"
      });
    }
    addRichBulletList(slide, block.items, {
      x: inner.x + 0.02,
      y: inner.y + headerH + (header ? 0.08 : 0),
      w: inner.w - 0.02,
      h: Math.max(0.24, inner.h - headerH - (header ? 0.08 : 0))
    }, primaryAccentPhrases, {
      fontSize: bodyFontSizeForBlock(block),
      color: cssColorToPpt(block.layout?.color, colors.text),
      align: block.layout?.textAlign === "center" ? "center" : "left",
      margin: 0.02,
      fit: "shrink"
    });
    return;
  }

  addRichTextBox(slide, accentPhraseRuns(block.text, primaryAccentPhrases), inner, {
    fontSize: bodyFontSizeForBlock(block),
    color: cssColorToPpt(block.layout?.color, colors.text),
    margin: 0.02,
    fit: "shrink",
    lineSpacingMultiple: lineSpacingForBlock(block)
  });
}

function addHeroBlock(slide: PptxSlide, text: string, box: Box, layout?: SlideElementLayout): void {
  const fill = cssColorToPpt(layout?.backgroundColor, colors.primary);
  addBox(slide, box, {
    fill,
    line: fill,
    lineWidth: 0.5
  });
  addTextBox(slide, text, { x: box.x + 0.28, y: box.y + 0.12, w: box.w - 0.56, h: box.h - 0.24 }, {
    fontSize: typography.bodySize,
    color: cssColorToPpt(layout?.color, colors.white),
    bold: true,
    align: "center",
    valign: "middle",
    margin: 0,
    fit: "shrink"
  });
}

function addKeyLine(slide: PptxSlide, text: string, box: Box, layout?: SlideElementLayout, html?: string): void {
  const template = templateForKeyLine();
  const leftBarWidth = layout?.borderLeftWidth ? pxToInX(layout.borderLeftWidth) : template.leftBarWidth ?? 0.07;
  const leftBarInsetY = template.leftBarInsetY ?? 0.05;
  const barColor = cssColorToPpt(layout?.borderLeftColor, template.leftBarColor ?? colors.primaryAccent);
  const textColor = cssColorToPpt(layout?.color, template.bodyColor ?? colors.primary);
  const textBox = { x: box.x + leftBarWidth + 0.16, y: box.y + 0.07, w: box.w - leftBarWidth - 0.28, h: box.h - 0.14 };
  const textOptions: TextBoxOptions = {
    fontSize: template.bodySize ?? typography.bodySize,
    color: textColor,
    bold: true,
    valign: "middle",
    margin: 0.02,
    fit: "shrink"
  };
  slide.addShape("rect", {
    x: box.x,
    y: box.y + leftBarInsetY,
    w: leftBarWidth,
    h: Math.max(0, box.h - leftBarInsetY * 2),
    fill: { color: barColor },
    line: { color: barColor, transparency: 100 }
  });
  if (html) {
    addRichTextBox(slide, richRunsFromHtmlOrText(html, text, { bold: true, color: textColor }, {
      convertInlineEquations: normalizeText(text).length <= 46
    }), textBox, textOptions);
  } else {
    addPrimaryRichText(slide, text, textBox, textOptions);
  }
}

function addNextNote(slide: PptxSlide, text: string, box: Box, layout?: SlideElementLayout, html?: string): void {
  const textColor = cssColorToPpt(layout?.color, colors.primaryAccent);
  const textBox = { x: box.x, y: box.y + 0.1, w: box.w, h: Math.max(0.2, box.h - 0.1) };
  const textOptions: TextBoxOptions = {
    fontSize: typography.noteSize,
    color: textColor,
    bold: true,
    align: "right",
    margin: 0,
    fit: "shrink"
  };
  slide.addShape("line", {
    x: box.x,
    y: box.y,
    w: box.w,
    h: 0,
    line: { color: colors.border, width: 1, dash: "dash" }
  });
  if (html) {
    addRichTextBox(slide, richRunsFromHtmlOrText(html, text, { bold: true, color: textColor }), textBox, textOptions);
  } else {
    addTextBox(slide, text, textBox, textOptions);
  }
}

function addPlainNote(slide: PptxSlide, text: string, box: Box, layout?: SlideElementLayout, html?: string): void {
  const template = templateForNote();
  const textColor = cssColorToPpt(layout?.color, template.bodyColor ?? colors.mutedText);
  const textOptions: TextBoxOptions = {
    fontSize: template.bodySize ?? typography.noteSize,
    color: textColor,
    margin: 0.02,
    fit: "shrink"
  };
  if (html) {
    addRichTextBox(slide, richRunsFromHtmlOrText(html, text, { color: textColor }), box, textOptions);
  } else {
    addTextBox(slide, text, box, textOptions);
  }
}

function renderNoteBlocks(slide: PptxSlide, notes: Slide["body"], box: Box): void {
  if (notes.length === 0) {
    return;
  }
  const noteH = box.h / notes.length;
  notes.forEach((note, index) => {
    const noteBox = { x: box.x, y: box.y + index * noteH, w: box.w, h: noteH };
    if (note.source === ".next-note") {
      addNextNote(slide, note.text, noteBox, note.layout, note.html);
    } else if (note.source === ".key-line" || note.source === ".bottom-connect") {
      addKeyLine(slide, note.text, noteBox, note.layout, note.html);
    } else {
      addPlainNote(slide, note.text, noteBox, note.layout, note.html);
    }
  });
}

function layoutClasses(layout: SlideElementLayout | undefined): string[] {
  return layout?.classes ?? [];
}

function layoutIsArrow(layout: SlideElementLayout | undefined): boolean {
  const classes = layoutClasses(layout);
  return classes.includes("flow-arrow") || classes.includes("v-flow-arrow");
}

function nestedCardCountFromHtml(html: string | undefined): number {
  if (!html || !html.includes("card")) {
    return 0;
  }

  const $ = load(`<root>${html}</root>`);
  return $("root").find(".card").length;
}

function renderMeasuredFlow(
  slide: PptxSlide,
  block: BodyBlock,
  flow: SlideFlowStructure | undefined,
  box: Box,
  flowCards: SlideCardStructure[] = []
): void {
  const nestedEquations = (block.source === ".v-flow" || block.source === ".flow-vertical")
    ? nestedEquationPanelsFromHtml(block.html ?? block.layout?.html)
    : [];
  if (nestedEquations.length > 0) {
    addNestedEquationPanels(
      slide,
      nestedEquations,
      box,
      Math.max(typography.equationSize, fontSizeFromLayout(block.layout, typography.equationSize))
    );
    return;
  }

  if (flow?.direction === "horizontal" && flowCards.length > 0 && flow.items.length === 0) {
    addHorizontalCardFlow(slide, flowCards, flow.arrows, box);
    return;
  }

  const children = block.layout?.children ?? [];
  if (children.length === 0 && flow) {
    if (flow.direction === "vertical") {
      addFlowVertical(slide, flow, box, {
        gap: 0.1,
        fontSize: typography.bodySize,
        showArrows: flow.arrows.length > 0,
        showLeftBars: false,
        splitLabels: false
      });
    } else {
      addFlowHorizontal(slide, flow, box, {
        container: false,
        itemFill: colors.card,
        itemLine: colors.border,
        fontSize: typography.bodySize,
        arrowColor: colors.primaryAccent,
        showArrows: flow.arrows.length > 0
      });
    }
    return;
  }

  children.forEach((child) => {
    const childBox = layoutToBox(child);
    if (layoutIsArrow(child)) {
      addTextBox(slide, child.text ?? "", childBox, {
        fontSize: fontSizeFromLayout(child, 18),
        color: cssColorToPpt(child.color, colors.primaryAccent),
        bold: true,
        align: "center",
        valign: "middle",
        margin: 0,
        lineSpacingMultiple: false
      });
      return;
    }

    addBox(slide, childBox, {
      fill: cssColorToPpt(child.backgroundColor, colors.card),
      line: cssColorToPpt(child.borderColor, colors.border),
      lineWidth: 1,
      rectRadius: child.borderRadius ? pxToInY(child.borderRadius) : 0.06
    });
    const childBold = Number.parseInt(child.fontWeight ?? "400", 10) >= 600;
    const textBox = {
      x: childBox.x + 0.12,
      y: childBox.y + 0.06,
      w: Math.max(0.1, childBox.w - 0.24),
      h: Math.max(0.1, childBox.h - 0.12)
    };
    const nestedEquations = nestedEquationPanelsFromHtml(child.html);
    if (nestedEquations.length > 0) {
      addNestedEquationPanels(
        slide,
        nestedEquations,
        textBox,
        Math.max(typography.equationSize, fontSizeFromLayout(child, typography.equationSize))
      );
      return;
    }

    addRichTextBox(slide, richRunsFromHtmlOrText(child.html, child.text ?? "", { bold: childBold }), textBox, {
      fontSize: bodySizedFontSize(fontSizeFromLayout(child, typography.bodySize)),
      color: cssColorToPpt(child.color, colors.text),
      align: child.textAlign === "center" ? "center" : "left",
      valign: "middle",
      margin: 0.02,
      fit: "shrink"
    });
  });
}

function renderMeasuredTextOrList(slide: PptxSlide, block: BodyBlock, box: Box): void {
  if (block.role === "list" && block.items) {
    addBulletList(slide, block.items, box, {
      fontSize: typography.bodySize,
      color: cssColorToPpt(block.layout?.color, colors.text),
      margin: 0.04,
      fit: "shrink"
    });
    return;
  }
  addStructuredTextBlock(slide, block, box);
}

function renderLayoutDrivenSlide(slide: PptxSlide, data: Slide): void {
  addLead(slide, data);
  const blocks = renderableBlocks(data);
  let cardIndex = 0;
  let flowIndex = 0;

  blocks.forEach((block) => {
    const measured = measuredBox(block);
    const box = measured ? adjustedMeasuredBox(block, measured) : undefined;
    if (!box) {
      return;
    }

    if (block.source === ".hero" || block.source === ".hero-area") {
      addHeroBlock(slide, block.text, box, block.layout);
      return;
    }

    if (block.role === "card") {
      const card = data.visualStructure.cards[cardIndex];
      cardIndex += 1;
      if (card) {
        addCard(slide, card, box, {
          headerSize: typography.cardHeaderSize,
          bodySize: typography.cardBodySize
        });
      }
      return;
    }

    if (block.role === "equation") {
      addEquation(
        slide,
        block.html || block.equationId ? equationInput(block) : block.text,
        box,
        fontSizeFromLayout(block.layout, typography.equationSize)
      );
      return;
    }

    if (block.role === "flow") {
      const flow = data.visualStructure.flows[flowIndex];
      flowIndex += 1;
      const nestedCardCount = nestedCardCountFromHtml(block.html ?? block.layout?.html);
      const flowCards = nestedCardCount > 0
        ? data.visualStructure.cards.slice(cardIndex, cardIndex + nestedCardCount)
        : [];
      cardIndex += flowCards.length;
      renderMeasuredFlow(slide, block, flow, box, flowCards);
      return;
    }

    if (block.role === "note" || block.role === "connector") {
      if (block.source === ".next-note") {
        addNextNote(slide, block.text, box, block.layout, block.html);
      } else if (block.source === ".key-line" || block.source === ".bottom-connect") {
        addKeyLine(slide, block.text, box, block.layout, block.html);
      } else {
        addPlainNote(slide, block.text, box, block.layout, block.html);
      }
      return;
    }

    renderMeasuredTextOrList(slide, block, box);
  });
}

function renderCardGridSlide(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const blocks = renderableBlocks(data);
  const notes = noteBlocks(data);
  const firstCardIndex = blocks.findIndex((block) => block.role === "card");
  const introBlocks = firstCardIndex > 0
    ? blocks.slice(0, firstCardIndex).filter((block) => block.role === "paragraph" || block.role === "list")
    : [];
  const noteReserve = notes.length > 0 ? 0.66 : 0;
  let y = body.y;

  if (introBlocks.length > 0) {
    const introBlock = introBlocks[0];
    const introH = Math.min(0.72, introBlocks.reduce((sum, block) => sum + estimateTextBlockHeight(block), 0));
    if (introBlock) {
      addStructuredTextBlock(slide, {
        ...introBlock,
        text: introBlocks.map((block) => block.text).join("\n")
      }, { x: body.x, y, w: body.w, h: introH });
    }
    y += introH + 0.22;
  }

  const availableCardH = body.y + body.h - y - noteReserve - 0.18;
  const cardH = Math.min(3.35, Math.max(2.65, availableCardH));
  addTwoColumnCards(slide, data.visualStructure.cards, { x: body.x, y, w: body.w, h: cardH });

  if (notes.length > 0) {
    renderNoteBlocks(slide, notes, { x: body.x, y: body.y + body.h - noteReserve + 0.07, w: body.w, h: noteReserve - 0.07 });
  }
}

function renderSequentialBlocksSlide(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const allBlocks = renderableBlocks(data);
  const notes = allBlocks.filter((block) => block.role === "note" || block.role === "connector");
  const blocks = allBlocks.filter((block) => block.role !== "note" && block.role !== "connector" && block.role !== "card");
  const noteReserve = notes.length > 0 ? (notes.some((note) => note.source === ".next-note") ? 0.46 : 0.66) : 0;
  const bottomY = body.y + body.h - noteReserve;
  const gap = 0.18;
  let y = body.y;

  blocks.forEach((block, index) => {
    if (y >= bottomY - 0.18) {
      return;
    }
    const remaining = blocks.length - index - 1;
    const estimated = estimateBlockHeight(block);
    const maxH = bottomY - y - remaining * gap;
    const h = Math.max(0.32, Math.min(estimated, maxH));
    const box = { x: body.x, y, w: body.w, h };

    if (block.source === ".hero" || block.source === ".hero-area") {
      addHeroBlock(slide, block.text, box);
    } else if (block.role === "equation") {
      addEquation(
        slide,
        block.html || block.equationId ? equationInput(block) : block.text,
        box,
        normalizeText(block.text).length > 95 ? 18.5 : 21
      );
    } else if (block.role === "flow") {
      const flow = data.visualStructure.flows.find((item) =>
        (block.source === ".v-flow" || block.source === ".flow-vertical") ? item.direction === "vertical" : item.direction === "horizontal"
      );
      if (flow?.direction === "vertical") {
        addFlowVertical(slide, flow, box, {
          gap: 0.1,
          labelW: 2.2,
          fontSize: typography.bodySize,
          labelSize: typography.labelSize,
          showArrows: flow.arrows.length > 0,
          leftBarColors: [colors.primaryAccent, colors.primaryAccent, colors.primaryAccent]
        });
      } else if (flow) {
        addFlowHorizontal(slide, flow, box, {
          container: false,
          itemFill: colors.card,
          itemLine: colors.border,
          fontSize: typography.bodySize,
          arrowColor: colors.primaryAccent,
          arrowSize: 20,
          showArrows: flow.arrows.length > 0
        });
      }
    } else if (block.role === "list" && block.items) {
      addBulletList(slide, block.items, box, {
        fontSize: typography.bodySize,
        margin: 0.04,
        fit: "shrink"
      });
    } else {
      addStructuredTextBlock(slide, block, box);
    }

    y += h + gap;
  });

  if (notes.length > 0) {
    renderNoteBlocks(slide, notes, { x: body.x, y: body.y + body.h - noteReserve + 0.06, w: body.w, h: noteReserve - 0.06 });
  }
}

function renderEquationCardsSlide(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const equations = findEquationInputs(data);
  if (equations[0]) {
    addEquation(slide, equations[0], { x: body.x, y: body.y, w: body.w, h: 0.78 }, 21);
  }

  const textBlocks = bodyBlocksBySource(data, ".text-block");
  const textBlockH = textBlocks.length > 0 ? 0.38 : 0;
  if (textBlocks.length > 0) {
    addTextBox(slide, textBlocks.join("\n"), { x: body.x + 0.04, y: body.y + 0.88, w: body.w - 0.08, h: textBlockH }, {
      fontSize: typography.bodySize,
      color: colors.mutedText,
      margin: 0,
      fit: "shrink"
    });
  }

  const notes = noteBlocks(data);
  const noteReserve = notes.length > 0 ? 0.78 : 0;
  addTwoColumnCards(slide, data.visualStructure.cards, {
    x: body.x,
    y: body.y + 1.05 + textBlockH,
    w: body.w,
    h: Math.max(2.35, body.h - 1.25 - textBlockH - noteReserve)
  });

  if (notes.length > 0) {
    renderNoteBlocks(slide, notes, { x: body.x, y: body.y + body.h - noteReserve + 0.08, w: body.w, h: noteReserve - 0.08 });
  }
}

function renderEquationFlowSlide(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const equation = findEquationInputs(data)[0];
  if (equation) {
    addEquation(slide, equation, { x: body.x, y: body.y, w: body.w, h: 0.78 }, data.index === 5 ? 19 : 21);
  }

  const textBlocks = bodyBlocksBySource(data, ".text-block");
  const textBlockH = textBlocks.length > 0 ? 0.78 : 0;
  if (textBlocks.length > 0) {
    addTextBox(slide, textBlocks.join("\n"), { x: body.x + 0.04, y: body.y + 0.96, w: body.w - 0.08, h: textBlockH }, {
      fontSize: typography.bodySize,
      color: colors.text,
      margin: 0,
      fit: "shrink"
    });
  }

  const notes = noteBlocks(data);
  const noteReserve = notes.length > 0 ? 0.72 : 0;
  const flow = data.visualStructure.flows.find((item) => item.direction === "horizontal");
  if (flow) {
    const flowY = body.y + 1.03 + textBlockH + 0.24;
    addFlowHorizontal(slide, flow, { x: body.x, y: flowY, w: body.w, h: 0.92 }, {
      accentLast: false,
      container: false,
      itemFill: colors.card,
      itemLine: colors.border,
      fontSize: data.index === 5 ? 13.4 : 13,
      arrowColor: colors.primaryAccent,
      arrowSize: 20,
      showArrows: flow.arrows.length > 0
    });
  }

  if (notes.length > 0) {
    renderNoteBlocks(slide, notes, { x: body.x, y: body.y + body.h - noteReserve + 0.08, w: body.w, h: noteReserve - 0.08 });
  }
}

function renderVerticalFlowSlide(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const notes = noteBlocks(data);
  const bottomReserve = notes.length > 0 ? 0.66 : 0;
  const flow = data.visualStructure.flows.find((item) => item.direction === "vertical");
  if (flow) {
    const usesPlainVFlow = Boolean(data.visualStructure.recognizedClasses["v-flow"]);
    const flowOptions: Parameters<typeof addFlowVertical>[3] = {
      gap: 0.1,
      labelW: 2.3,
      fontSize: typography.bodySize,
      labelSize: typography.labelSize,
      showArrows: flow.arrows.length > 0,
      showLeftBars: !usesPlainVFlow,
      splitLabels: !usesPlainVFlow,
      leftBarColors: [colors.primaryAccent, colors.primaryAccent, colors.primaryAccent]
    };
    if (data.index === 8) {
      flowOptions.fillColors = [colors.card, colors.card, colors.primarySoft];
    }
    addFlowVertical(slide, flow, { x: body.x, y: body.y, w: body.w, h: body.h - bottomReserve - 0.06 }, flowOptions);
  }

  if (notes.length > 0) {
    renderNoteBlocks(slide, notes, { x: body.x, y: body.y + body.h - bottomReserve + 0.07, w: body.w, h: bottomReserve - 0.07 });
  }
}

function renderSlide1(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const equation = findEquationInputs(data)[0];
  if (equation) {
    addEquation(slide, equation, { x: body.x, y: body.y, w: body.w, h: 0.78 }, 22);
  }

  const gap = 0.24;
  const cardW = (body.w - gap * 2) / 3;
  data.visualStructure.cards.slice(0, 3).forEach((card, index) => {
    const isEmphasis = index === 2;
    addCard(slide, card, {
      x: body.x + index * (cardW + gap),
      y: body.y + 1.05,
      w: cardW,
      h: 2.15
    }, {
      fill: isEmphasis ? colors.primarySoft : colors.card,
      line: isEmphasis ? colors.primaryAccent : colors.border,
      headerColor: isEmphasis ? colors.primaryAccent : colors.primary,
      bodySize: typography.cardBodySize,
      headerSize: typography.cardHeaderSize,
      ...(isEmphasis ? { leftBarColor: colors.primaryAccent } : {})
    });
  });

  const flow = data.visualStructure.flows[0];
  if (flow) {
    addFlowHorizontal(slide, flow, { x: body.x, y: body.y + 3.58, w: body.w, h: 1.03 }, {
      accentLast: true,
      accentColor: colors.primaryAccent,
      accentFill: colors.primarySoft,
      fontSize: typography.bodySize,
      arrowSize: 22,
      arrowColor: colors.primaryAccent,
      padding: 0.16
    });
  }
}

function renderSlide2(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const gap = 0.36;
  const leftW = body.w * 0.59;
  const rightW = body.w - leftW - gap;
  const flow = data.visualStructure.flows[0];
  if (flow) {
    addFlowVertical(slide, flow, { x: body.x, y: body.y, w: leftW, h: 4.62 }, {
      itemH: 1.28,
      gap: 0.12,
      labelW: 1.75,
      fontSize: typography.bodySize,
      labelSize: typography.labelSize,
      showArrows: true,
      leftBarColors: [colors.primaryAccent, colors.primaryAccent, colors.primaryAccent]
    });
  }

  const card = data.visualStructure.cards[0];
  if (card) {
    addCard(slide, card, { x: body.x + leftW + gap, y: body.y, w: rightW, h: 4.62 }, {
      fill: colors.primarySoft,
      line: colors.primaryAccent,
      lineWidth: 1.2,
      leftBarColor: colors.primaryAccent,
      headerColor: colors.primaryAccent,
      headerSize: typography.cardHeaderSize,
      bodySize: typography.cardBodySize
    });
  }
}

function renderSlide3(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const equations = findEquationInputs(data);
  if (equations[0]) {
    addEquation(slide, equations[0], { x: body.x, y: body.y, w: body.w, h: 0.78 }, 21);
  }

  addTwoColumnCards(slide, data.visualStructure.cards, { x: body.x, y: body.y + 1.05, w: body.w, h: 2.18 });

  const flow = data.visualStructure.flows[0];
  if (flow) {
    addFlowHorizontal(slide, flow, { x: body.x, y: body.y + 3.62, w: body.w, h: 1.0 }, {
      accentLast: true,
      accentColor: colors.primaryAccent,
      accentFill: colors.primarySoft,
      fontSize: typography.bodySize,
      container: false,
      itemFill: colors.card,
      arrowColor: colors.primaryAccent,
      arrowSize: 22
    });
  }
}

function renderComparisonSlide(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const comparison = data.visualStructure.comparison;
  if (comparison) {
    addComparison(slide, comparison, { x: body.x, y: body.y, w: body.w, h: 4.75 }, {
      rightAccent: true
    });
    return;
  }

  addTwoColumnCards(slide, data.visualStructure.cards, { x: body.x, y: body.y, w: body.w, h: 4.6 }, data.index === 4 ? "accent" : "primary");
}

function addSlide5EmphasisText(slide: PptxSlide, text: string, box: Box): void {
  const target = "Product Formula";
  const index = text.indexOf(target);

  if (index < 0) {
    addTextBox(slide, text, box, {
      fontSize: 21,
      color: colors.white,
      bold: true,
      align: "center",
      valign: "middle",
      margin: 0.08
    });
    return;
  }

  const before = normalizeText(text.slice(0, index));
  const after = normalizeText(text.slice(index + target.length));
  slide.addText(
    [
      { text: `${before}\n`, options: { color: colors.white } },
      { text: target, options: { color: colors.yellowAccent, bold: true } },
      { text: after, options: { color: colors.white } }
    ],
    {
      ...textOptions({
        fontSize: 21,
        color: colors.white,
        bold: true,
        align: "center",
        valign: "middle",
        margin: 0.08
      }),
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h
    }
  );
}

function renderSlide5(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const heroText = bodyBlockText(data, ".hero");
  if (heroText) {
    const hero = { x: body.x, y: body.y, w: body.w, h: 0.72 };
    addBox(slide, hero, { fill: colors.primary, line: colors.primary });
    addTextBox(slide, heroText, { x: hero.x + 0.25, y: hero.y + 0.1, w: hero.w - 0.5, h: hero.h - 0.2 }, {
      fontSize: 19,
      color: colors.white,
      bold: true,
      align: "center",
      valign: "middle",
      margin: 0.04,
      fit: "shrink"
    });
  }

  const topCards = data.visualStructure.cards.slice(0, 3);
  const gap = 0.24;
  const cardW = (body.w - gap * 2) / 3;
  topCards.forEach((card, index) => {
    addNumberCard(slide, card, { x: body.x + index * (cardW + gap), y: body.y + 0.98, w: cardW, h: 2.38 });
  });

  const emphasis = data.visualStructure.cards[3];
  if (emphasis) {
    const box = { x: body.x, y: body.y + 3.68, w: body.w, h: 0.95 };
    addBox(slide, box, {
      fill: colors.primarySoft,
      line: colors.primarySoft,
      leftBarColor: colors.primaryAccent
    });
    addEmphasisCardText(slide, emphasis.text, { x: box.x + 0.35, y: box.y + 0.16, w: box.w - 0.7, h: box.h - 0.32 });
  }
}

function renderSlide7(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const riskCard = data.visualStructure.cards[0];
  if (riskCard) {
    addCard(slide, riskCard, { x: body.x, y: body.y, w: body.w, h: 1.28 }, {
      fill: colors.accentSoft,
      line: colors.accent,
      leftBarColor: colors.accent,
      headerColor: colors.accent,
      headerSize: typography.cardHeaderSize,
      bodySize: typography.cardBodySize
    });
  }

  const flow = data.visualStructure.flows[0];
  if (flow) {
    addFlowHorizontal(slide, flow, { x: body.x, y: body.y + 1.55, w: body.w, h: 0.95 }, {
      accentLast: true,
      accentColor: colors.accent,
      accentFill: colors.accentSoft,
      fontSize: typography.bodySize,
      arrowSize: 20,
      arrowColor: colors.accent,
      padding: 0.14
    });
  }

  const targetCard = data.visualStructure.cards[1];
  if (targetCard) {
    addCard(slide, targetCard, { x: body.x, y: body.y + 2.82, w: body.w, h: 1.68 }, {
      fill: colors.primarySoft,
      line: colors.primaryAccent,
      leftBarColor: colors.primaryAccent,
      headerColor: colors.primaryAccent,
      headerSize: typography.cardHeaderSize,
      bodySize: typography.cardBodySize
    });
  }
}

function renderSlide8(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const flow = data.visualStructure.flows[0];
  if (flow) {
    addFlowVertical(slide, flow, { x: body.x, y: body.y, w: body.w, h: 4.12 }, {
      itemH: 1.14,
      gap: 0.1,
      labelW: 2.25,
      fontSize: typography.bodySize,
      labelSize: typography.labelSize,
      showArrows: true,
      leftBarColors: [colors.accent, colors.primaryAccent, colors.primary],
      fillColors: [colors.card, colors.card, colors.primarySoft]
    });
  }

  const note = data.visualStructure.notes[0];
  if (note) {
    slide.addShape("line", {
      x: body.x,
      y: 6.66,
      w: body.w,
      h: 0,
      line: { color: colors.border, width: 1, dash: "dash" }
    });
    addTextBox(slide, note, { x: body.x, y: 6.72, w: body.w, h: 0.3 }, {
      fontSize: typography.noteSize,
      color: colors.primaryAccent,
      bold: true,
      align: "right",
      margin: 0
    });
  }
}

function renderGenericSlide(slide: PptxSlide, data: Slide): void {
  renderSequentialBlocksSlide(slide, data);
}

function addSlideSourceNotes(slide: PptxSlide, slideData: Slide): void {
  slide.addNotes(
    [
      `source slide index: ${slideData.index}`,
      `data-chapter: ${slideData.chapter ?? ""}`,
      `data-slide: ${slideData.slide ?? ""}`,
      `data-template: ${slideData.template ?? ""}`,
      `layout: ${slideData.visualStructure.layoutTypes.join(", ")}`
    ].join("\n")
  );
}

function renderTocSlide(slide: PptxSlide, data: Slide, options: RenderOptions): void {
  addBackground(slide, options.backgroundColor);
  const template = templateForToc();
  const isDivider = isTocDividerTemplate(data);
  const title = data.title ?? "Table of contents";
  const contentW = slideCanvas.widthInches - template.marginX * 2;

  addRichTextBox(slide, richRunsFromHtmlOrText(data.titleHtml, title, {
    bold: true,
    color: colors.primary
  }), {
    x: template.marginX,
    y: template.titleY,
    w: contentW,
    h: 0.54
  }, {
    fontSize: template.titleSize,
    color: colors.primary,
    bold: true,
    margin: 0,
    lineSpacingMultiple: false,
    fit: "shrink"
  });

  slide.addShape("line", {
    x: template.marginX,
    y: template.ruleY,
    w: contentW,
    h: 0,
    line: {
      color: template.ruleColor,
      width: template.ruleWidthPt,
      transparency: 8
    }
  });

  const items = tocItems(data);
  const hasActiveItem = items.some((item) => item.active);
  const rows = Math.max(1, Math.ceil(items.length / 2));
  const availableH = Math.max(1, slideCanvas.heightInches - template.itemsY - 0.62);
  const rowGap = rows > 3 ? Math.min(template.rowGap, 0.22) : template.rowGap;
  const rowH = Math.max(0.62, Math.min(template.rowHeight, (availableH - rowGap * (rows - 1)) / rows));
  const colW = (contentW - template.columnGap) / 2;

  items.forEach((item, index) => {
    const normal = !isDivider || !hasActiveItem || Boolean(item.active);
    const numberColor = normal ? template.numberColor : template.inactiveNumberColor;
    const titleColor = normal ? template.itemTitleColor : template.inactiveTitleColor;
    const subtitleColor = normal ? template.subtitleColor : template.inactiveSubtitleColor;
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = template.marginX + col * (colW + template.columnGap);
    const y = template.itemsY + row * (rowH + rowGap);
    const numberBox: Box = {
      x,
      y: y + 0.02,
      w: template.numberWidth,
      h: Math.max(0.38, rowH - 0.04)
    };
    const textX = x + template.numberWidth + template.numberGap;
    const textW = colW - template.numberWidth - template.numberGap;
    const itemTitle = item.title;
    const titleH = normalizeText(item.title).length > 17
      ? Math.min(0.66, rowH * 0.54)
      : Math.min(0.38, rowH * 0.38);
    const subtitleY = y + titleH + 0.08;
    const subtitleH = Math.max(0.22, rowH - titleH - 0.1);

    addTextBox(slide, item.number, numberBox, {
      fontSize: template.numberSize,
      color: numberColor,
      bold: true,
      margin: 0,
      valign: "top",
      lineSpacingMultiple: false,
      fit: "shrink"
    });
    addTextBox(slide, itemTitle, {
      x: textX,
      y,
      w: textW,
      h: titleH
    }, {
      fontSize: template.itemTitleSize,
      color: titleColor,
      bold: true,
      margin: 0,
      lineSpacingMultiple: false,
      fit: "shrink"
    });
    if (item.subtitle) {
      addTextBox(slide, item.subtitle, {
        x: textX,
        y: subtitleY,
        w: textW,
        h: subtitleH
      }, {
        fontSize: template.subtitleSize,
        color: subtitleColor,
        margin: 0,
        fit: "shrink",
        lineSpacingMultiple: false
      });
    }
  });

  addSlideSourceNotes(slide, data);
}

function renderSlide(slide: PptxSlide, data: Slide, options: RenderOptions): void {
  if (isTocTemplate(data)) {
    renderTocSlide(slide, data, options);
    return;
  }

  addBaseSlide(slide, data, options);

  const hasEquation = data.visualStructure.equations.length > 0;
  const hasCards = data.visualStructure.cards.length > 0;
  const horizontalFlow = data.visualStructure.flows.some((flow) => flow.direction === "horizontal");
  const verticalFlow = data.visualStructure.flows.some((flow) => flow.direction === "vertical");

  if (hasMeasuredLayout(data)) {
    renderLayoutDrivenSlide(slide, data);
    return;
  }

  if (data.visualStructure.comparison) {
    renderComparisonSlide(slide, data);
    return;
  }

  if (hasEquation && horizontalFlow) {
    renderEquationFlowSlide(slide, data);
    return;
  }

  if (hasEquation && hasCards) {
    renderEquationCardsSlide(slide, data);
    return;
  }

  if (verticalFlow) {
    renderVerticalFlowSlide(slide, data);
    return;
  }

  if (hasCards) {
    renderCardGridSlide(slide, data);
    return;
  }

  if (hasEquation) {
    renderSequentialBlocksSlide(slide, data);
    return;
  }

  renderGenericSlide(slide, data);
}

function validateSlideData(data: SlideData): string[] {
  const warnings: string[] = [];

  if (data.deck.slideCount !== data.slides.length) {
    warnings.push(`slide_data.json deck.slideCount is ${data.deck.slideCount}, but slides array has ${data.slides.length}.`);
  }
  for (const slide of data.slides) {
    if (!slide.title) {
      warnings.push(`Slide ${slide.index} has no title.`);
    }
  }

  return warnings;
}

async function readSlideData(path: string): Promise<SlideData> {
  return JSON.parse(await readFile(resolve(process.cwd(), path), "utf8")) as SlideData;
}

async function updateFixReport(data: SlideData, result: GenerationResult, reportPathValue: string): Promise<void> {
  const reportPath = resolve(process.cwd(), reportPathValue);
  const existing = (await exists(reportPath)) ? await readFile(reportPath, "utf8") : "# Fix Report\n";
  const marker = "## Phase 2 Visual Refinement";
  const base = (existing.includes(marker) ? existing.slice(0, existing.indexOf(marker)).trimEnd() : existing.trimEnd())
    .replace(
      "- PPTX generation was not run, and `output/deck.pptx` was not created.",
      `- PPTX generation was run after HTML inspection; \`${result.outputPath}\` was generated from the current \`${data.source.html}\` data.`
    );
  const referencePdfExists = await exists(resolve(process.cwd(), data.source.referencePdf ?? "input/slides_reference.pdf"));
  const slideLines = data.slides.map((slide) => {
    const layouts = slide.visualStructure.layoutTypes.join(", ");
    return `- Slide ${slide.index}: ${slide.title ?? "Missing title"} / ${layouts}`;
  });

  const section = [
    marker,
    "",
    `- Generated at: ${new Date().toISOString()}`,
    `- Output: \`${result.outputPath}\``,
    `- Output size: ${result.fileSizeBytes} bytes`,
    `- Slide count: ${result.slideCount}`,
    `- Source HTML: \`${data.source.html}\``,
    `- Reference PDF present: ${referencePdfExists ? "yes" : "no"}`,
    `- Native PowerPoint equations: ${result.nativeEquationCount} converted / ${result.nativeEquationExpectedCount} expected`,
    `- Native equation markers: ${result.nativeEquationMarkerCount}`,
    `- Inline PowerPoint equations: ${result.inlineNativeEquationCount} converted / ${result.inlineNativeEquationExpectedCount} expected`,
    `- Inline equation markers: ${result.inlineNativeEquationMarkerCount}`,
    `- Inline equation markers left: ${result.inlineNativeEquationMarkersLeft}`,
    `- Native equation XML elements: ${result.nativeEquationXmlCount}`,
    `- Equation registry: ${result.nativeEquationRegistryPath ? `\`${result.nativeEquationRegistryPath}\`` : "not found"}`,
    "- Normal text was reconstructed as editable PowerPoint text boxes.",
    "- Cards, flows, equations, and comparison columns were reconstructed with editable PowerPoint shapes and text.",
    "- No HTML screenshots or full-slide raster images were used.",
    "",
    "### Visual Refinements Applied",
    "",
    "- Updated shared design tokens to match the current HTML palette: white/soft gray surfaces, dark slate title text, blue primary accent, and red warning accent.",
    `- Set PPTX slide background to \`#${result.slideBackgroundColor}\`. Override with \`PPTX_SLIDE_BACKGROUND=#RRGGBB\` when running the converter.`,
    `- Rebuilt the shared header as bold dark title, blue subtitle when \`.lead\` exists, then a ${titleRule.widthPt}pt shadowed underline.`,
    "- Extended HTML parsing and PPTX reconstruction for `.text-block`, `.key-line`, `.flow`, `.v-flow`, `.number-card`, `.hero`, `.next-note`, and `.card-title`.",
    "- Rebuilt lead text, text blocks, cards, flows, vertical flows, equations, and notes as editable PowerPoint text and shapes.",
    `- Set default body text line spacing to \`lineSpacingMultiple: ${typography.lineSpacingMultiple}\`, matching PowerPoint's Multiple 1.3 setting.`,
    "- Preserved the updated slide count from `slide_data.json` instead of assuming a fixed seven-slide deck.",
    "- Selected renderers from parsed slide structure instead of fixed slide numbers.",
    "- Preserved equation-plus-card slides, equation-plus-flow slides, vertical agenda flows, and bottom key-line notes.",
    "",
    "### Rendered Layouts",
    "",
    ...slideLines,
    "",
    "### Generation Notes",
    "",
    result.nativeEquationCount + result.inlineNativeEquationCount > 0
      ? "- Registered equation boxes and inline equation markers were converted to native PowerPoint Office Math objects; image fallback was not used."
      : "- Equation boxes were rendered as editable text; complex equation image fallback was not used.",
    `- Slide title rules are placed below the blue subtitle when a \`.lead\` exists, otherwise directly below the title; they use \`${titleRule.color}\` at ${titleRule.widthPt}pt with a translucent offset shadow line \`${titleRule.shadow.color}\`.`,
    "- The title underline shadow is rendered as a separate line instead of a PowerPoint line-shadow effect because PowerPoint COM rejected PPTX files containing `outerShdw` on line shapes.",
    "- Flow arrows were rendered as editable line shapes with arrowheads.",
    "- Two-column card slides were rendered as editable cards with source-matching accent fills.",
    "- Bottom `.key-line`, `.note`, and `.next-note` blocks were preserved as editable text regions.",
    "- Dense comparison text uses smaller readable text to avoid overlap.",
    `- Source files under \`${data.source.html}\` were not modified.`,
    "",
    "### Line Spacing Defaults",
    "",
    `- Added \`lineSpacingMultiple: ${typography.lineSpacingMultiple}\` as the default for body-like PowerPoint text boxes.`,
    "- Applied to body paragraphs, lead text, bullet lists, card body text, comparison column bullets, horizontal flow items, vertical flow body text, notes, and rich text boxes.",
    "- Excluded titles, standalone equation boxes, card headers, card numbers, short labels, and arrow labels because these are single-line display elements or compact navigation labels.",
    "- Replaced fixed body `lineSpacing` values: none found in project source.",
    "- `paraSpaceBefore` / `paraSpaceAfter` are not used as a substitute for body line spacing.",
    "- Manual PowerPoint/PDF review should focus on Slides 2, 4, 6, 7, and 8 because they contain dense cards or flow text that may become taller with 1.3x line spacing.",
    ""
  ];

  if (result.warnings.length > 0) {
    section.push("### Warnings", "", ...result.warnings.map((warning) => `- ${warning}`), "");
  }

  await writeFile(reportPath, `${base}\n\n${section.join("\n")}`, "utf8");
}

export async function generatePptx(options: GenerationOptions = {}): Promise<GenerationResult> {
  const slideDataPath = options.slideDataPath ?? "slide_data.json";
  const outputPath = options.outputPath ?? outputPptxPath;
  const reportPath = options.reportPath ?? fixReportPath;
  const slideBackgroundColor = resolveSlideBackgroundColor(options);
  const data = await readSlideData(slideDataPath);
  const warnings = validateSlideData(data);
  const PptxGen = await loadPptxConstructor();
  const pptx = new PptxGen();

  pptx.layout = slideCanvas.layout;
  pptx.author = "Codex";
  pptx.company = "slide_project";
  pptx.subject = "Editable reconstruction from Gemini HTML slides";
  pptx.title = "Gemini HTML Slide Reconstruction";
  pptx.theme = {
    headFontFace: fonts.sans,
    bodyFontFace: fonts.sans,
    lang: "ja-JP"
  };

  for (const slideData of data.slides) {
    const slide = pptx.addSlide();
    renderSlide(slide, slideData, { backgroundColor: slideBackgroundColor });
  }

  await mkdir(dirname(resolve(process.cwd(), outputPath)), { recursive: true });
  await pptx.writeFile({ fileName: resolve(process.cwd(), outputPath), compression: true });
  const nativeEquationResult = await applyNativeEquationsToPptx({
    pptxPath: outputPath,
    slideData: data
  });
  warnings.push(...nativeEquationResult.warnings);

  const fileStats = await stat(resolve(process.cwd(), outputPath));
  const result: GenerationResult = {
    outputPath,
    slideCount: data.slides.length,
    fileSizeBytes: fileStats.size,
    slideBackgroundColor,
    warnings,
    nativeEquationExpectedCount: nativeEquationResult.expectedCount,
    nativeEquationMarkerCount: nativeEquationResult.markerCount,
    nativeEquationCount: nativeEquationResult.replacementCount,
    inlineNativeEquationExpectedCount: nativeEquationResult.inlineExpectedCount,
    inlineNativeEquationMarkerCount: nativeEquationResult.inlineMarkerCount,
    inlineNativeEquationCount: nativeEquationResult.inlineReplacementCount,
    inlineNativeEquationMarkersLeft: nativeEquationResult.inlineMarkersLeft,
    nativeEquationXmlCount: nativeEquationResult.nativeEquationCount
  };
  if (nativeEquationResult.registryPath) {
    result.nativeEquationRegistryPath = nativeEquationResult.registryPath;
  }

  await updateFixReport(data, result, reportPath);
  return result;
}

export async function createPptxProbe(): Promise<string> {
  await loadPptxConstructor();
  return "PptxGenJS is available.";
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return Boolean(entry && import.meta.url === pathToFileURL(entry).href);
}

if (isMainModule()) {
  const paths = currentChapterPaths();
  const result = await generatePptx({
    slideDataPath: paths.slideDataPath,
    outputPath: paths.deckPptxPath,
    reportPath: paths.fixReportPath
  });
  console.log(`Generated ${result.outputPath}`);
  console.log(`Slides: ${result.slideCount}`);
  console.log(`Size: ${result.fileSizeBytes} bytes`);
  console.log(`Slide background: #${result.slideBackgroundColor}`);
  if (result.warnings.length > 0) {
    console.log("Warnings:");
    for (const warning of result.warnings) {
      console.log(`- ${warning}`);
    }
  }
}
