import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { load } from "cheerio";

interface MergeArgs {
  chapters: string[];
  outputPath: string;
}

function defaultChapters(): string[] {
  return Array.from({ length: 9 }, (_, index) => `ch${String(index + 1).padStart(2, "0")}`);
}

function parseArgs(argv = process.argv.slice(2)): MergeArgs {
  let outputPath = "dist/seminar_deck_ch01_ch09.html";
  let chapters = defaultChapters();

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--output") {
      outputPath = argv[index + 1] ?? outputPath;
      index += 1;
      continue;
    }
    if (arg?.startsWith("--output=")) {
      outputPath = arg.slice("--output=".length);
      continue;
    }
    if (arg === "--chapters") {
      chapters = (argv[index + 1] ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      index += 1;
      continue;
    }
    if (arg?.startsWith("--chapters=")) {
      chapters = arg.slice("--chapters=".length)
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
    }
  }

  return { chapters, outputPath };
}

function uniqueStyleKey(style: string): string {
  return style.replace(/\s+/g, " ").trim();
}

function chapterLabel(chapterId: string): string {
  return chapterId.replace(/^ch0?/, "Chapter ");
}

async function mergeHtmlSlides(args: MergeArgs): Promise<void> {
  const styleBlocks: string[] = [];
  const styleKeys = new Set<string>();
  const slideBlocks: string[] = [];
  const summary: Array<{ chapter: string; slides: number; source: string }> = [];
  let globalSlideIndex = 1;

  for (const chapter of args.chapters) {
    const sourcePath = `input/${chapter}/slides.html`;
    const html = await readFile(resolve(process.cwd(), sourcePath), "utf8");
    const $ = load(html);

    $("style").each((_, element) => {
      const style = $(element).html() ?? "";
      const key = uniqueStyleKey(style);
      if (!key || styleKeys.has(key)) {
        return;
      }
      styleKeys.add(key);
      styleBlocks.push(style.trim());
    });

    const sections = $("section.slide").toArray();
    for (const section of sections) {
      const slide = $(section);
      slide.attr("data-source-chapter", chapter);
      slide.attr("data-global-slide", String(globalSlideIndex));
      slideBlocks.push(`    ${$.html(section).trim().replace(/\n/g, "\n    ")}`);
      globalSlideIndex += 1;
    }

    summary.push({ chapter, slides: sections.length, source: sourcePath });
  }

  const merged = [
    "<!DOCTYPE html>",
    '<html lang="ja">',
    "<head>",
    '  <meta charset="UTF-8">',
    "  <title>Combined THRIFT Seminar Deck ch01-ch09</title>",
    "  <style>",
    styleBlocks.join("\n\n"),
    "  </style>",
    "</head>",
    "<body>",
    '  <main class="deck" data-merged-deck="ch01-ch09">',
    ...summary.flatMap((entry) => [
      `    <!-- ${chapterLabel(entry.chapter)}: ${entry.slides} slides from ${entry.source} -->`,
      ...slideBlocks.splice(0, entry.slides)
    ]),
    "  </main>",
    "</body>",
    "</html>",
    ""
  ].join("\n");

  await mkdir(dirname(resolve(process.cwd(), args.outputPath)), { recursive: true });
  await writeFile(resolve(process.cwd(), args.outputPath), merged, "utf8");

  const totalSlides = summary.reduce((sum, entry) => sum + entry.slides, 0);
  console.log(`Merged ${summary.length} chapter(s), ${totalSlides} slide(s).`);
  for (const entry of summary) {
    console.log(`- ${entry.chapter}: ${entry.slides} slide(s) <- ${entry.source}`);
  }
  console.log(`Output: ${args.outputPath}`);
}

await mergeHtmlSlides(parseArgs());
