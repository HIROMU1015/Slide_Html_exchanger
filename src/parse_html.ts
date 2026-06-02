import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { load, type CheerioAPI } from "cheerio";

import { currentChapterPaths } from "./chapter_paths.js";
import {
  emptySlideData,
  type Slide,
  type SlideCardStructure,
  type SlideComparisonStructure,
  type SlideData,
  type SlideElement,
  type SlideElementKind,
  type SlideFlowStructure,
  type SlideTextBlock,
  type SlideTextRole,
  type SlideVisualStructure
} from "./types.js";

type Selection = ReturnType<CheerioAPI>;

const recognizedLayoutClasses = [
  "slide-title",
  "content",
  "grid-2",
  "grid-3",
  "card",
  "card-header",
  "card-title",
  "card-number",
  "number-card",
  "number",
  "hero-area",
  "hero",
  "lead",
  "equation-box",
  "flow",
  "v-flow",
  "flow-horizontal",
  "flow-vertical",
  "flow-item",
  "flow-arrow",
  "v-flow-item",
  "v-flow-arrow",
  "vs-container",
  "vs-column",
  "vs-divider",
  "vs-arrow",
  "bottom-connect",
  "next-note",
  "list-block",
  "accent-text",
  "note",
  "accent",
  "emphasis"
] as const;

export interface ParseHtmlOptions {
  htmlPath?: string;
  referencePdfPath?: string;
  templatePptxPath?: string;
  slideDataPath?: string;
  reportPath?: string;
  writeFiles?: boolean;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function textFrom(selection: Selection): string {
  const clone = selection.clone();
  clone.find("br").replaceWith("\n");
  return normalizeText(clone.text());
}

function compactHtml(selection: Selection): string | undefined {
  const html = selection.html();
  const compact = html?.replace(/\s+/g, " ").trim();
  return compact ? compact : undefined;
}

function maybeAddTextBlock(
  blocks: SlideTextBlock[],
  block: {
    id: string;
    role: SlideTextRole;
    source: string;
    selection: Selection;
    items?: string[];
    includeHtml?: boolean;
  }
): void {
  const text = textFrom(block.selection);
  if (!text) {
    return;
  }

  const textBlock: SlideTextBlock = {
    id: block.id,
    role: block.role,
    source: block.source,
    text
  };

  if (block.items && block.items.length > 0) {
    textBlock.items = block.items;
  }

  if (block.includeHtml) {
    const html = compactHtml(block.selection);
    if (html) {
      textBlock.html = html;
    }
  }

  blocks.push(textBlock);
}

function listItems($: CheerioAPI, selection: Selection): string[] {
  return selection
    .children("li")
    .toArray()
    .map((element) => textFrom($(element)))
    .filter(Boolean);
}

function nonZeroClassCounts(slide: Selection): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const className of recognizedLayoutClasses) {
    const count = slide.find(`.${className}`).length + (slide.hasClass(className) ? 1 : 0);
    if (count > 0) {
      counts[className] = count;
    }
  }

  return counts;
}

function determineLayoutTypes(counts: Record<string, number>): string[] {
  const layoutTypes: string[] = [];

  if (counts["hero-area"]) {
    layoutTypes.push("hero");
  }
  if (counts.hero) {
    layoutTypes.push("hero-box");
  }
  if (counts["grid-2"]) {
    layoutTypes.push("grid-2");
  }
  if (counts["grid-3"]) {
    layoutTypes.push("grid-3");
  }
  if (counts["vs-container"]) {
    layoutTypes.push("comparison");
  }
  if (counts["flow-horizontal"] || counts.flow) {
    layoutTypes.push("flow-horizontal");
  }
  if (counts["flow-vertical"] || counts["v-flow"]) {
    layoutTypes.push("flow-vertical");
  }
  if (counts.card || counts["number-card"]) {
    layoutTypes.push("cards");
  }
  if (counts["number-card"]) {
    layoutTypes.push("numbered-cards");
  }
  if (counts["equation-box"]) {
    layoutTypes.push("equation");
  }
  if (counts["bottom-connect"] || counts["next-note"]) {
    layoutTypes.push("bottom-connect");
  }
  if (layoutTypes.length === 0 && counts.content) {
    layoutTypes.push("single-column");
  }
  if (layoutTypes.length === 0) {
    layoutTypes.push("plain");
  }

  return layoutTypes;
}

