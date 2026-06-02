import { spawnSync } from "node:child_process";
import { access, mkdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { currentChapterPaths } from "../src/chapter_paths.js";

const chapterPaths = currentChapterPaths();
const pptxPath = resolve(process.cwd(), chapterPaths.deckPptxPath);
const pdfPath = resolve(process.cwd(), chapterPaths.deckPdfPath);
const outputDir = dirname(pdfPath);

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function commandExists(command: string): boolean {
  const result = spawnSync(command, ["--version"], { encoding: "utf8", shell: false });
  return result.status === 0;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function exportWithLibreOffice(command: string): Promise<boolean> {
  const result = spawnSync(
    command,
    ["--headless", "--convert-to", "pdf", "--outdir", outputDir, pptxPath],
    { encoding: "utf8", shell: false }
  );

  if (result.status !== 0) {
    console.log(`[warn] LibreOffice export failed with ${command}.`);
    if (result.stderr.trim()) {
      console.log(result.stderr.trim());
    }
    return false;
  }

  return exists(pdfPath);
}

async function exportWithPowerPointCom(): Promise<boolean> {
  if (process.platform !== "win32") {
    return false;
  }

  const script = `
$ErrorActionPreference = 'Stop'
$pptxPath = ${psQuote(pptxPath)}
$pdfPath = ${psQuote(pdfPath)}
$powerPoint = New-Object -ComObject PowerPoint.Application
$presentation = $null
try {
  $presentation = $powerPoint.Presentations.Open($pptxPath, $true, $false, $false)
  $presentation.SaveAs($pdfPath, 32)
  Write-Output "Exported $pdfPath"
} finally {
  if ($presentation -ne $null) { $presentation.Close() }
  if ($powerPoint -ne $null) {
    $powerPoint.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($powerPoint) | Out-Null
  }
}`;

  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
    { encoding: "utf8", shell: false }
  );

  if (result.status !== 0) {
    console.log("[warn] PowerPoint COM export failed.");
    if (result.stderr.trim()) {
      console.log(result.stderr.trim());
    }
    return false;
  }

  if (result.stdout.trim()) {
    console.log(result.stdout.trim());
  }
  return exists(pdfPath);
}

async function main(): Promise<void> {
  await mkdir(outputDir, { recursive: true });

  if (!(await exists(pptxPath))) {
    console.log(`[warn] ${chapterPaths.deckPptxPath} is missing. Run npm run build:pptx -- --chapter ${chapterPaths.chapterId} first.`);
    return;
  }

  for (const command of ["soffice", "libreoffice"]) {
    if (commandExists(command) && (await exportWithLibreOffice(command))) {
      const fileStats = await stat(pdfPath);
      console.log(`[ok] Exported ${chapterPaths.deckPdfPath} with ${command} (${fileStats.size} bytes).`);
      return;
    }
  }

  if (await exportWithPowerPointCom()) {
    const fileStats = await stat(pdfPath);
    console.log(`[ok] Exported ${chapterPaths.deckPdfPath} with PowerPoint COM (${fileStats.size} bytes).`);
    return;
  }

  if (await exists(pdfPath)) {
    console.log(`[warn] Automatic PDF export was unavailable, but ${chapterPaths.deckPdfPath} already exists.`);
    return;
  }

  console.log("[warn] Automatic PDF export is unavailable in this environment.");
  console.log(`Create ${chapterPaths.deckPdfPath} manually from ${chapterPaths.deckPptxPath}, then run npm run visual:check -- --chapter ${chapterPaths.chapterId}.`);
}

await main();
