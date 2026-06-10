import { execFile } from "node:child_process";
import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { load, type CheerioAPI } from "cheerio";

import { currentChapterPaths } from "./chapter_paths.js";
import {
  emptySlideData,
  type Slide,
  type SlideCardStructure,
  type SlideComparisonStructure,
  type SlideData,
  type SlideElementLayout,
  type SlideElement,
  type SlideElementKind,
  type SlideFlowStructure,
  type SlideTextBlock,
  type SlideTextRole,
  type SlideVisualStructure
} from "./types.js";

type Selection = ReturnType<CheerioAPI>;
type BrowserLayoutMap = Record<number, Record<string, SlideElementLayout>>;
const execFileAsync = promisify(execFile);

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
  "text-block",
  "soft-section",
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
  "key-line",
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

function classList(selection: Selection): string[] {
  return (selection.attr("class") ?? "")
    .split(/\s+/)
    .map((className) => className.trim())
    .filter(Boolean);
}

function compactHtml(selection: Selection): string | undefined {
  const html = selection.html();
  const compact = html?.replace(/\s+/g, " ").trim();
  return compact ? compact : undefined;
}

function hasRichInlineMarkup(selection: Selection): boolean {
  return selection.find("strong, b, em, i, sup, sub, br, ul, ol, li, .accent-text, .math").length > 0;
}

async function firstExistingPath(candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Continue searching.
    }
  }
  return undefined;
}

async function findBrowserExecutable(): Promise<string | undefined> {
  const programFiles = process.env.ProgramFiles ?? "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "";
  const localAppData = process.env.LocalAppData ?? "";
  const candidates = [
    process.env.CODEX_HTML_LAYOUT_BROWSER ?? "",
    resolve(programFilesX86, "Microsoft/Edge/Application/msedge.exe"),
    resolve(programFiles, "Microsoft/Edge/Application/msedge.exe"),
    resolve(localAppData, "Microsoft/Edge/Application/msedge.exe"),
    resolve(localAppData, "ms-playwright/chromium-1187/chrome-win/chrome.exe"),
    resolve(programFiles, "Google/Chrome/Application/chrome.exe"),
    resolve(programFilesX86, "Google/Chrome/Application/chrome.exe")
  ];
  return firstExistingPath(candidates);
}