function buildCards($: CheerioAPI, slide: Selection): SlideCardStructure[] {
  return slide
    .find(".card, .number-card")
    .toArray()
    .map((element, index) => {
      const card = $(element);
      const items = card
        .find(".list-block, ul, ol")
        .toArray()
        .flatMap((listElement) => listItems($, $(listElement)));
      const structure: SlideCardStructure = {
        index: index + 1,
        text: textFrom(card),
        items
      };
      const number = textFrom(card.children(".card-number, .number").first());
      const header = textFrom(card.children(".card-header, .card-title").first());
      if (number) {
        structure.number = number;
      }
      if (header) {
        structure.header = header;
      }
      return structure;
    });
}

function buildFlows($: CheerioAPI, slide: Selection): SlideFlowStructure[] {
  const flows: SlideFlowStructure[] = [];

  slide.find(".flow-horizontal, .flow-vertical, .flow, .v-flow").each((index, element) => {
    const flow = $(element);
    const direction = flow.hasClass("flow-vertical") || flow.hasClass("v-flow") ? "vertical" : "horizontal";
    flows.push({
      index: index + 1,
      direction,
      items: flow
        .find(".flow-item, .v-flow-item")
        .toArray()
        .map((item) => textFrom($(item)))
        .filter(Boolean),
      arrows: flow
        .find(".flow-arrow, .v-flow-arrow")
        .toArray()
        .map((arrow) => textFrom($(arrow)))
        .filter(Boolean)
    });
  });

  return flows;
}

function buildComparison($: CheerioAPI, slide: Selection): SlideComparisonStructure | undefined {
  const container = slide.find(".vs-container").first();
  if (container.length === 0) {
    return undefined;
  }

  return {
    columns: container
      .find(".vs-column")
      .toArray()
      .map((columnElement, index) => {
        const column = $(columnElement);
        const columnData: SlideComparisonStructure["columns"][number] = {
          index: index + 1,
          text: textFrom(column),
          items: column
            .find(".list-block")
            .toArray()
            .flatMap((listElement) => listItems($, $(listElement)))
        };
        const header = textFrom(column.children(".card-header").first());
        if (header) {
          columnData.header = header;
        }
        return columnData;
      }),
    dividers: container
      .find(".vs-divider, .vs-arrow")
      .toArray()
      .map((divider) => textFrom($(divider)))
      .filter(Boolean)
  };
}

function buildVisualStructure(
  $: CheerioAPI,
  slide: Selection,
  counts: Record<string, number>
): SlideVisualStructure {
  const equations = slide
    .find(".equation-box")
    .toArray()
    .map((element, index) => {
      const equation = $(element);
      const data: SlideVisualStructure["equations"][number] = {
        index: index + 1,
        text: textFrom(equation)
      };
      const html = compactHtml(equation);
      if (html) {
        data.html = html;
      }
      return data;
    });

  const notes = slide
    .find(".note, .bottom-connect, .next-note")
    .toArray()
    .map((element) => textFrom($(element)))
    .filter(Boolean);
  const cardCount = (counts.card ?? 0) + (counts["number-card"] ?? 0);

  const visualStructure: SlideVisualStructure = {
    layoutTypes: determineLayoutTypes(counts),
    recognizedClasses: counts,
    counts: {
      cards: cardCount,
      equations: counts["equation-box"] ?? 0,
      flowHorizontal: (counts["flow-horizontal"] ?? 0) + (counts.flow ?? 0),
      flowVertical: (counts["flow-vertical"] ?? 0) + (counts["v-flow"] ?? 0),
      flowItems: (counts["flow-item"] ?? 0) + (counts["v-flow-item"] ?? 0),
      flowArrows: (counts["flow-arrow"] ?? 0) + (counts["v-flow-arrow"] ?? 0),
      vsContainers: counts["vs-container"] ?? 0,
      vsColumns: counts["vs-column"] ?? 0,
      lists: counts["list-block"] ?? 0,
      notes: (counts.note ?? 0) + (counts["next-note"] ?? 0),
      bottomConnectors: (counts["bottom-connect"] ?? 0) + (counts["next-note"] ?? 0),
      images: slide.find("img").length,
      svgs: slide.find("svg").length,
      tables: slide.find("table").length
    },
    cards: buildCards($, slide),
    flows: buildFlows($, slide),
    equations,
    notes
  };

  const comparison = buildComparison($, slide);
  if (comparison) {
    visualStructure.comparison = comparison;
  }

  return visualStructure;
}

function blockKind(role: SlideTextRole): SlideElementKind {
  const mapping: Record<SlideTextRole, SlideElementKind> = {
    title: "heading",
    lead: "lead",
    paragraph: "paragraph",
    list: "list",
    card: "card",
    equation: "equation",
    flow: "flow",
    comparison: "comparison",
    connector: "connector",
    note: "note"
  };
  return mapping[role];
}

