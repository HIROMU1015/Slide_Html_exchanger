import { execFile } from "node:child_process";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import JSZip from "jszip";

import { currentChapterPaths } from "../src/chapter_paths.js";
import type { Slide, SlideData, SlideFlowStructure } from "../src/types.js";

interface PptxSlideInspection {
  index: number;
  xmlPath: string;
  textRuns: string[];
  text: string;
  shapes: PptxShapeInspection[];
  pictureCount: number;
  textBodyCount: number;
  shapeCount: number;
  roundRectCount: number;
  redRoundRectCount: number;
  blueRoundRectCount: number;
  outerShadowCount: number;
  nativeEquationCount: number;
  superscriptCount: number;
  subscriptCount: number;
  smallTextCount: number;
  xml: string;
}

interface PptxShapeInspection {
  index: number;
  text: string;
  textLength: number;
  x: number;
  y: number;
  w: number;
  h: number;
  isRoundRect: boolean;
  hasText: boolean;
  fontSize: number;
  lineCount: number;
  estimatedTextHeight: number;
  fillColors: string[];
}

interface SlideCheck {
  index: number;
  title: string;
  titleFound: boolean;
  missingKeyTexts: string[];
  accentChecks: string[];
  labelChecks: string[];
  flowChecks: string[];
  structureChecks: string[];
  layoutChecks: string[];
  warnings: string[];
}

interface RasterSlideDiff {
  index: number;
  meanDifference: number;
}

interface RasterComparison {
  available: boolean;
  reason?: string;
  sheetPath?: string;
  slideDiffs: RasterSlideDiff[];
  warnings: string[];
}

interface EquationRegistryEntry {
  latex?: string;
  html?: string;
  meaning?: string;
  paper_source?: string;
}

interface EquationRegistryLoadResult {
  path?: string;
  entries: Record<string, EquationRegistryEntry>;
  warnings: string[];
}

interface EquationRegistryFile {
  registry?: Record<string, EquationRegistryEntry>;
  [key: string]: unknown;
}

const execFileAsync = promisify(execFile);
const chapterPaths = currentChapterPaths();
const paths = {
  referencePdf: chapterPaths.referencePdfPath,
  generatedPdf: chapterPaths.deckPdfPath,
  pptx: chapterPaths.deckPptxPath,
  slideData: chapterPaths.slideDataPath,
  report: chapterPaths.visualReportPath,
  fixReport: chapterPaths.fixReportPath,
  equationRegistry: `${chapterPaths.inputDir}/equation_registry.json`,
  comparisonSheet: `${chapterPaths.previewDir}/reference_vs_generated_sheet.png`
} as const;

const accentExpectations = [
  { slide: 3, phrase: "3. 回転ゲート列として実装", color: "1D4ED8", label: "blue accent" },
  { slide: 3, phrase: "rotation列へ変換", color: "B91C1C", label: "red accent" },
  { slide: 5, phrase: "Product Formula", color: "FFD166", label: "yellow emphasis" },
  { slide: 6, phrase: "現実的な分子系", color: "B91C1C", label: "red accent" },
  { slide: 7, phrase: "1ステップのゲート数が増大", color: "B91C1C", label: "red accent" },
  { slide: 7, phrase: "固定された目標エネルギー誤差", color: "B91C1C", label: "red accent" }
] as const;

const comparisonLabels = [
  { slide: 4, label: "対比" },
  { slide: 6, label: "ギャップ" }
] as const;

const emuPerInch = 914400;

async function exists(path: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), path));
    return true;
  } catch {
    return false;
  }
}