function layoutProbeScript(): string {
  return String.raw`
<script>
(() => {
  const blockSelector = [
    ".lead",
    ".hero-area",
    ".hero",
    ".content > p",
    ".soft-section",
    ".text-block",
    ".list-block",
    ".card",
    ".number-card",
    ".equation-box",
    ".flow-horizontal",
    ".flow-vertical",
    ".flow",
    ".v-flow",
    ".vs-container",
    ".note",
    ".bottom-connect",
    ".next-note",
    ".key-line"
  ].join(", ");
  const componentAncestorSelector = [
    ".lead",
    ".hero-area",
    ".hero",
    ".soft-section",
    ".text-block",
    ".list-block",
    ".card",
    ".number-card",
    ".equation-box",
    ".flow-horizontal",
    ".flow-vertical",
    ".flow",
    ".v-flow",
    ".vs-container",
    ".note",
    ".bottom-connect",
    ".next-note",
    ".key-line"
  ].join(", ");

  const px = (value) => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const rectFor = (element, slideRect) => {
    const rect = element.getBoundingClientRect();
    return {
      x: rect.left - slideRect.left,
      y: rect.top - slideRect.top,
      w: rect.width,
      h: rect.height
    };
  };
  const styleFor = (element) => {
    const style = getComputedStyle(element);
    const fontSize = px(style.fontSize);
    let lineHeight = px(style.lineHeight);
    if (lineHeight === undefined && fontSize !== undefined) {
      lineHeight = fontSize * 1.2;
    }
    return {
      classes: Array.from(element.classList),
      html: element.innerHTML.replace(/\s+/g, " ").trim(),
      text: element.textContent.replace(/\s+/g, " ").trim(),
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      borderLeftColor: style.borderLeftColor,
      borderLeftWidth: px(style.borderLeftWidth),
      borderTopColor: style.borderTopColor,
      borderTopWidth: px(style.borderTopWidth),
      borderRadius: px(style.borderTopLeftRadius),
      fontSize,
      lineHeight,
      fontWeight: style.fontWeight,
      textAlign: style.textAlign,
      paddingLeft: px(style.paddingLeft),
      paddingRight: px(style.paddingRight),
      paddingTop: px(style.paddingTop),
      paddingBottom: px(style.paddingBottom)
    };
  };
  const layoutFor = (element, slideRect) => ({ ...rectFor(element, slideRect), ...styleFor(element) });
  const hasComponentAncestor = (element, slide) => {
    for (let parent = element.parentElement; parent && parent !== slide; parent = parent.parentElement) {
      if (parent.matches(componentAncestorSelector)) {
        return true;
      }
    }
    return false;
  };
  const nextIdFactory = (slideIndex) => {
    const counters = new Map();
    return (kind) => {
      const next = (counters.get(kind) || 0) + 1;
      counters.set(kind, next);
      return "s" + slideIndex + "-" + kind + "-" + next;
    };
  };
  const kindFor = (element) => {
    if (element.classList.contains("lead")) return "lead";
    if (element.classList.contains("hero-area") || element.classList.contains("hero")) return "lead";
    if (element.matches(".content > p")) return "paragraph";
    if (element.classList.contains("soft-section")) return "text-block";
    if (element.classList.contains("text-block")) return "text-block";
    if (element.classList.contains("list-block")) return "list";
    if (element.classList.contains("card") || element.classList.contains("number-card")) return "card";
    if (element.classList.contains("equation-box")) return "equation";
    if (
      element.classList.contains("flow-horizontal") ||
      element.classList.contains("flow-vertical") ||
      element.classList.contains("flow") ||
      element.classList.contains("v-flow")
    ) return "flow";
    if (element.classList.contains("vs-container")) return "comparison";
    return "note";
  };

  const output = {};
  document.querySelectorAll("section.slide").forEach((slide, slideZeroIndex) => {
    const slideIndex = slideZeroIndex + 1;
    const slideRect = slide.getBoundingClientRect();
    const nextId = nextIdFactory(slideIndex);
    const slideLayouts = {};
    slide.querySelectorAll(blockSelector).forEach((element) => {
      if (hasComponentAncestor(element, slide)) {
        return;
      }
      const id = nextId(kindFor(element));
      const layout = layoutFor(element, slideRect);
      const softParent = element.closest(".soft-section");
      if (softParent && softParent !== element) {
        layout.container = layoutFor(softParent, slideRect);
      }
      if (
        element.classList.contains("flow-horizontal") ||
        element.classList.contains("flow-vertical") ||
        element.classList.contains("flow") ||
        element.classList.contains("v-flow")
      ) {
        layout.children = Array.from(element.children)
          .filter((child) =>
            child.classList.contains("flow-item") ||
            child.classList.contains("flow-arrow") ||
            child.classList.contains("v-flow-item") ||
            child.classList.contains("v-flow-arrow")
          )
          .map((child) => layoutFor(child, slideRect));
      }
      slideLayouts[id] = layout;
    });
    output[slideIndex] = slideLayouts;
  });
  const pre = document.createElement("pre");
  pre.id = "__codex_layout__";
  pre.textContent = JSON.stringify(output);
  document.body.appendChild(pre);
})();
</script>`;
}

async function extractBrowserLayouts(htmlPath: string, reportPath: string): Promise<BrowserLayoutMap> {
  const browser = await findBrowserExecutable();
  if (!browser) {
    return {};
  }

  const absoluteHtmlPath = resolve(process.cwd(), htmlPath);
  const html = await readFile(absoluteHtmlPath, "utf8");
  const probeHtml = html.includes("</body>")
    ? html.replace("</body>", `${layoutProbeScript()}</body>`)
    : `${html}${layoutProbeScript()}`;
  const probePath = resolve(process.cwd(), dirname(reportPath), "layout_probe.html");
  await mkdir(dirname(probePath), { recursive: true });
  await writeFile(probePath, probeHtml, "utf8");

  try {
    const { stdout } = await execFileAsync(
      browser,
      [
        "--headless=new",
        "--disable-gpu",
        "--disable-extensions",
        "--allow-file-access-from-files",
        "--dump-dom",
        pathToFileURL(probePath).href
      ],
      { maxBuffer: 30 * 1024 * 1024, timeout: 30000 }
    );
    const $ = load(stdout);
    const json = $("#__codex_layout__").text();
    return json ? JSON.parse(json) as BrowserLayoutMap : {};
  } catch {
    return {};
  } finally {
    try {
      await unlink(probePath);
    } catch {
      // Temporary probe cleanup is best-effort.
    }
  }
}

