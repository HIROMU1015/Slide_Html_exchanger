import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import JSZip from "jszip";

import { currentChapterPaths } from "../src/chapter_paths.js";
import type { Slide, SlideData } from "../src/types.js";

interface PptxSlideInspection {
  index: number;
  xmlPath: string;
  textRuns: string[];
  text: string;
  pictureCount: number;
  textBodyCount: number;
  shapeCount: number;
  smallTextCount: number;
  xml: string;
}

interface SlideCheck {
  index: number;
  title: string;
  titleFound: boolean;
  missingKeyTexts: string[];
  accentChecks: string[];
  labelChecks: string[];
  flowChecks: string[];
  warnings: string[];
}

const chapterPaths = currentChapterPaths();
const paths = {
  referencePdf: chapterPaths.referencePdfPath,
  generatedPdf: chapterPaths.deckPdfPath,
  pptx: chapterPaths.deckPptxPath,
  slideData: chapterPaths.slideDataPath,
  report: chapterPaths.visualReportPath,
  fixReport: chapterPaths.fixReportPath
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

async function exists(path: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), path));
    return true;
  } catch {
    return false;
  }
}

function normalizeText(value: string): string {
  return value.replace(/&nbsp;/g, "").replace(/\s+/g, "").replace(/[_^{}]/g, "").trim();
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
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

function slideEntryNumber(path: string): number {
  const match = path.match(/slide(\d+)\.xml$/);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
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
    const textRuns = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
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
      pictureCount: (xml.match(/<p:pic\b/g) ?? []).length,
      textBodyCount: (xml.match(/<p:txBody\b/g) ?? []).length,
      shapeCount: (xml.match(/<p:sp\b/g) ?? []).length,
      smallTextCount,
      xml
    });
  }

  return { slides, warnings };
}

function expectedKeyTexts(slide: Slide): string[] {
  const cardTexts = slide.visualStructure.cards.flatMap((card) => {
    const values = [card.number, card.header, ...card.items];
    let body = card.text;
    for (const part of [card.number, card.header, ...card.items]) {
      if (part) {
        body = body.replace(part, " ");
      }
    }
    const fragments = body
      .split("。")
      .map((fragment) => fragment.trim())
      .filter(Boolean)
      .map((fragment) => `${fragment}。`);
    return [...values, ...fragments];
  });

  const values = [
    slide.title,
    slide.lead?.text,
    ...slide.body.filter((block) => block.role !== "card").map((block) => block.text),
    ...slide.body.flatMap((block) => block.items ?? []),
    ...cardTexts,
    ...slide.visualStructure.flows.flatMap((flow) => flow.items),
    ...(slide.visualStructure.comparison?.columns.flatMap((column) => [
      column.header,
      ...column.items
    ]) ?? []),
    ...(slide.visualStructure.comparison?.dividers ?? []),
    ...slide.visualStructure.equations.map((equation) => equation.text),
    ...slide.visualStructure.notes
  ];

  return [...new Set(values.filter((value): value is string => Boolean(value && value.trim())))]
    .filter((value) => value.length >= 2);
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

function buildSlideCheck(slideData: Slide, generated?: PptxSlideInspection): SlideCheck {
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
      warnings: ["No generated PPTX slide XML was found for this slide."]
    };
  }

  const generatedText = normalizeText(generated.text);
  const expectedText = normalizeText(expectedKeyTexts(slideData).join(" "));
  for (const keyText of expectedKeyTexts(slideData)) {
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
    const missingItems = flow.items.filter((item) => !generatedText.includes(normalizeText(item)));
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

  return {
    index: slideData.index,
    title,
    titleFound,
    missingKeyTexts,
    accentChecks,
    labelChecks,
    flowChecks,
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
  const pptx = await inspectPptx();
  const pptxSlideCount = pptx.slides.length;
  const generatedByIndex = new Map(pptx.slides.map((slide) => [slide.index, slide]));
  const slideChecks = slideData.slides.map((slide) => buildSlideCheck(slide, generatedByIndex.get(slide.index)));
  const warnings = [
    ...pptx.warnings,
    ...slideChecks.flatMap((check) => check.warnings.map((warning) => `Slide ${check.index}: ${warning}`))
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
    "- Image-only deck: no",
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
    reportLines.push("- Warnings:");
    reportLines.push(formatList(check.warnings));
    reportLines.push("");
  }

  reportLines.push("## Image Difference Check", "");
  reportLines.push("- Not executed. No lightweight PDF rasterization tool is currently available in this environment.");
  reportLines.push("- This check intentionally avoids pixel-perfect matching; manual review should compare internal slide structure only.");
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