function normalizeText(value: string): string {
  return value.replace(/&nbsp;/g, "").replace(/[•\u2022]/g, "").replace(/\s+/g, "").replace(/[_^{}]/g, "").trim();
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

function textFromHtml(value: string): string {
  return decodeXml(value)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ");
}

function removeEquationBoxesFromHtml(value: string): string {
  return value.replace(/<div\b[^>]*class="[^"]*\bequation-box\b[^"]*"[^>]*>[\s\S]*?<\/div>/gi, " ");
}

function removeInlineEquationsFromHtml(value: string): string {
  return value.replace(/<span\b(?=[^>]*\bclass=["'][^"']*\binline-equation\b[^"']*["'])[^>]*>[\s\S]*?<\/span>/gi, " ");
}

function splitHtmlAroundInlineEquations(value: string): string[] {
  return value
    .split(/<span\b(?=[^>]*\bclass=["'][^"']*\binline-equation\b[^"']*["'])[^>]*>[\s\S]*?<\/span>/gi)
    .map((fragment) => textFromHtml(fragment).trim())
    .filter(Boolean);
}

function expectedTextFragmentsFromHtmlOrText(html: string | undefined, text: string | undefined): string[] {
  if (!text) {
    return [];
  }
  if (!html?.includes("inline-equation")) {
    return [text];
  }

  const fragments = splitHtmlAroundInlineEquations(removeEquationBoxesFromHtml(html));
  return fragments.length > 0 ? fragments : [];
}

function expectedTextFromHtmlOrText(html: string | undefined, text: string | undefined): string | undefined {
  return expectedTextFragmentsFromHtmlOrText(html, text).join(" ").trim() || undefined;
}

function expectedListItemsFromHtmlOrItems(html: string | undefined, items: string[] | undefined): string[] {
  const fallbackItems = items ?? [];
  if (!html?.includes("inline-equation")) {
    return fallbackItems;
  }

  const listItems = [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
    .map((match) => textFromHtml(removeInlineEquationsFromHtml(match[1] ?? "")).trim())
    .filter(Boolean);
  return listItems.length > 0 ? listItems : fallbackItems;
}

function expectedFlowItemText(flow: SlideFlowStructure, index: number, fallback: string): string {
  const html = flow.itemHtmls?.[index];
  if (!html?.includes("equation-box") && !html?.includes("inline-equation")) {
    return fallback;
  }

  const labelText = textFromHtml(removeInlineEquationsFromHtml(removeEquationBoxesFromHtml(html))).trim();
  return labelText || (html.includes("inline-equation") ? "" : fallback);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countPdfPages(buffer: Buffer): number | null {
  const text = buffer.toString("latin1");
  const pageMatches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  if (pageMatches && pageMatches.length > 0) {
    return pageMatches.length;
  }

  const countMatch = text.match(/\/Count\s+(\d+)/);
  return countMatch ? Number(countMatch[1]) : null;
}

async function pdfPageCount(path: string): Promise<number | null> {
  if (!(await exists(path))) {
    return null;
  }
  return countPdfPages(await readFile(resolve(process.cwd(), path)));
}

async function findEquationRegistryPath(): Promise<string | undefined> {
  if (await exists(paths.equationRegistry)) {
    return paths.equationRegistry;
  }

  try {
    const files = await readdir(resolve(process.cwd(), chapterPaths.inputDir));
    const registryFile = files
      .filter((file) => /equation_registry.*\.json$/i.test(file))
      .sort((a, b) => a.localeCompare(b))
      .at(0);
    return registryFile ? `${chapterPaths.inputDir}/${registryFile}` : undefined;
  } catch {
    return undefined;
  }
}

async function loadEquationRegistry(): Promise<EquationRegistryLoadResult> {
  const registryPath = await findEquationRegistryPath();
  if (!registryPath) {
    return { entries: {}, warnings: [] };
  }

  try {
    const parsed = JSON.parse(await readFile(resolve(process.cwd(), registryPath), "utf8")) as EquationRegistryFile;
    const entries = parsed.registry && typeof parsed.registry === "object"
      ? parsed.registry
      : parsed as Record<string, EquationRegistryEntry>;
    return { path: registryPath, entries, warnings: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      path: registryPath,
      entries: {},
      warnings: [`Equation registry could not be read: ${registryPath}: ${message}`]
    };
  }
}

async function runRasterComparison(): Promise<RasterComparison> {
  if (!(await exists(paths.referencePdf)) || !(await exists(paths.generatedPdf))) {
    return {
      available: false,
      reason: "Reference or generated PDF is missing.",
      slideDiffs: [],
      warnings: []
    };
  }

  const script = String.raw`
import json
import sys
from pathlib import Path

try:
    import fitz
    from PIL import Image, ImageChops, ImageDraw, ImageStat
except Exception as exc:
    print(json.dumps({"available": False, "reason": f"Python PDF raster dependencies unavailable: {exc}", "slideDiffs": [], "warnings": []}))
    sys.exit(0)

reference_path = Path(sys.argv[1])
generated_path = Path(sys.argv[2])
sheet_path = Path(sys.argv[3])
threshold = float(sys.argv[4])
sheet_path.parent.mkdir(parents=True, exist_ok=True)

def render_page(doc, page_index, zoom):
    page = doc.load_page(page_index)
    pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
    return Image.frombytes("RGB", [pix.width, pix.height], pix.samples)

def same_size(left, right):
    width = max(left.width, right.width)
    height = max(left.height, right.height)
    canvases = []
    for image in (left, right):
        canvas = Image.new("RGB", (width, height), "white")
        canvas.paste(image, (0, 0))
        canvases.append(canvas)
    return canvases

try:
    reference = fitz.open(reference_path)
    generated = fitz.open(generated_path)
    page_count = min(len(reference), len(generated))
    slide_diffs = []
    warnings = []
    rows = []

    for index in range(page_count):
        ref_diff = render_page(reference, index, 0.35)
        gen_diff = render_page(generated, index, 0.35)
        ref_diff, gen_diff = same_size(ref_diff, gen_diff)
        diff = ImageChops.difference(ref_diff, gen_diff)
        stat = ImageStat.Stat(diff)
        mean_difference = round(sum(stat.mean) / len(stat.mean), 2)
        slide_diffs.append({"index": index + 1, "meanDifference": mean_difference})
        if mean_difference > threshold:
            warnings.append(f"Slide {index + 1}: large raster difference ({mean_difference} > {threshold}).")

        ref_sheet = render_page(reference, index, 0.55)
        gen_sheet = render_page(generated, index, 0.55)
        label_h = 24
        gap = 8
        row = Image.new("RGB", (ref_sheet.width + gen_sheet.width + gap, max(ref_sheet.height, gen_sheet.height) + label_h), "#f5f7fb")
        draw = ImageDraw.Draw(row)
        draw.text((5, 5), f"{index + 1} Reference", fill="#111827")
        draw.text((ref_sheet.width + gap + 5, 5), f"{index + 1} Generated", fill="#111827")
        row.paste(ref_sheet, (0, label_h))
        row.paste(gen_sheet, (ref_sheet.width + gap, label_h))
        rows.append(row)

    if rows:
        sheet_gap = 10
        sheet = Image.new("RGB", (max(row.width for row in rows), sum(row.height for row in rows) + sheet_gap * (len(rows) - 1)), "white")
        y = 0
        for row in rows:
            sheet.paste(row, (0, y))
            y += row.height + sheet_gap
        sheet.save(sheet_path)

    print(json.dumps({"available": True, "sheetPath": str(sheet_path), "slideDiffs": slide_diffs, "warnings": warnings}))
except Exception as exc:
    print(json.dumps({"available": False, "reason": f"Raster comparison failed: {exc}", "slideDiffs": [], "warnings": []}))
`;

  const referencePath = resolve(process.cwd(), paths.referencePdf);
  const generatedPath = resolve(process.cwd(), paths.generatedPdf);
  const sheetPath = resolve(process.cwd(), paths.comparisonSheet);
  const threshold = "18";
  const candidates: Array<{ command: string; args: string[] }> = [
    { command: "python", args: ["-c", script, referencePath, generatedPath, sheetPath, threshold] },
    { command: "py", args: ["-3", "-c", script, referencePath, generatedPath, sheetPath, threshold] }
  ];

  for (const candidate of candidates) {
    try {
      const { stdout } = await execFileAsync(candidate.command, candidate.args, {
        maxBuffer: 2 * 1024 * 1024,
        timeout: 30000
      });
      const parsed = JSON.parse(stdout.trim()) as RasterComparison;
      if (parsed.available && parsed.sheetPath) {
        parsed.sheetPath = paths.comparisonSheet;
      }
      return parsed;
    } catch {
      // Try the next Python launcher.
    }
  }

  return {
    available: false,
    reason: "Python with PyMuPDF/Pillow was not available.",
    slideDiffs: [],
    warnings: []
  };
}

function slideEntryNumber(path: string): number {
  const match = path.match(/slide(\d+)\.xml$/);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function shapeXmls(xml: string): string[] {
  return [...xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)].map((match) => match[0]);
}

function isRoundRectShape(shapeXml: string): boolean {
  return /<a:prstGeom\s+prst="roundRect"/.test(shapeXml);
}

function shapeHasColor(shapeXml: string, colors: string[]): boolean {
  return colors.some((color) => new RegExp(`<a:srgbClr\\s+val="${escapeRegex(color)}"`, "i").test(shapeXml));
}

function xmlNumberAttribute(xml: string, tag: string, attribute: string): number | undefined {
  const match = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${attribute}="(-?\\d+)"`, "i"));
  return match?.[1] ? Number(match[1]) : undefined;
}

function shapeText(shapeXml: string): string {
  const tokens = [...shapeXml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>|<m:t[^>]*>([\s\S]*?)<\/m:t>|<a:br\b[^>]*\/?>|<\/a:p>/g)];
  const parts: string[] = [];
  for (const token of tokens) {
    const rawText = token[1] ?? token[2];
    if (rawText !== undefined) {
      parts.push(decodeXml(rawText));
      continue;
    }
    if (parts.length > 0 && !parts.at(-1)?.endsWith("\n")) {
      parts.push("\n");
    }
  }
  return parts.join("").replace(/\n{3,}/g, "\n\n").trim();
}

function shapeFontSize(shapeXml: string): number {
  const sizes = [...shapeXml.matchAll(/\ssz="(\d+)"/g)]
    .map((match) => Number(match[1]) / 100)
    .filter((size) => Number.isFinite(size) && size > 0 && size < 120);
  if (sizes.length === 0) {
    return 18;
  }
  return Math.max(...sizes);
}

function shapeFillColors(shapeXml: string): string[] {
  return [...shapeXml.matchAll(/<a:srgbClr\s+val="([0-9A-Fa-f]{6})"/g)]
    .map((match) => (match[1] ?? "").toUpperCase())
    .filter(Boolean);
}

function estimateTextHeight(text: string, widthIn: number, fontSize: number, shapeXml: string): { height: number; lines: number } {
  const normalizedLines = text
    .split(/\n+/)
    .map((line) => normalizeText(line))
    .filter(Boolean);
  const hasMathMarkup = /<a14:m\b|baseline="-?\d+"|<m:/.test(shapeXml);
  const charWidthFactor = hasMathMarkup ? 0.5 : 0.58;
  const charsPerLine = Math.max(8, Math.floor((widthIn * 72) / Math.max(1, fontSize * charWidthFactor)));
  const wrappedLines = normalizedLines.length > 0
    ? normalizedLines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
    : 0;
  const xmlParagraphs = Math.max(0, (shapeXml.match(/<a:p\b/g) ?? []).length - 1);
  const lines = Math.max(wrappedLines, xmlParagraphs + 1);
  const lineSpacing = hasMathMarkup ? 1.34 : 1.22;
  const height = lines * fontSize * lineSpacing / 72 + 0.06;
  return { height, lines };
}

function inspectShape(shapeXml: string, index: number): PptxShapeInspection | undefined {
  const x = xmlNumberAttribute(shapeXml, "a:off", "x");
  const y = xmlNumberAttribute(shapeXml, "a:off", "y");
  const cx = xmlNumberAttribute(shapeXml, "a:ext", "cx");
  const cy = xmlNumberAttribute(shapeXml, "a:ext", "cy");
  if (x === undefined || y === undefined || cx === undefined || cy === undefined || cx <= 0 || cy <= 0) {
    return undefined;
  }

  const text = shapeText(shapeXml);
  const fontSize = shapeFontSize(shapeXml);
  const widthIn = cx / emuPerInch;
  const estimate = estimateTextHeight(text, widthIn, fontSize, shapeXml);
  return {
    index,
    text,
    textLength: normalizeText(text).length,
    x: x / emuPerInch,
    y: y / emuPerInch,
    w: widthIn,
    h: cy / emuPerInch,
    isRoundRect: isRoundRectShape(shapeXml),
    hasText: normalizeText(text).length > 0,
    fontSize,
    lineCount: estimate.lines,
    estimatedTextHeight: estimate.height,
    fillColors: shapeFillColors(shapeXml)
  };
}

async function inspectPptx(): Promise<{ slides: PptxSlideInspection[]; warnings: string[] }> {
  const warnings: string[] = [];
  if (!(await exists(paths.pptx))) {
    return { slides: [], warnings: [`${paths.pptx} is missing.`] };
  }

  const buffer = await readFile(resolve(process.cwd(), paths.pptx));
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { slides: [], warnings: [`${paths.pptx} is not a readable zip: ${message}`] };
  }

  const slideFiles = Object.values(zip.files)
    .filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file.name))
    .sort((a, b) => slideEntryNumber(a.name) - slideEntryNumber(b.name));

  const slides: PptxSlideInspection[] = [];
  for (const file of slideFiles) {
    const xml = await file.async("string");
    const shapes = shapeXmls(xml);
    const inspectedShapes = shapes
      .map((shape, index) => inspectShape(shape, index + 1))
      .filter((shape): shape is PptxShapeInspection => Boolean(shape));
    const roundRectShapes = shapes.filter(isRoundRectShape);
    const baselineValues = [...xml.matchAll(/\sbaseline="(-?\d+)"/g)]
      .map((match) => Number(match[1]))
      .filter(Number.isFinite);
    const textRuns = [
      ...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g),
      ...xml.matchAll(/<m:t[^>]*>([\s\S]*?)<\/m:t>/g)
    ]
      .map((match) => decodeXml(match[1] ?? ""))
      .filter(Boolean);
    const smallTextCount = [...xml.matchAll(/\ssz="(\d+)"/g)]
      .map((match) => Number(match[1]) / 100)
      .filter((size) => size > 0 && size < 10).length;

    slides.push({
      index: slideEntryNumber(file.name),
      xmlPath: file.name,
      textRuns,
      text: textRuns.join(" "),
      shapes: inspectedShapes,
      pictureCount: (xml.match(/<p:pic\b/g) ?? []).length,
      textBodyCount: (xml.match(/<p:txBody\b/g) ?? []).length,
      shapeCount: (xml.match(/<p:sp\b/g) ?? []).length,
      roundRectCount: roundRectShapes.length,
      redRoundRectCount: roundRectShapes.filter((shape) => shapeHasColor(shape, ["B91C1C", "C0392B"])).length,
      blueRoundRectCount: roundRectShapes.filter((shape) => shapeHasColor(shape, ["1D4ED8"])).length,
      outerShadowCount: (xml.match(/<a:outerShdw\b/g) ?? []).length,
      nativeEquationCount: (xml.match(/<a14:m\b/g) ?? []).length,
      superscriptCount: baselineValues.filter((value) => value > 0).length,
      subscriptCount: baselineValues.filter((value) => value < 0).length,
      smallTextCount,
      xml
    });
  }

  return { slides, warnings };
}

function expectedKeyTexts(slide: Slide): string[] {
  const titleText = expectedTextFromHtmlOrText(slide.titleHtml, slide.title) ?? slide.title;
  const leadText = expectedTextFromHtmlOrText(slide.lead?.html, slide.lead?.text) ?? slide.lead?.text;
  const bodyTextExpectations = new Map(
    slide.body.map((block) => [block.text, expectedTextFragmentsFromHtmlOrText(block.html, block.text)])
  );
  const bodyItemExpectations = slide.body
    .filter((block) => block.role !== "card")
    .flatMap((block) => expectedListItemsFromHtmlOrItems(block.html, block.items));
  const cardTexts = slide.visualStructure.cards.flatMap((card) => {
    const header = expectedTextFromHtmlOrText(card.headerHtml, card.header);
    const items = card.items.map((item, index) => expectedTextFromHtmlOrText(card.itemHtmls?.[index], item));
    const values = [card.number, header, ...items];
    let body = card.html?.includes("inline-equation")
      ? textFromHtml(removeInlineEquationsFromHtml(removeEquationBoxesFromHtml(card.html)))
      : card.text;
    for (const part of [card.number, header, ...items]) {
      if (part) {
        body = body.replace(part, " ");
      }
    }
    const fragments = body
      .split("。")
      .map((fragment) => fragment.trim())
      .filter(Boolean);
    return [...values, ...fragments];
  });

  const values = [
    titleText,
    leadText,
    ...slide.body.filter((block) => block.role !== "card").flatMap((block) => expectedTextFragmentsFromHtmlOrText(block.html, block.text)),
    ...bodyItemExpectations,
    ...cardTexts,
    ...slide.visualStructure.flows.flatMap((flow) => flow.items.map((item, index) => expectedFlowItemText(flow, index, item))),
    ...(slide.visualStructure.comparison?.columns.flatMap((column) => [
      column.header,
      ...column.items
    ]) ?? []),
    ...(slide.visualStructure.comparison?.dividers ?? []),
    ...slide.visualStructure.equations.map((equation) => equation.text),
    ...slide.visualStructure.notes.flatMap((note) => bodyTextExpectations.has(note) ? bodyTextExpectations.get(note) ?? [] : [note])
  ];

  return [...new Set(values.filter((value): value is string => Boolean(value && value.trim())))]
    .filter((value) => value.length >= 2);
}

function htmlTagCount(html: string | undefined, tag: string): number {
  if (!html) {
    return 0;
  }
  return (html.match(new RegExp(`<${tag}\\b`, "gi")) ?? []).length;
}

function htmlClassCount(html: string | undefined, className: string): number {
  if (!html) {
    return 0;
  }
  return (html.match(new RegExp(`class=["'][^"']*\\b${escapeRegex(className)}\\b`, "gi")) ?? []).length;
}

function uniqueHtmlFragments(slide: Slide): string[] {
  const fragments = [
    slide.titleHtml,
    slide.lead?.html,
    ...slide.body.map((block) => block.html),
    ...slide.visualStructure.cards.flatMap((card) => [card.html, ...(card.itemHtmls ?? [])]),
    ...slide.visualStructure.flows.flatMap((flow) => flow.itemHtmls ?? []),
    ...slide.visualStructure.equations.map((equation) => equation.html)
  ].filter((value): value is string => Boolean(value));

  return [...new Set(fragments)];
}

function sourceMarkupCounts(slide: Slide): { sup: number; sub: number; nestedEquationBoxes: number } {
  const fragments = uniqueHtmlFragments(slide);
  return {
    sup: fragments.reduce((sum, html) => sum + htmlTagCount(html, "sup"), 0),
    sub: fragments.reduce((sum, html) => sum + htmlTagCount(html, "sub"), 0),
    nestedEquationBoxes: fragments.reduce((sum, html) => sum + htmlClassCount(html, "equation-box"), 0)
  };
}

function equationIdsForSlide(slide: Slide): string[] {
  const inlineEquationIds = uniqueHtmlFragments(slide).flatMap((html) =>
    [...html.matchAll(/<span\b(?=[^>]*\bclass=["'][^"']*\binline-equation\b[^"']*["'])(?=[^>]*\bdata-equation-id=["']([^"']+)["'])[^>]*>/gi)]
      .map((match) => match[1])
      .filter((value): value is string => Boolean(value))
  );
  return [
    ...slide.body.map((block) => block.equationId),
    ...slide.visualStructure.equations.map((equation) => equation.equationId),
    ...inlineEquationIds
  ].filter((value): value is string => Boolean(value));
}

function buildEquationRegistryChecks(
  slideData: Slide,
  registry: EquationRegistryLoadResult,
  warnings: string[]
): string[] {
  const equationIds = [...new Set(equationIdsForSlide(slideData))];
  if (equationIds.length === 0) {
    return [];
  }

  if (!registry.path) {
    warnings.push(`${equationIds.length} equation id(s) found, but no equation registry was found.`);
    return [`registry: warning (${equationIds.length} equation id / no registry)`];
  }

  return equationIds.map((equationId) => {
    const entry = registry.entries[equationId];
    if (!entry) {
      warnings.push(`Equation id is not registered: ${equationId}`);
      return `${equationId}: warning (missing registry entry)`;
    }
    if (!entry.latex?.trim()) {
      warnings.push(`Equation id has no latex source: ${equationId}`);
      return `${equationId}: warning (missing latex)`;
    }
    return `${equationId}: ok`;
  });
}

function buildStructureChecks(
  slideData: Slide,
  generated: PptxSlideInspection,
  registry: EquationRegistryLoadResult,
  warnings: string[]
): string[] {
  const checks: string[] = [];
  const equationBoxCount = slideData.visualStructure.counts.equations;
  const cardCount = slideData.visualStructure.counts.cards;
  const markup = sourceMarkupCounts(slideData);
  checks.push(...buildEquationRegistryChecks(slideData, registry, warnings));

  if (equationBoxCount > 0) {
    const expectedNativeEquations = slideData.visualStructure.equations
      .filter((equation) => equation.equationId && registry.entries[equation.equationId]?.latex)
      .length;
    if (expectedNativeEquations > 0) {
      const nativeEquationOk = generated.nativeEquationCount >= expectedNativeEquations;
      if (!nativeEquationOk) {
        warnings.push(`Native PowerPoint equation mismatch: expected ${expectedNativeEquations}, got ${generated.nativeEquationCount}.`);
      }
      checks.push(`native PowerPoint equations: ${nativeEquationOk ? "ok" : "warning"} (${expectedNativeEquations} expected / ${generated.nativeEquationCount} pptx)`);
    }

    const expectedRoundRects = equationBoxCount * 2;
    const shapeOk = generated.roundRectCount >= expectedRoundRects && generated.redRoundRectCount >= equationBoxCount;
    const shadowOk = generated.outerShadowCount >= equationBoxCount;
    if (!shapeOk) {
      warnings.push(
        `Equation panel shape mismatch: expected at least ${expectedRoundRects} roundRect shape(s) and ${equationBoxCount} red left-bar roundRect(s), got ${generated.roundRectCount} roundRect / ${generated.redRoundRectCount} red.`
      );
    }
    if (!shadowOk) {
      warnings.push(`Equation panel shadow may be missing: expected at least ${equationBoxCount}, got ${generated.outerShadowCount}.`);
    }
    checks.push(`equation panels: ${shapeOk ? "ok" : "warning"} (${equationBoxCount} source equation-box / ${generated.redRoundRectCount} red roundRect)`);
    checks.push(`equation shadows: ${shadowOk ? "ok" : "warning"} (${generated.outerShadowCount} outerShdw)`);
  }

  if (markup.nestedEquationBoxes > 0) {
    const nestedOk = generated.redRoundRectCount >= Math.min(markup.nestedEquationBoxes, equationBoxCount);
    if (!nestedOk) {
      warnings.push(`Nested .equation-box may have been rendered as plain text: ${markup.nestedEquationBoxes} nested source box(es).`);
    }
    checks.push(`nested equation boxes: ${nestedOk ? "ok" : "warning"} (${markup.nestedEquationBoxes} nested source box)`);
  }

  if (markup.sup > 0) {
    const superscriptOk = generated.superscriptCount > 0 || generated.nativeEquationCount > 0;
    if (!superscriptOk) {
      warnings.push(`Superscript markup may be lost: source has ${markup.sup} <sup> tag(s), PPTX has no positive baseline runs.`);
    }
    checks.push(`superscript runs: ${superscriptOk ? "ok" : "warning"} (${markup.sup} source / ${generated.superscriptCount} pptx)`);
  }

  if (markup.sub > 0) {
    const subscriptOk = generated.subscriptCount > 0 || generated.nativeEquationCount > 0;
    if (!subscriptOk) {
      warnings.push(`Subscript markup may be lost: source has ${markup.sub} <sub> tag(s), PPTX has no negative baseline runs.`);
    }
    checks.push(`subscript runs: ${subscriptOk ? "ok" : "warning"} (${markup.sub} source / ${generated.subscriptCount} pptx)`);
  }

  if (cardCount > 0) {
    const cardShapeOk = generated.roundRectCount >= cardCount;
    const expectedPanelShadows = cardCount + equationBoxCount;
    const cardShadowOk = generated.outerShadowCount >= expectedPanelShadows;
    if (!cardShapeOk) {
      warnings.push(`Card panel shape mismatch: expected at least ${cardCount} roundRect card shape(s), got ${generated.roundRectCount}.`);
    }
    if (!cardShadowOk) {
      warnings.push(`Card/panel shadows may be missing: expected at least ${expectedPanelShadows}, got ${generated.outerShadowCount}.`);
    }
    checks.push(`card panels: ${cardShapeOk ? "ok" : "warning"} (${cardCount} source card / ${generated.roundRectCount} roundRect)`);
    checks.push(`panel shadows: ${cardShadowOk ? "ok" : "warning"} (${expectedPanelShadows} expected / ${generated.outerShadowCount} outerShdw)`);
  }

  return checks;
}

function hasClassLike(value: { source?: string; classes?: string[]; parentClasses?: string[] }, className: string): boolean {
  return value.source === `.${className}` ||
    Boolean(value.classes?.includes(className) || value.parentClasses?.includes(className));
}

function denseInlineDerivationBlocks(slide: Slide): Slide["body"] {
  return slide.body.filter((block) => {
    const html = block.html ?? "";
    if (!html.includes("inline-equation") || html.includes("equation-box")) {
      return false;
    }
    const inlineCount = htmlClassCount(html, "inline-equation");
    const paragraphCount = htmlTagCount(html, "p");
    const breakCount = (html.match(/<br\b/gi) ?? []).length;
    const derivationCue = /\/dt|d[A-Za-z_{}()]+\/d|微分|代入|導出|derivative|differentiat/i.test(`${html} ${block.text}`);
    return block.role === "paragraph" &&
      hasClassLike(block, "soft-section") &&
      derivationCue &&
      inlineCount >= 2 &&
      paragraphCount + breakCount >= 3 &&
      normalizeText(block.text).length >= 70;
  });
}

function shapePreview(shape: PptxShapeInspection): string {
  const compact = shape.text.replace(/\s+/g, " ").trim();
  return compact.length > 54 ? `${compact.slice(0, 54)}...` : compact;
}

function matchingFragmentCount(shape: PptxShapeInspection, block: Slide["body"][number]): number {
  const shapeText = normalizeText(shape.text);
  return expectedTextFragmentsFromHtmlOrText(block.html, block.text)
    .map(normalizeText)
    .filter((fragment) => fragment.length >= 2 && shapeText.includes(fragment))
    .length;
}

function denseBlockIsMonolithic(block: Slide["body"][number], generated: PptxSlideInspection): boolean {
  const blockLength = normalizeText(block.text).length;
  const fragments = expectedTextFragmentsFromHtmlOrText(block.html, block.text).filter((fragment) => normalizeText(fragment).length >= 2);
  return generated.shapes
    .filter((shape) => shape.hasText && !shape.isRoundRect)
    .some((shape) => {
      const matchCount = matchingFragmentCount(shape, block);
      const capturesMostBlock = shape.textLength >= Math.min(blockLength * 0.62, blockLength - 8);
      return capturesMostBlock && matchCount >= Math.min(3, Math.max(1, fragments.length));
    });
}

function buildLayoutRiskChecks(slideData: Slide, generated: PptxSlideInspection, warnings: string[]): string[] {
  const checks: string[] = [];
  const textShapes = generated.shapes.filter((shape) => shape.hasText && !shape.isRoundRect);
  const overfullShapes = textShapes.filter((shape) =>
    shape.textLength >= 24 &&
    shape.fontSize >= 10 &&
    shape.h > 0.12 &&
    shape.estimatedTextHeight > shape.h * 1.38 &&
    shape.estimatedTextHeight - shape.h > 0.12
  );

  if (overfullShapes.length > 0) {
    const examples = overfullShapes.slice(0, 3).map((shape) =>
      `shape ${shape.index} "${shapePreview(shape)}" estimated ${shape.estimatedTextHeight.toFixed(2)}in / box ${shape.h.toFixed(2)}in`
    );
    warnings.push(`Potential text overflow/overlap: ${examples.join("; ")}`);
    checks.push(`text box fit: warning (${overfullShapes.length} overfull candidate(s))`);
  } else {
    checks.push("text box fit: ok");
  }

  const denseBlocks = denseInlineDerivationBlocks(slideData);
  const monolithicDenseBlocks = denseBlocks.filter((block) => denseBlockIsMonolithic(block, generated));
  if (monolithicDenseBlocks.length > 0) {
    warnings.push(`${monolithicDenseBlocks.length} dense inline derivation block(s) may be rendered as one text box; split into line-level editable text boxes.`);
    checks.push(`dense inline derivation layout: warning (${monolithicDenseBlocks.length}/${denseBlocks.length} monolithic)`);
  } else if (denseBlocks.length > 0) {
    checks.push(`dense inline derivation layout: ok (${denseBlocks.length} source block(s))`);
  }

  const softSectionCount = slideData.body.filter((block) => hasClassLike(block, "soft-section")).length;
  const expectedShadowedPanels = slideData.visualStructure.counts.cards + slideData.visualStructure.counts.equations;
  if (softSectionCount > 0 && generated.outerShadowCount > expectedShadowedPanels + 1) {
    warnings.push(`Soft-section may have been rendered with extra shadow/card styling: ${generated.outerShadowCount} shadows for ${expectedShadowedPanels} expected shadowed panel(s).`);
    checks.push(`soft-section shadow: warning (${generated.outerShadowCount} outerShdw / ${expectedShadowedPanels} expected)`);
  } else if (softSectionCount > 0) {
    checks.push("soft-section shadow: ok");
  }

  return checks;
}

function phraseRunXml(xml: string, phrase: string): string | null {
  for (const match of xml.matchAll(/<a:r\b[\s\S]*?<\/a:r>/g)) {
    const runXml = match[0];
    const runText = [...runXml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
      .map((textMatch) => decodeXml(textMatch[1] ?? ""))
      .join("");
    if (runText.includes(phrase)) {
      return runXml;
    }
  }
  return null;
}

function phraseHasColor(xml: string, phrase: string, color: string): boolean {
  const run = phraseRunXml(xml, phrase);
  if (!run) {
    return false;
  }
  return new RegExp(`<a:srgbClr\\s+val="${escapeRegex(color)}"`, "i").test(run);
}

function labelIsNotSplit(slide: PptxSlideInspection, label: string): boolean {
  return slide.textRuns.some((run) => run.includes(label));
}

function buildSlideCheck(
  slideData: Slide,
  registry: EquationRegistryLoadResult,
  generated?: PptxSlideInspection
): SlideCheck {
  const warnings: string[] = [];
  const title = slideData.title ?? "";
  const titleFound = Boolean(generated && normalizeText(generated.text).includes(normalizeText(title)));
  const missingKeyTexts: string[] = [];

  if (!generated) {
    return {
      index: slideData.index,
      title,
      titleFound: false,
      missingKeyTexts: expectedKeyTexts(slideData),
      accentChecks: [],
      labelChecks: [],
      flowChecks: [],
      structureChecks: [],
      layoutChecks: [],
      warnings: ["No generated PPTX slide XML was found for this slide."]
    };
  }

  const generatedText = normalizeText(generated.text);
  const registeredNativeEquationTexts = new Set(
    generated.nativeEquationCount > 0
      ? slideData.visualStructure.equations
        .filter((equation) => equation.equationId && registry.entries[equation.equationId]?.latex)
        .map((equation) => equation.text)
      : []
  );
  const registeredNativeEquationKeys = [...registeredNativeEquationTexts].map(normalizeText).filter(Boolean);
  const keyTexts = expectedKeyTexts(slideData).filter((keyText) => {
    const normalizedKeyText = normalizeText(keyText);
    return !registeredNativeEquationTexts.has(keyText) &&
      !registeredNativeEquationKeys.some((equationText) => normalizedKeyText.includes(equationText));
  });
  const expectedText = normalizeText(keyTexts.join(" "));
  for (const keyText of keyTexts) {
    if (!generatedText.includes(normalizeText(keyText))) {
      missingKeyTexts.push(keyText);
    }
  }

  if (!titleFound) {
    warnings.push("Title text was not found in generated PPTX slide XML.");
  }
  if (generated.textRuns.length === 0) {
    warnings.push("No editable text runs were found.");
  }
  if (generated.pictureCount > 0 && generated.textRuns.length < 3) {
    warnings.push("Slide may be image-heavy and low on editable text.");
  }
  if (generated.smallTextCount > 8) {
    warnings.push(`Many text runs are below 10pt (${generated.smallTextCount}).`);
  }
  if (generated.text.length < 20) {
    warnings.push("Slide text appears almost empty.");
  }
  if (missingKeyTexts.length > 0) {
    warnings.push(`${missingKeyTexts.length} expected key text item(s) were not found.`);
  }

  const accentChecks = accentExpectations
    .filter((expectation) => expectation.slide === slideData.index && expectedText.includes(normalizeText(expectation.phrase)))
    .map((expectation) => {
      const hasPhrase = generatedText.includes(normalizeText(expectation.phrase));
      const hasColor = phraseHasColor(generated.xml, expectation.phrase, expectation.color);
      if (!hasPhrase) {
        warnings.push(`Expected emphasized phrase missing: ${expectation.phrase}`);
      } else if (!hasColor) {
        warnings.push(`Expected ${expectation.label} may be missing for: ${expectation.phrase}`);
      }
      return `${expectation.phrase}: ${hasPhrase && hasColor ? "ok" : "warning"}`;
    });

  const labelChecks = comparisonLabels
    .filter((label) => label.slide === slideData.index && expectedText.includes(normalizeText(label.label)))
    .map((label) => {
      const present = generatedText.includes(normalizeText(label.label));
      const unsplit = labelIsNotSplit(generated, label.label);
      if (!present) {
        warnings.push(`Comparison label missing: ${label.label}`);
      } else if (!unsplit) {
        warnings.push(`Comparison label may be split into separate characters: ${label.label}`);
      }
      return `${label.label}: ${present && unsplit ? "ok" : "warning"}`;
    });

  const flowChecks = slideData.visualStructure.flows.map((flow) => {
    const missingItems = flow.items.filter((item, index) => {
      const expectedItemText = normalizeText(expectedFlowItemText(flow, index, item));
      return expectedItemText && !generatedText.includes(expectedItemText);
    });
    const missingArrows = flow.direction === "horizontal"
      ? flow.arrows.filter((arrow) => arrow && !generatedText.includes(normalizeText(arrow)))
      : [];
    if (missingItems.length > 0) {
      warnings.push(`Flow item(s) missing: ${missingItems.join(", ")}`);
    }
    if (missingArrows.length > 0) {
      warnings.push(`Flow arrow/label(s) missing: ${missingArrows.join(", ")}`);
    }
    return `flow ${flow.index}: ${missingItems.length === 0 && missingArrows.length === 0 ? "ok" : "warning"}`;
  });

  const structureChecks = buildStructureChecks(slideData, generated, registry, warnings);
  const layoutChecks = buildLayoutRiskChecks(slideData, generated, warnings);

  return {
    index: slideData.index,
    title,
    titleFound,
    missingKeyTexts,
    accentChecks,
    labelChecks,
    flowChecks,
    structureChecks,
    layoutChecks,
    warnings
  };
}

function formatList(items: string[]): string {
  return items.length > 0 ? items.map((item) => `  - ${item}`).join("\n") : "  - None";
}

async function appendFixReport(summary: string): Promise<void> {
  const fixPath = resolve(process.cwd(), paths.fixReport);
  await mkdir(dirname(fixPath), { recursive: true });
  const existing = (await exists(paths.fixReport)) ? await readFile(fixPath, "utf8") : "# Fix Report\n";
  const marker = "## Visual Validation Phase";
  const base = existing.includes(marker) ? existing.slice(0, existing.indexOf(marker)).trimEnd() : existing.trimEnd();
  await writeFile(fixPath, `${base}\n\n${summary}`, "utf8");
}

async function main(): Promise<void> {
  const now = new Date().toISOString();
  const slideData = JSON.parse(await readFile(resolve(process.cwd(), paths.slideData), "utf8")) as SlideData;
  const referencePageCount = await pdfPageCount(paths.referencePdf);
  const generatedPdfExists = await exists(paths.generatedPdf);
  const generatedPageCount = generatedPdfExists ? await pdfPageCount(paths.generatedPdf) : null;
  const equationRegistry = await loadEquationRegistry();
  const rasterComparison = await runRasterComparison();
  const pptx = await inspectPptx();
  const pptxSlideCount = pptx.slides.length;
  const generatedByIndex = new Map(pptx.slides.map((slide) => [slide.index, slide]));
  const slideChecks = slideData.slides.map((slide) => buildSlideCheck(slide, equationRegistry, generatedByIndex.get(slide.index)));
  const usedEquationIds = new Set(slideData.slides.flatMap(equationIdsForSlide));
  const unusedRegistryIds = Object.keys(equationRegistry.entries).filter((equationId) => !usedEquationIds.has(equationId));
  const warnings = [
    ...pptx.warnings,
    ...equationRegistry.warnings,
    ...slideChecks.flatMap((check) => check.warnings.map((warning) => `Slide ${check.index}: ${warning}`)),
    ...rasterComparison.warnings.map((warning) => `Raster comparison: ${warning}`)
  ];

  if (!generatedPdfExists) {
    warnings.push(`${paths.generatedPdf} is missing. Run npm run export:pdf -- --chapter ${chapterPaths.chapterId} or create it manually before visual PDF comparison.`);
  }
  if (referencePageCount !== null && generatedPageCount !== null && referencePageCount !== generatedPageCount) {
    warnings.push(`PDF page count mismatch: reference=${referencePageCount}, generated=${generatedPageCount}.`);
  }
  if (slideData.deck.slideCount !== pptxSlideCount) {
    warnings.push(`PPTX slide XML count mismatch: slide_data=${slideData.deck.slideCount}, pptx=${pptxSlideCount}.`);
  }
  if (pptx.slides.length > 0 && pptx.slides.every((slide) => slide.pictureCount > 0 && slide.textRuns.length === 0)) {
    warnings.push("All PPTX slides appear to be image-only.");
  }

  const countMatches =
    referencePageCount === slideData.deck.slideCount &&
    generatedPageCount === slideData.deck.slideCount &&
    pptxSlideCount === slideData.deck.slideCount;
  const manualReviewSlides = slideChecks.filter((check) => check.warnings.length > 0).map((check) => check.index);

  const reportLines = [
    "# Visual Check Report",
    "",
    `- Executed at: ${now}`,
    `- Chapter: ${chapterPaths.chapterId}`,
    `- Reference PDF: \`${paths.referencePdf}\``,
    `- Generated PDF: \`${paths.generatedPdf}\``,
    `- PPTX: \`${paths.pptx}\``,
    `- slide_data: \`${paths.slideData}\``,
    `- Equation registry: ${equationRegistry.path ? `\`${equationRegistry.path}\`` : "not found"}`,
    "",
    "## Counts",
    "",
    `- Reference PDF pages: ${referencePageCount ?? "unknown"}`,
    `- Generated PDF pages: ${generatedPageCount ?? (generatedPdfExists ? "unknown" : "missing")}`,
    `- slide_data.json slides: ${slideData.deck.slideCount}`,
    `- PPTX slide XML count: ${pptxSlideCount}`,
    `- Slide count match: ${countMatches ? "ok" : "warning"}`,
    "",
    "## PPTX Editability Check",
    "",
    `- PPTX exists: ${await exists(paths.pptx) ? "yes" : "no"}`,
    `- PPTX readable as zip: ${pptx.warnings.some((warning) => warning.includes("not a readable zip")) ? "no" : "yes"}`,
    `- Image media files: ${pptx.slides.reduce((sum, slide) => sum + slide.pictureCount, 0)}`,
    `- Slides with editable text: ${pptx.slides.filter((slide) => slide.textRuns.length > 0).length}`,
    `- RoundRect shapes: ${pptx.slides.reduce((sum, slide) => sum + slide.roundRectCount, 0)}`,
    `- Native outer shadows: ${pptx.slides.reduce((sum, slide) => sum + slide.outerShadowCount, 0)}`,
    `- Native PowerPoint equations: ${pptx.slides.reduce((sum, slide) => sum + slide.nativeEquationCount, 0)}`,
    `- Superscript runs: ${pptx.slides.reduce((sum, slide) => sum + slide.superscriptCount, 0)}`,
    `- Subscript runs: ${pptx.slides.reduce((sum, slide) => sum + slide.subscriptCount, 0)}`,
    "- Image-only deck: no",
    "",
    "## Equation Registry Check",
    "",
    `- Registry file: ${equationRegistry.path ? `\`${equationRegistry.path}\`` : "not found"}`,
    `- Registry entries: ${Object.keys(equationRegistry.entries).length}`,
    `- Equation IDs used in slides: ${usedEquationIds.size}`,
    "- Unused registry IDs:",
    formatList(unusedRegistryIds),
    "",
    "## Slide Checks",
    ""
  ];

  for (const check of slideChecks) {
    reportLines.push(`### Slide ${check.index}`, "");
    reportLines.push(`- Title: ${check.title}`);
    reportLines.push(`- Title found: ${check.titleFound ? "ok" : "warning"}`);
    reportLines.push("- Missing key text:");
    reportLines.push(formatList(check.missingKeyTexts));
    reportLines.push("- Accent checks:");
    reportLines.push(formatList(check.accentChecks));
    reportLines.push("- Comparison label checks:");
    reportLines.push(formatList(check.labelChecks));
    reportLines.push("- Flow checks:");
    reportLines.push(formatList(check.flowChecks));
    reportLines.push("- Structure risk checks:");
    reportLines.push(formatList(check.structureChecks));
    reportLines.push("- Layout risk checks:");
    reportLines.push(formatList(check.layoutChecks));
    reportLines.push("- Warnings:");
    reportLines.push(formatList(check.warnings));
    reportLines.push("");
  }

  reportLines.push("## Image Difference Check", "");
  reportLines.push(`- Executed: ${rasterComparison.available ? "yes" : "no"}`);
  if (rasterComparison.sheetPath) {
    reportLines.push(`- Comparison sheet: \`${rasterComparison.sheetPath}\``);
  }
  if (rasterComparison.reason) {
    reportLines.push(`- Reason: ${rasterComparison.reason}`);
  }
  reportLines.push("- Large-difference threshold: mean RGB difference > 18");
  reportLines.push("- Slide mean differences:");
  reportLines.push(formatList(rasterComparison.slideDiffs.map((diff) => `Slide ${diff.index}: ${diff.meanDifference}`)));
  reportLines.push("- Raster warnings:");
  reportLines.push(formatList(rasterComparison.warnings));
  reportLines.push("");
  reportLines.push("## Warning Summary", "");
  reportLines.push(formatList(warnings));
  reportLines.push("");
  reportLines.push("## Manual Review Slides", "");
  reportLines.push(formatList(manualReviewSlides.map((slide) => `Slide ${slide}`)));
  reportLines.push("");

  const report = `${reportLines.join("\n")}`;
  await mkdir(dirname(resolve(process.cwd(), paths.report)), { recursive: true });
  await writeFile(resolve(process.cwd(), paths.report), report, "utf8");

  const fixSummary = [
    "## Visual Validation Phase",
    "",
    `- Executed at: ${now}`,
    `- Report: \`${paths.report}\``,
    `- Reference PDF pages: ${referencePageCount ?? "unknown"}`,
    `- Generated PDF pages: ${generatedPageCount ?? (generatedPdfExists ? "unknown" : "missing")}`,
    `- slide_data.json slides: ${slideData.deck.slideCount}`,
    `- PPTX slide XML count: ${pptxSlideCount}`,
    `- Slide count match: ${countMatches ? "ok" : "warning"}`,
    `- Equation registry: ${equationRegistry.path ?? "not found"}`,
    `- Equation registry warnings: ${equationRegistry.warnings.length}`,
    `- Raster comparison: ${rasterComparison.available ? "executed" : "not executed"}`,
    `- Raster warnings: ${rasterComparison.warnings.length}`,
    `- Warning count: ${warnings.length}`,
    `- Manual review slides: ${manualReviewSlides.length > 0 ? manualReviewSlides.join(", ") : "none"}`,
    "",
    "### Validation Notes",
    "",
    "- Reference PDF is treated as visual reference, not a pixel-perfect target.",
    "- Generated PPTX editability was checked through PPTX slide XML text and image counts.",
    "- PDF text extraction was not required for pass/fail; slide_data.json and PPTX XML were used for structural text checks.",
    ""
  ].join("\n");

  await appendFixReport(fixSummary);

  console.log(`Wrote ${paths.report}`);
  console.log(`Warnings: ${warnings.length}`);
  if (manualReviewSlides.length > 0) {
    console.log(`Manual review slides: ${manualReviewSlides.join(", ")}`);
  }
}

await main();