function maybeAddTextBlock(
  $: CheerioAPI,
  blocks: SlideTextBlock[],
  layoutById: Record<string, SlideElementLayout> | undefined,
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

  const classes = classList(block.selection);
  if (classes.length > 0) {
    textBlock.classes = classes;
  }

  const parentClasses = block.selection
    .parents()
    .toArray()
    .flatMap((element) => classList($(element)))
    .filter((className) => recognizedLayoutClasses.includes(className as (typeof recognizedLayoutClasses)[number]));
  if (parentClasses.length > 0) {
    textBlock.parentClasses = [...new Set(parentClasses)];
  }
  const layout = layoutById?.[block.id];
  if (layout) {
    textBlock.layout = layout;
  }

  if (block.items && block.items.length > 0) {
    textBlock.items = block.items;
  } else {
    const nestedItems = listItemsDeep($, block.selection);
    if (nestedItems.length > 0) {
      textBlock.items = nestedItems;
    }
  }

  if (block.includeHtml) {
    const html = compactHtml(block.selection);
    if (html) {
      textBlock.html = html;
    }
  }
  const equationId = block.selection.attr("data-equation-id")?.trim();
  if (equationId) {
    textBlock.equationId = equationId;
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

function listItemsDeep($: CheerioAPI, selection: Selection): string[] {
  return selection
    .find("li")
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

function determineLayoutTypes(counts: Record<string, number>, template?: string): string[] {
  const layoutTypes: string[] = [];

  if (template) {
    layoutTypes.push(`template:${template}`);
  }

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
  if (counts["bottom-connect"] || counts["next-note"] || counts["key-line"]) {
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

function buildCards(
  $: CheerioAPI,
  slide: Selection,
  slideIndex: number,
  layoutById: Record<string, SlideElementLayout> | undefined
): SlideCardStructure[] {
  return slide
    .find(".card, .number-card")
    .toArray()
    .map((element, index) => {
      const card = $(element);
      const items = card
        .find(".list-block, ul, ol")
        .toArray()
        .flatMap((listElement) => listItems($, $(listElement)));
      const itemHtmls = card
        .find(".list-block li, ul li, ol li")
        .toArray()
        .map((itemElement) => compactHtml($(itemElement)))
        .filter((value): value is string => Boolean(value));
      const structure: SlideCardStructure = {
        index: index + 1,
        text: textFrom(card),
        items
      };
      const html = compactHtml(card);
      if (html) {
        structure.html = html;
      }
      if (itemHtmls.length > 0) {
        structure.itemHtmls = itemHtmls;
      }
      const classes = classList(card);
      if (classes.length > 0) {
        structure.classes = classes;
      }
      if (/^(true|1|yes)$/i.test(card.attr("data-active")?.trim() ?? "") || classes.some((className) => ["active", "current"].includes(className))) {
        structure.active = true;
      }
      const layout = layoutById?.[`s${slideIndex}-card-${index + 1}`];
      if (layout) {
        structure.layout = layout;
      }
      const number = textFrom(card.children(".card-number, .number").first());
      const headerSelection = card.children(".card-header, .card-title").first();
      const header = textFrom(headerSelection);
      if (number) {
        structure.number = number;
      }
      if (header) {
        structure.header = header;
      }
      const headerHtml = compactHtml(headerSelection);
      if (headerHtml) {
        structure.headerHtml = headerHtml;
      }
      return structure;
    });
}

function buildFlows(
  $: CheerioAPI,
  slide: Selection,
  slideIndex: number,
  layoutById: Record<string, SlideElementLayout> | undefined
): SlideFlowStructure[] {
  const flows: SlideFlowStructure[] = [];

  slide.find(".flow-horizontal, .flow-vertical, .flow, .v-flow").each((index, element) => {
    const flow = $(element);
    const direction = flow.hasClass("flow-vertical") || flow.hasClass("v-flow") ? "vertical" : "horizontal";
    const itemSelections = flow.find(".flow-item, .v-flow-item").toArray().map((item) => $(item));
    const structure: SlideFlowStructure = {
      index: index + 1,
      direction,
      items: itemSelections
        .map((item) => textFrom(item))
        .filter(Boolean),
      itemHtmls: itemSelections
        .map((item) => compactHtml(item))
        .filter((value): value is string => Boolean(value)),
      arrows: flow
        .find(".flow-arrow, .v-flow-arrow")
        .toArray()
        .map((arrow) => textFrom($(arrow)))
        .filter(Boolean)
    };
    const layout = layoutById?.[`s${slideIndex}-flow-${index + 1}`];
    if (layout) {
      structure.layout = layout;
    }
    flows.push(structure);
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
  counts: Record<string, number>,
  slideIndex: number,
  layoutById: Record<string, SlideElementLayout> | undefined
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
      const layout = layoutById?.[`s${slideIndex}-equation-${index + 1}`];
      if (layout) {
        data.layout = layout;
      }
      const html = compactHtml(equation);
      if (html) {
        data.html = html;
      }
      const equationId = equation.attr("data-equation-id")?.trim();
      if (equationId) {
        data.equationId = equationId;
      }
      return data;
    });

  const notes = slide
    .find(".note, .bottom-connect, .next-note, .key-line")
    .toArray()
    .map((element) => textFrom($(element)))
    .filter(Boolean);
  const cardCount = (counts.card ?? 0) + (counts["number-card"] ?? 0);

  const visualStructure: SlideVisualStructure = {
    layoutTypes: determineLayoutTypes(counts, slide.attr("data-template")?.trim()),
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
      notes: (counts.note ?? 0) + (counts["next-note"] ?? 0) + (counts["key-line"] ?? 0),
      bottomConnectors: (counts["bottom-connect"] ?? 0) + (counts["next-note"] ?? 0) + (counts["key-line"] ?? 0),
      images: slide.find("img").length,
      svgs: slide.find("svg").length,
      tables: slide.find("table").length
    },
    cards: buildCards($, slide, slideIndex, layoutById),
    flows: buildFlows($, slide, slideIndex, layoutById),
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
    if (block.equationId) {
      element.equationId = block.equationId;
    }
    return element;
  });
}

function collectBodyBlocks(
  $: CheerioAPI,
  slide: Selection,
  slideIndex: number,
  leadText: string | undefined,
  layoutById: Record<string, SlideElementLayout> | undefined
): SlideTextBlock[] {
  const blocks: SlideTextBlock[] = [];

  const counters = new Map<string, number>();
  const nextId = (kind: string): string => {
    const next = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, next);
    return `s${slideIndex}-${kind}-${next}`;
  };

  const blockSelector = [
    ".lead",
    ".hero-area",
    ".hero",
    ".content > p",
    ".soft-section",
    ".text-block",
    ".list-block",
    ".card",
    ".number-card",
    ".equation-box",
    ".flow-horizontal",
    ".flow-vertical",
    ".flow",
    ".v-flow",
    ".vs-container",
    ".note",
    ".bottom-connect",
    ".next-note",
    ".key-line"
  ].join(", ");
  const componentAncestorSelector = [
    ".lead",
    ".hero-area",
    ".hero",
    ".soft-section",
    ".text-block",
    ".list-block",
    ".card",
    ".number-card",
    ".equation-box",
    ".flow-horizontal",
    ".flow-vertical",
    ".flow",
    ".v-flow",
    ".vs-container",
    ".note",
    ".bottom-connect",
    ".next-note",
    ".key-line"
  ].join(", ");

  slide.find(blockSelector).each((_, element) => {
    const selection = $(element);
    if (selection.parents(componentAncestorSelector).length > 0) {
      return;
    }

    if (selection.hasClass("lead")) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("lead"),
        role: "lead",
        source: ".lead",
        selection,
        includeHtml: hasRichInlineMarkup(selection)
      });
      return;
    }

    if (selection.hasClass("hero-area") || selection.hasClass("hero")) {
      const source = selection.hasClass("hero-area") ? ".hero-area" : ".hero";
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("lead"),
        role: "lead",
        source,
        selection,
        includeHtml: hasRichInlineMarkup(selection)
      });
      return;
    }

    if (selection.is(".content > p")) {
      const text = textFrom(selection);
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("paragraph"),
        role: text && text === leadText ? "lead" : "paragraph",
        source: ".content > p",
        selection,
        includeHtml: hasRichInlineMarkup(selection)
      });
      return;
    }

    if (selection.hasClass("soft-section")) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("text-block"),
        role: "paragraph",
        source: ".soft-section",
        selection,
        includeHtml: hasRichInlineMarkup(selection)
      });
      return;
    }

    if (selection.hasClass("text-block")) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("text-block"),
        role: "paragraph",
        source: ".text-block",
        selection,
        includeHtml: hasRichInlineMarkup(selection)
      });
      return;
    }

    if (selection.hasClass("list-block")) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("list"),
        role: "list",
        source: ".list-block",
        selection,
        items: listItems($, selection),
        includeHtml: hasRichInlineMarkup(selection)
      });
      return;
    }

    if (selection.hasClass("card") || selection.hasClass("number-card")) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("card"),
        role: "card",
        source: selection.hasClass("number-card") ? ".number-card" : ".card",
        selection
      });
      return;
    }

    if (selection.hasClass("equation-box")) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("equation"),
        role: "equation",
        source: ".equation-box",
        selection,
        includeHtml: true
      });
      return;
    }

    if (
      selection.hasClass("flow-horizontal") ||
      selection.hasClass("flow-vertical") ||
      selection.hasClass("flow") ||
      selection.hasClass("v-flow")
    ) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("flow"),
        role: "flow",
        source: selection.hasClass("flow-vertical")
          ? ".flow-vertical"
          : selection.hasClass("v-flow")
            ? ".v-flow"
            : selection.hasClass("flow")
              ? ".flow"
              : ".flow-horizontal",
        selection,
        includeHtml: hasRichInlineMarkup(selection)
      });
      return;
    }

    if (selection.hasClass("vs-container")) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("comparison"),
        role: "comparison",
        source: ".vs-container",
        selection
      });
      return;
    }

    if (
      selection.hasClass("note") ||
      selection.hasClass("bottom-connect") ||
      selection.hasClass("next-note") ||
      selection.hasClass("key-line")
    ) {
      maybeAddTextBlock($, blocks, layoutById, {
        id: nextId("note"),
        role: selection.hasClass("bottom-connect") || selection.hasClass("next-note") || selection.hasClass("key-line") ? "connector" : "note",
        source: selection.hasClass("bottom-connect")
          ? ".bottom-connect"
          : selection.hasClass("next-note")
            ? ".next-note"
            : selection.hasClass("key-line")
              ? ".key-line"
              : ".note",
        selection,
        includeHtml: hasRichInlineMarkup(selection)
      });
    }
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
  if (counts["bottom-connect"] || counts["next-note"] || counts["key-line"]) {
    slide.reconstructionHints.push(".bottom-connect should stay as a separate bottom connector/note region.");
  }
  if (counts["accent-text"]) {
    slide.reconstructionHints.push(".accent-text should be preserved as inline emphasis where possible.");
  }
}