function buildElements(body: SlideTextBlock[]): SlideElement[] {
  return body.map((block) => {
    const element: SlideElement = {
      id: block.id,
      kind: blockKind(block.role),
      text: block.text,
      source: block.source
    };
    if (block.html) {
      element.html = block.html;
    }
    return element;
  });
}

function collectBodyBlocks(
  $: CheerioAPI,
  slide: Selection,
  slideIndex: number,
  leadText: string | undefined
): SlideTextBlock[] {
  const blocks: SlideTextBlock[] = [];

  slide.find(".lead, .hero-area, .hero").each((index, element) => {
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-lead-${index + 1}`,
      role: "lead",
      source: $(element).hasClass("hero-area") ? ".hero-area" : $(element).hasClass("hero") ? ".hero" : ".lead",
      selection: $(element)
    });
  });

  slide.find(".content > p").each((index, element) => {
    const paragraph = $(element);
    const text = textFrom(paragraph);
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-paragraph-${index + 1}`,
      role: text && text === leadText ? "lead" : "paragraph",
      source: ".content > p",
      selection: paragraph,
      includeHtml: paragraph.find("sup, sub").length > 0
    });
  });

  slide.find(".list-block").each((index, element) => {
    const list = $(element);
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-list-${index + 1}`,
      role: "list",
      source: ".list-block",
      selection: list,
      items: listItems($, list)
    });
  });

  slide.find(".card, .number-card").each((index, element) => {
    const card = $(element);
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-card-${index + 1}`,
      role: "card",
      source: card.hasClass("number-card") ? ".number-card" : ".card",
      selection: card
    });
  });

  slide.find(".equation-box").each((index, element) => {
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-equation-${index + 1}`,
      role: "equation",
      source: ".equation-box",
      selection: $(element),
      includeHtml: true
    });
  });

  slide.find(".flow-horizontal, .flow-vertical, .flow, .v-flow").each((index, element) => {
    const flow = $(element);
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-flow-${index + 1}`,
      role: "flow",
      source: flow.hasClass("flow-vertical")
        ? ".flow-vertical"
        : flow.hasClass("v-flow")
          ? ".v-flow"
          : flow.hasClass("flow")
            ? ".flow"
            : ".flow-horizontal",
      selection: flow
    });
  });

  slide.find(".vs-container").each((index, element) => {
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-comparison-${index + 1}`,
      role: "comparison",
      source: ".vs-container",
      selection: $(element)
    });
  });

  slide.find(".note, .bottom-connect, .next-note").each((index, element) => {
    const note = $(element);
    maybeAddTextBlock(blocks, {
      id: `s${slideIndex}-note-${index + 1}`,
      role: note.hasClass("bottom-connect") || note.hasClass("next-note") ? "connector" : "note",
      source: note.hasClass("bottom-connect") ? ".bottom-connect" : note.hasClass("next-note") ? ".next-note" : ".note",
      selection: note
    });
  });

  return blocks;
}

function firstTextSelection(slide: Selection, selectors: string[]): { source: string; selection: Selection } | undefined {
  for (const selector of selectors) {
    const selection = slide.find(selector).first();
    if (selection.length > 0 && textFrom(selection)) {
      return { source: selector, selection };
    }
  }
  return undefined;
}

function buildWarningsAndHints(
  slide: Slide,
  counts: Record<string, number>,
  leadSource: string | undefined
): void {
  if (!slide.title) {
    slide.warnings.push("No .slide-title text was found.");
  }

  if (!slide.lead) {
    slide.warnings.push("No .lead, .hero-area, or introductory .content > p lead candidate was found.");
  } else if (leadSource !== ".lead") {
    slide.warnings.push(`No explicit .lead class; lead candidate was inferred from ${leadSource}.`);
  }

  if (counts["grid-3"]) {
    slide.reconstructionHints.push(".grid-3 may be cramped in PPTX; preserve content and consider three cards or a two-plus-one layout if needed.");
  }
  if (counts["grid-2"]) {
    slide.reconstructionHints.push(".grid-2 should map to a two-column editable layout.");
  }
  if (counts.card || counts["number-card"]) {
    slide.reconstructionHints.push(".card blocks should become grouped editable shapes and text boxes.");
  }
  if (counts["equation-box"]) {
    slide.reconstructionHints.push(".equation-box content should remain editable text when practical; document any image fallback.");
  }
  if (counts["flow-horizontal"] || counts["flow-vertical"] || counts.flow || counts["v-flow"]) {
    slide.reconstructionHints.push("Flow items and arrows should be rebuilt with PowerPoint shapes, not as screenshots.");
  }
  if (counts["vs-container"]) {
    slide.reconstructionHints.push(".vs-container should become a comparison layout with two editable columns and a divider label.");
  }
  if (counts["bottom-connect"] || counts["next-note"]) {
    slide.reconstructionHints.push(".bottom-connect should stay as a separate bottom connector/note region.");
  }
  if (counts["accent-text"]) {
    slide.reconstructionHints.push(".accent-text should be preserved as inline emphasis where possible.");
  }
}

function parseSlide($: CheerioAPI, section: Selection, index: number): Slide {
  const counts = nonZeroClassCounts(section);
  const title = textFrom(section.children(".slide-title").first()) || textFrom(section.find(".slide-title").first());
  const leadCandidate = firstTextSelection(section, [".lead", ".hero-area", ".hero", ".content > p"]);
  const leadText = leadCandidate ? textFrom(leadCandidate.selection) : undefined;
  const body = collectBodyBlocks($, section, index, leadText);

  const slide: Slide = {
    index,
    body,
    visualStructure: buildVisualStructure($, section, counts),
    elements: buildElements(body),
    reconstructionHints: [],
    warnings: []
  };

  const chapter = section.attr("data-chapter");
  const slideId = section.attr("data-slide");

  if (chapter) {
    slide.chapter = chapter;
  }
  if (slideId) {
    slide.slide = slideId;
  }
  if (title) {
    slide.title = title;
  }
  if (leadCandidate && leadText) {
    slide.lead = {
      source: leadCandidate.source,
      text: leadText
    };
  }

  buildWarningsAndHints(slide, counts, leadCandidate?.source);
  return slide;
}

export async function parseHtmlDeck(options: ParseHtmlOptions = {}): Promise<SlideData> {
  const htmlPath = options.htmlPath ?? "input/slides.html";
  const referencePdfPath = options.referencePdfPath ?? "input/slides_reference.pdf";
  const templatePptxPath = options.templatePptxPath ?? "input/template.pptx";
  const slideDataPath = options.slideDataPath ?? "slide_data.json";
  const reportPath = options.reportPath ?? "output/fix_report.md";
  const shouldWrite = options.writeFiles ?? true;

  const html = await readFile(resolve(process.cwd(), htmlPath), "utf8");
  const $ = load(html);
  const deck = $("main.deck").first();
  const warnings: string[] = [];

  if (deck.length === 0) {
    warnings.push("main.deck was not found; falling back to all section.slide elements.");
  }

  const sections = deck.length > 0 ? deck.children("section.slide") : $("section.slide");
  const slides = sections
    .toArray()
    .map((section, index) => parseSlide($, $(section), index + 1));

  const allSections = $("section.slide").length;
  if (deck.length > 0 && allSections !== slides.length) {
    warnings.push(`Found ${allSections} section.slide elements, but ${slides.length} are direct children of main.deck.`);
  }

  const data: SlideData = {
    ...emptySlideData,
    source: {
      html: htmlPath,
      referencePdf: referencePdfPath,
      templatePptx: templatePptxPath
    },
    generatedAt: new Date().toISOString(),
    deck: {
      ...emptySlideData.deck,
      slideCount: slides.length
    },
    slides,
    warnings
  };

  if (shouldWrite) {
    await mkdir(dirname(resolve(process.cwd(), slideDataPath)), { recursive: true });
    await mkdir(dirname(resolve(process.cwd(), reportPath)), { recursive: true });
    await writeFile(resolve(process.cwd(), slideDataPath), `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await writeFile(resolve(process.cwd(), reportPath), buildFixReport(data), "utf8");
  }

  return data;
}

