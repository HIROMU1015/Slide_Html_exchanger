import { resolve } from "node:path";

export const defaultChapterId = "ch01";

export interface ChapterArgs {
  chapterId: string;
  legacyRoot: boolean;
}

export interface ChapterPaths {
  chapterId: string;
  baseDir: string;
  inputDir: string;
  outputDir: string;
  previewDir: string;
  htmlPath: string;
  referencePdfPath: string;
  templatePptxPath: string;
  slideDataPath: string;
  deckPptxPath: string;
  deckPdfPath: string;
  fixReportPath: string;
  visualReportPath: string;
  sourcePaperPath: string;
}

function normalizeChapterId(value: string | undefined): string {
  const chapterId = value?.trim() || defaultChapterId;
  if (!/^[a-zA-Z0-9_-]+$/.test(chapterId)) {
    throw new Error(`Invalid chapter id: ${chapterId}`);
  }
  return chapterId;
}

export function parseChapterArgs(argv = process.argv.slice(2)): ChapterArgs {
  let chapterId: string | undefined;
  let legacyRoot = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--legacy-root") {
      legacyRoot = true;
      continue;
    }
    if (arg === "legacy-root") {
      legacyRoot = true;
      continue;
    }
    if (arg === "--chapter") {
      chapterId = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg?.startsWith("--chapter=")) {
      chapterId = arg.slice("--chapter=".length);
      continue;
    }
    if (!arg?.startsWith("-") && !chapterId) {
      chapterId = arg;
    }
  }

  return {
    chapterId: normalizeChapterId(chapterId),
    legacyRoot
  };
}

export function chapterPaths(args: Partial<ChapterArgs> = {}): ChapterPaths {
  const chapterId = normalizeChapterId(args.chapterId);

  if (args.legacyRoot) {
    return {
      chapterId,
      baseDir: ".",
      inputDir: "input",
      outputDir: "output",
      previewDir: "output/preview",
      htmlPath: "input/slides.html",
      referencePdfPath: "input/slides_reference.pdf",
      templatePptxPath: "input/template.pptx",
      slideDataPath: "slide_data.json",
      deckPptxPath: "output/deck.pptx",
      deckPdfPath: "output/deck.pdf",
      fixReportPath: "output/fix_report.md",
      visualReportPath: "output/visual_check_report.md",
      sourcePaperPath: "docs/source_paper.pdf"
    };
  }

  const baseDir = `chapters/${chapterId}`;
  const inputDir = `${baseDir}/input`;
  const outputDir = `${baseDir}/output`;

  return {
    chapterId,
    baseDir,
    inputDir,
    outputDir,
    previewDir: `${outputDir}/preview`,
    htmlPath: `${inputDir}/slides.html`,
    referencePdfPath: `${inputDir}/slides_reference.pdf`,
    templatePptxPath: `${inputDir}/template.pptx`,
    slideDataPath: `${baseDir}/slide_data.json`,
    deckPptxPath: `${outputDir}/deck.pptx`,
    deckPdfPath: `${outputDir}/deck.pdf`,
    fixReportPath: `${outputDir}/fix_report.md`,
    visualReportPath: `${outputDir}/visual_check_report.md`,
    sourcePaperPath: "docs/source_paper.pdf"
  };
}

export function currentChapterPaths(argv = process.argv.slice(2)): ChapterPaths {
  return chapterPaths(parseChapterArgs(argv));
}

export function absolutePath(path: string): string {
  return resolve(process.cwd(), path);
}