function parseSlide(
  $: CheerioAPI,
  section: Selection,
  index: number,
  layoutById: Record<string, SlideElementLayout> | undefined
): Slide {
  const counts = nonZeroClassCounts(section);
  const titleSelection = section.children(".slide-title").first().length > 0
    ? section.children(".slide-title").first()
    : section.find(".slide-title").first();
  const title = textFrom(titleSelection);
  const titleHtml = hasRichInlineMarkup(titleSelection) ? compactHtml(titleSelection) : undefined;
  const leadCandidate = firstTextSelection(section, [".lead", ".hero-area", ".hero", ".content > p"]);
  const leadText = leadCandidate ? textFrom(leadCandidate.selection) : undefined;
  const leadHtml = leadCandidate && hasRichInlineMarkup(leadCandidate.selection)
    ? compactHtml(leadCandidate.selection)
    : undefined;
  const body = collectBodyBlocks($, section, index, leadText, layoutById);

  const slide: Slide = {
    index,
    body,
    visualStructure: buildVisualStructure($, section, counts, index, layoutById),
    elements: buildElements(body),
    reconstructionHints: [],
    warnings: []
  };

  const chapter = section.attr("data-chapter");
  const slideId = section.attr("data-slide");
  const template = section.attr("data-template")?.trim();

  if (chapter) {
    slide.chapter = chapter;
  }
  if (slideId) {
    slide.slide = slideId;
  }
  if (template) {
    slide.template = template;
  }
  if (title) {
    slide.title = title;
    if (titleHtml) {
      slide.titleHtml = titleHtml;
    }
  }
  if (leadCandidate && leadText) {
    slide.lead = {
      source: leadCandidate.source,
      text: leadText
    };
    if (leadHtml) {
      slide.lead.html = leadHtml;
    }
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
  const browserLayouts = await extractBrowserLayouts(htmlPath, reportPath);
  const $ = load(html);
  const deck = $("main.deck").first();
  const warnings: string[] = [];

  if (deck.length === 0) {
    warnings.push("main.deck was not found; falling back to all section.slide elements.");
  }

  const sections = deck.length > 0 ? deck.children("section.slide") : $("section.slide");
  const slides = sections
    .toArray()
    .map((section, index) => parseSlide($, $(section), index + 1, browserLayouts[index + 1]));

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
