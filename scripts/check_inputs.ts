import { access, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { currentChapterPaths } from "../src/chapter_paths.js";

type CheckKind = "file" | "dir" | "json";

interface InputCheck {
  label: string;
  path: string;
  kind: CheckKind;
  required: boolean;
}

const paths = currentChapterPaths();

const checks: InputCheck[] = [
  { label: "Chapter input workspace", path: paths.baseDir, kind: "dir", required: true },
  { label: "Shared source paper PDF", path: paths.sourcePaperPath, kind: "file", required: false },
  { label: "Chapter input directory", path: paths.inputDir, kind: "dir", required: true },
  { label: "Chapter inbox directory", path: `${paths.inputDir}/inbox`, kind: "dir", required: false },
  { label: "Chapter archive directory", path: `${paths.inputDir}/archive`, kind: "dir", required: false },
  { label: "HTML slides", path: paths.htmlPath, kind: "file", required: true },
  { label: "Reference PDF", path: paths.referencePdfPath, kind: "file", required: false },
  { label: "Equation registry", path: `${paths.inputDir}/equation_registry.json`, kind: "json", required: false },
  { label: "PowerPoint template", path: paths.templatePptxPath, kind: "file", required: false },
  { label: "Figure assets directory", path: `${paths.inputDir}/assets/figures`, kind: "dir", required: false },
  { label: "Equation assets directory", path: `${paths.inputDir}/assets/equations`, kind: "dir", required: false },
  { label: "Chapter output directory", path: paths.outputDir, kind: "dir", required: true },
  { label: "Preview directory", path: paths.previewDir, kind: "dir", required: false },
  { label: "Fix report", path: paths.fixReportPath, kind: "file", required: false },
  { label: "Slide data JSON", path: paths.slideDataPath, kind: "json", required: false },
  { label: "Generated deck", path: paths.deckPptxPath, kind: "file", required: false }
];

let errors = 0;
let warnings = 0;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function report(level: "ok" | "warn" | "error", message: string): void {
  if (level === "warn") {
    warnings += 1;
  }
  if (level === "error") {
    errors += 1;
  }
  console.log(`[${level}] ${message}`);
}

async function runCheck(check: InputCheck): Promise<void> {
  const absolutePath = resolve(process.cwd(), check.path);

  if (!(await exists(absolutePath))) {
    const level = check.required ? "error" : "warn";
    report(level, `${check.label} missing: ${check.path}`);
    return;
  }

  const fileStat = await stat(absolutePath);

  if (check.kind === "dir") {
    if (!fileStat.isDirectory()) {
      report("error", `${check.label} is not a directory: ${check.path}`);
      return;
    }
    report("ok", `${check.label}: ${check.path}`);
    return;
  }

  if (!fileStat.isFile()) {
    report("error", `${check.label} is not a file: ${check.path}`);
    return;
  }

  if (fileStat.size === 0) {
    report(check.required ? "error" : "warn", `${check.label} is empty: ${check.path}`);
    return;
  }

  if (check.kind === "json") {
    try {
      JSON.parse(await readFile(absolutePath, "utf8"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      report("error", `${check.label} is invalid JSON: ${message}`);
      return;
    }
  }

  report("ok", `${check.label}: ${check.path}`);
}

for (const check of checks) {
  await runCheck(check);
}

console.log(`Chapter: ${paths.chapterId}${paths.baseDir === "." ? " (legacy root paths)" : ""}`);
console.log(`Summary: ${errors} error(s), ${warnings} warning(s).`);
process.exitCode = errors > 0 ? 1 : 0;
