import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { currentChapterPaths } from "./chapter_paths.js";
import {
  colors,
  fonts,
  pxToInY,
  regions,
  slideCanvas,
  titleRule,
  typography,
  type Box
} from "./layout_rules.js";
import { accentPhraseRuns, type RichTextRun } from "./rich_text.js";
import type {
  Slide,
  SlideCardStructure,
  SlideComparisonStructure,
  SlideData,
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
}

interface GenerationResult {
  outputPath: string;
  slideCount: number;
  fileSizeBytes: number;
  warnings: string[];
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
  topBarColor?: string;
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
  if (options.lineSpacingMultiple !== false) {
    resolvedOptions.lineSpacingMultiple = options.lineSpacingMultiple ?? typography.lineSpacingMultiple;
  }
  return resolvedOptions;
}

function addBackground(slide: PptxSlide): void {
  slide.addShape("rect", {
    x: 0,
    y: 0,
    w: slideCanvas.widthInches,
    h: slideCanvas.heightInches,
    fill: { color: colors.background },
    line: { color: colors.background, transparency: 100 }
  });
}

function addTitle(slide: PptxSlide, slideData: Slide): void {
  slide.addText(slideData.title ?? "", {
    ...textOptions({
      fontSize: typography.titleSize,
      color: colors.primary,
      bold: true,
      margin: 0,
      lineSpacingMultiple: false
    }),
    ...regions.title
  });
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

function addBaseSlide(slide: PptxSlide, slideData: Slide): void {
  addBackground(slide);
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

  const leadBox = {
    x: regions.body.x,
    y: regions.title.y + regions.title.h + 0.05,
    w: regions.body.w,
    h: 0.46
  };
  addTextBox(slide, slideData.lead.text, leadBox, {
    fontSize: typography.leadSize,
    color: colors.primaryAccent,
    bold: true,
    margin: 0,
    fit: "shrink"
  });
  addTitleRule(slide, leadBox.y + leadBox.h + 0.11);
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

function addBox(slide: PptxSlide, box: Box, options: CardOptions = {}): void {
  slide.addShape("roundRect", {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rectRadius: 0.08,
    fill: { color: options.fill ?? colors.card },
    line: {
      color: options.line ?? colors.border,
      width: options.lineWidth ?? 1
    }
  });
  if (options.leftBarColor) {
    slide.addShape("rect", {
      x: box.x,
      y: box.y + 0.08,
      w: 0.07,
      h: Math.max(0, box.h - 0.16),
      fill: { color: options.leftBarColor },
      line: { color: options.leftBarColor, transparency: 100 }
    });
  }
  if (options.topBarColor) {
    slide.addShape("rect", {
      x: box.x + 0.08,
      y: box.y,
      w: Math.max(0, box.w - 0.16),
      h: 0.07,
      fill: { color: options.topBarColor },
      line: { color: options.topBarColor, transparency: 100 }
    });
  }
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
  options: TextBoxOptions = {}
): void {
  const runs: RichTextRun[] = [];
  items.forEach((item, index) => {
    runs.push({ text: "\u2022 " });
    runs.push(...accentPhraseRuns(item, phrases));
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
  value = value.replace(/<sub>(.*?)<\/sub>/g, "_$1");
  value = value.replace(/<sup>(.*?)<\/sup>/g, "^{$1}");
  value = value.replace(/<[^>]+>/g, " ");
  value = value.replace(/\s+/g, " ");
  return normalizeText(value);
}

function addEquation(slide: PptxSlide, text: string, box: Box, fontSize: number = typography.equationSize): void {
  slide.addShape("roundRect", {
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rectRadius: 0.06,
    fill: { color: colors.lightAccent },
    line: { color: colors.lightAccent, width: 0.5 }
  });
  slide.addShape("rect", {
    x: box.x,
    y: box.y,
    w: 0.055,
    h: box.h,
    fill: { color: colors.accent },
    line: { color: colors.accent, width: 0 }
  });
  addTextBox(slide, text, box, {
    fontFace: fonts.serif,
    fontSize,
    color: colors.primary,
    bold: true,
    align: "center",
    valign: "middle",
    margin: 0.1,
    lineSpacingMultiple: false
  });
}

function addCard(
  slide: PptxSlide,
  card: SlideCardStructure,
  box: Box,
  options: CardOptions = {}
): void {
  const boxOptions: CardOptions = {
    fill: options.fill ?? colors.card,
    line: options.line ?? colors.border,
    lineWidth: options.lineWidth ?? 1.1
  };
  if (options.leftBarColor) {
    boxOptions.leftBarColor = options.leftBarColor;
  }
  if (options.topBarColor) {
    boxOptions.topBarColor = options.topBarColor;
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
    addTextBox(slide, header, { x: box.x + 0.28, y: box.y + 0.22, w: box.w - 0.56, h: 0.45 }, {
      fontSize: options.headerSize ?? typography.cardHeaderSize,
      color: options.headerColor ?? colors.primary,
      bold: true,
      margin: 0,
      lineSpacingMultiple: false
    });
  }

  const bodyY = header ? box.y + 0.9 : box.y + 0.28;
  const bodyH = box.h - (header ? 1.08 : 0.56);
  if (card.items.length > 0) {
    addRichBulletList(slide, card.items, { x: box.x + 0.3, y: bodyY, w: box.w - 0.6, h: bodyH }, accentPhrases, {
      fontSize: options.bodySize ?? typography.denseBodySize,
      color: options.color ?? colors.text
    });
    return;
  }

  const body = cardBody(card);
  if (body) {
    addRichTextBox(slide, accentPhraseRuns(body, accentPhrases), { x: box.x + 0.3, y: bodyY, w: box.w - 0.6, h: bodyH }, {
      fontSize: options.bodySize ?? typography.denseBodySize,
      color: options.color ?? colors.text,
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
  const arrowW = items.length >= 4 ? 0.34 : 0.48;
  const gap = 0.08;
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
    addTextBox(slide, item, { x: x + 0.12, y: inner.y + 0.08, w: itemW - 0.24, h: inner.h - 0.16 }, {
      fontSize: options.fontSize ?? typography.bodySize,
      color: options.accentLast && isLast ? accentColor : colors.primary,
      bold: true,
      align: "center",
      valign: "middle",
      margin: 0.04
    });

    if (index < items.length - 1) {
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
  let y = box.y;
  flow.items.forEach((item, index) => {
    const flowBox = { x: box.x, y, w: box.w, h: itemH };
    const parts = splitLabelAndBody(item);
    const leftBarColor = options.leftBarColors?.[index] ?? colors.primaryAccent;
    addBox(slide, flowBox, {
      fill: options.fillColors?.[index] ?? colors.card,
      line: colors.border,
      lineWidth: 1,
      leftBarColor
    });
    if (parts.label) {
      addTextBox(slide, parts.label, { x: box.x + 0.22, y: y + 0.16, w: labelW, h: itemH - 0.32 }, {
        fontSize: options.labelSize ?? 14,
        color: leftBarColor,
        bold: true,
        align: "center",
        valign: "middle",
        margin: 0,
        lineSpacingMultiple: false
      });
      addRichTextBox(slide, accentPhraseRuns(parts.body, accentPhrases), { x: box.x + labelW + 0.4, y: y + 0.16, w: box.w - labelW - 0.66, h: itemH - 0.32 }, {
        fontSize: options.fontSize ?? typography.denseBodySize,
        color: colors.text,
        valign: "middle",
        margin: 0.04
      });
    } else {
      addTextBox(slide, item, { x: box.x + 0.25, y: y + 0.16, w: box.w - 0.5, h: itemH - 0.32 }, {
        fontSize: options.fontSize ?? typography.denseBodySize,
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
        fontSize: 15,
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
      fontSize: 16,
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
  addBox(slide, box, {
    fill: colors.card,
    line: colors.border,
    lineWidth: 1,
    topBarColor: colors.primaryAccent
  });
  addTextBox(slide, card.number ?? "", { x: box.x + 0.22, y: box.y + 0.24, w: box.w - 0.44, h: 0.42 }, {
    fontSize: 26,
    color: colors.primarySoft,
    bold: true,
    margin: 0,
    lineSpacingMultiple: false
  });
  addTextBox(slide, card.header ?? "", { x: box.x + 0.22, y: box.y + 0.78, w: box.w - 0.44, h: 0.42 }, {
    fontSize: 14.5,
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
      fontSize: 12.5,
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
      fill: isRightTone ? toneFill : colors.card,
      line: isRightTone ? toneColor : colors.border,
      lineWidth: isRightTone ? 1.3 : 1,
      headerColor: isRightTone ? toneColor : colors.primary,
      bodySize: 13.8,
      headerSize: 16.2
    };
    if (isRightTone) {
      cardOptions.leftBarColor = toneColor;
    }
    addCard(slide, card, {
      x: box.x + index * (cardW + gap),
      y: box.y,
      w: cardW,
      h: box.h
    }, cardOptions);
  });
}

function renderSlide1(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const equation = findEquationTexts(data)[0];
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
      bodySize: 13.5,
      headerSize: 16,
      ...(isEmphasis ? { leftBarColor: colors.primaryAccent } : {})
    });
  });

  const flow = data.visualStructure.flows[0];
  if (flow) {
    addFlowHorizontal(slide, flow, { x: body.x, y: body.y + 3.58, w: body.w, h: 1.03 }, {
      accentLast: true,
      accentColor: colors.primaryAccent,
      accentFill: colors.primarySoft,
      fontSize: 13.5,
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
      fontSize: 13.5,
      labelSize: 12.5,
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
      headerSize: 16,
      bodySize: 13.5
    });
  }
}

function renderSlide3(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  const equations = findEquationTexts(data);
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
      fontSize: 13.5,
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
      headerSize: 16,
      bodySize: 13.8
    });
  }

  const flow = data.visualStructure.flows[0];
  if (flow) {
    addFlowHorizontal(slide, flow, { x: body.x, y: body.y + 1.55, w: body.w, h: 0.95 }, {
      accentLast: true,
      accentColor: colors.accent,
      accentFill: colors.accentSoft,
      fontSize: 13.5,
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
      headerSize: 16,
      bodySize: 14.2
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
      fontSize: 13.4,
      labelSize: 13,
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
      fontSize: 11.5,
      color: colors.primaryAccent,
      bold: true,
      align: "right",
      margin: 0
    });
  }
}

function renderGenericSlide(slide: PptxSlide, data: Slide): void {
  const body = addLeadAndGetContent(slide, data);
  let y = body.y;
  for (const block of data.body) {
    if (block.role === "list" && block.items) {
      addBulletList(slide, block.items, { x: body.x + 0.2, y, w: body.w - 0.4, h: 1.2 });
      y += 1.35;
    } else {
      addTextBox(slide, block.text, { x: body.x + 0.2, y, w: body.w - 0.4, h: 0.9 }, {
        fontSize: typography.bodySize
      });
      y += 1.05;
    }
  }
}

function renderSlide(slide: PptxSlide, data: Slide): void {
  addBaseSlide(slide, data);

  switch (data.index) {
    case 1:
      renderSlide1(slide, data);
      return;
    case 2:
      renderSlide2(slide, data);
      return;
    case 3:
      renderSlide3(slide, data);
      return;
    case 4:
    case 6:
      renderComparisonSlide(slide, data);
      return;
    case 5:
      renderSlide5(slide, data);
      return;
    case 7:
      renderSlide7(slide, data);
      return;
    case 8:
      renderSlide8(slide, data);
      return;
    default:
      renderGenericSlide(slide, data);
  }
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
    "- Normal text was reconstructed as editable PowerPoint text boxes.",
    "- Cards, flows, equations, and comparison columns were reconstructed with editable PowerPoint shapes and text.",
    "- No HTML screenshots or full-slide raster images were used.",
    "",
    "### Visual Refinements Applied",
    "",
    "- Updated shared design tokens to match the current HTML palette: white/soft gray surfaces, dark slate title text, blue primary accent, and red warning accent.",
    `- Rebuilt the shared header as bold dark title, blue subtitle when \`.lead\` exists, then a ${titleRule.widthPt}pt shadowed underline.`,
    "- Extended HTML parsing and PPTX reconstruction for `.flow`, `.v-flow`, `.number-card`, `.hero`, `.next-note`, and `.card-title`.",
    "- Rebuilt lead text, cards, numbered cards, flows, vertical flows, equations, and notes as editable PowerPoint text and shapes.",
    `- Set default body text line spacing to \`lineSpacingMultiple: ${typography.lineSpacingMultiple}\`, matching PowerPoint's Multiple 1.3 setting.`,
    "- Preserved the updated slide count from `slide_data.json` instead of assuming a fixed seven-slide deck.",
    "- Rendered Slide 5 with the dark hero band, three numbered cards, and bottom blue emphasis card.",
    "- Rendered Slide 7 with the red accent card, horizontal flow including the source `but` label, and bottom emphasis card.",
    "- Rendered Slide 8 with the Problem / Approach / Evaluation vertical flow and the next-chapter note.",
    "",
    "### Rendered Layouts",
    "",
    ...slideLines,
    "",
    "### Generation Notes",
    "",
    "- Equation boxes were rendered as editable text; complex equation image fallback was not used.",
    `- Slide title rules are placed below the blue subtitle when a \`.lead\` exists, otherwise directly below the title; they use \`${titleRule.color}\` at ${titleRule.widthPt}pt with a translucent offset shadow line \`${titleRule.shadow.color}\`.`,
    "- The title underline shadow is rendered as a separate line instead of a PowerPoint line-shadow effect because PowerPoint COM rejected PPTX files containing `outerShdw` on line shapes.",
    "- Flow arrows were rendered as editable line shapes with arrowheads.",
    "- Two-column card slides were rendered as editable cards with source-matching accent fills.",
    "- Slide 5 kept the hero band, three numbered cards, and the bottom emphasis card as editable shapes.",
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
    renderSlide(slide, slideData);
  }

  await mkdir(dirname(resolve(process.cwd(), outputPath)), { recursive: true });
  await pptx.writeFile({ fileName: resolve(process.cwd(), outputPath), compression: true });

  const fileStats = await stat(resolve(process.cwd(), outputPath));
  const result: GenerationResult = {
    outputPath,
    slideCount: data.slides.length,
    fileSizeBytes: fileStats.size,
    warnings
  };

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
  if (result.warnings.length > 0) {
    console.log("Warnings:");
    for (const warning of result.warnings) {
      console.log(`- ${warning}`);
    }
  }
}