function truncate(value: string, maxLength = 110): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function formatItems(values: string[]): string {
  return values.length > 0 ? values.map((value) => `  - ${value}`).join("\n") : "  - None";
}

export function buildFixReport(data: SlideData): string {
  const sourceInputDir = data.source.html.endsWith("/slides.html")
    ? data.source.html.slice(0, -"/slides.html".length)
    : data.source.html.endsWith("\\slides.html")
      ? data.source.html.slice(0, -"\\slides.html".length)
      : "input";
  const lines: string[] = [
    "# Fix Report",
    "",
    "## Status",
    "",
    "- Phase 1 HTML inspection completed.",
    `- \`slide_data.json\` was generated from \`${data.source.html}\`.`,
    "- PPTX generation was not run in this phase.",
    `- Files under \`${sourceInputDir}/\` were treated as read-only.`,
    "",
    "## HTML Inspection Summary",
    "",
    `- Source HTML: \`${data.source.html}\``,
    `- Deck selector: \`${data.deck.selector}\``,
    `- Slide selector: direct child \`${data.deck.slideSelector}\``,
    `- Detected slide count: ${data.deck.slideCount}`,
    `- Expected canvas: ${data.deck.htmlCanvas.widthPx}px x ${data.deck.htmlCanvas.heightPx}px (${data.deck.expectedAspectRatio})`,
    ""
  ];

  if (data.warnings.length > 0) {
    lines.push("## Global Warnings", "", ...data.warnings.map((warning) => `- ${warning}`), "");
  }

  lines.push("## Slide Findings", "");

  for (const slide of data.slides) {
    const idParts = [`index ${slide.index}`];
    if (slide.chapter) {
      idParts.push(`chapter ${slide.chapter}`);
    }
    if (slide.slide) {
      idParts.push(`slide ${slide.slide}`);
    }

    lines.push(`### Slide ${slide.index}`, "");
    lines.push(`- ID: ${idParts.join(", ")}`);
    lines.push(`- Title: ${slide.title ?? "Missing"}`);
    lines.push(`- Lead source: ${slide.lead?.source ?? "None"}`);
    lines.push(`- Lead: ${slide.lead ? truncate(slide.lead.text) : "None"}`);
    lines.push(`- Major layout types: ${slide.visualStructure.layoutTypes.join(", ")}`);
    lines.push(`- Recognized classes: ${Object.entries(slide.visualStructure.recognizedClasses).map(([name, count]) => `${name}=${count}`).join(", ")}`);
    lines.push(`- Body blocks: ${slide.body.map((block) => `${block.role}:${block.source}`).join(", ")}`);

    if (slide.visualStructure.equations.length > 0) {
      lines.push("- Equation boxes:");
      for (const equation of slide.visualStructure.equations) {
        lines.push(`  - ${truncate(equation.text)}`);
      }
    }

    if (slide.visualStructure.flows.length > 0) {
      lines.push("- Flow structures:");
      for (const flow of slide.visualStructure.flows) {
        lines.push(`  - ${flow.direction}: ${flow.items.join(" -> ")}`);
      }
    }

    if (slide.visualStructure.comparison) {
      lines.push("- Comparison columns:");
      for (const column of slide.visualStructure.comparison.columns) {
        lines.push(`  - ${column.header ?? `Column ${column.index}`}: ${truncate(column.text)}`);
      }
      lines.push(`- Comparison dividers: ${slide.visualStructure.comparison.dividers.join(", ") || "None"}`);
    }

    lines.push("- PPTX reconstruction hints:");
    lines.push(formatItems(slide.reconstructionHints));

    if (slide.warnings.length > 0) {
      lines.push("- Slide warnings:");
      lines.push(formatItems(slide.warnings));
    }

    lines.push("");
  }

  lines.push("## PPTX Reconstruction Notes", "");
  lines.push("- Keep normal text as editable PowerPoint text boxes.");
  lines.push("- Rebuild cards, comparison columns, and flow arrows with editable shapes where practical.");
  lines.push("- Preserve equation text and inline `sup`/`sub` content where possible; record any image fallback before generating PPTX.");
  lines.push("- No images, SVGs, or HTML tables were detected in this inspection.");
  lines.push("- Do not add claims or explanatory text beyond the HTML source.");
  lines.push("");
  lines.push("## Change Log", "");
  lines.push("- HTML inspection and intermediate data generation completed.");
  lines.push("");

  return `${lines.join("\n")}`;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return Boolean(entry && import.meta.url === pathToFileURL(entry).href);
}

if (isMainModule()) {
  const paths = currentChapterPaths();
  const data = await parseHtmlDeck({
    htmlPath: paths.htmlPath,
    referencePdfPath: paths.referencePdfPath,
    templatePptxPath: paths.templatePptxPath,
    slideDataPath: paths.slideDataPath,
    reportPath: paths.fixReportPath
  });
  console.log(`Parsed ${data.deck.slideCount} slide(s) from ${paths.htmlPath}.`);
  for (const slide of data.slides) {
    console.log(`- Slide ${slide.index}: ${slide.title ?? "Missing title"} [${slide.visualStructure.layoutTypes.join(", ")}]`);
  }
  console.log(`Wrote ${paths.slideDataPath} and ${paths.fixReportPath}.`);
  console.log("PPTX generation was not run.");
}
