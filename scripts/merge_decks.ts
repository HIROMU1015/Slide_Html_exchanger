import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { chapterPaths } from "../src/chapter_paths.js";

interface Manifest {
  version: number;
  defaultChapter: string;
  chapters: Array<{
    id: string;
    order: number;
    title?: string;
    dir: string;
    enabled?: boolean;
  }>;
  outputs?: {
    pptx?: string;
    pdf?: string;
    report?: string;
  };
}

interface DeckEntry {
  id: string;
  order: number;
  title: string;
  dir: string;
  pptxPath: string;
  pdfPath: string;
}

const manifestPath = "chapters/manifest.json";
const defaultOutputPptx = "dist/seminar_deck.pptx";
const defaultOutputPdf = "dist/seminar_deck.pdf";
const defaultReportPath = "dist/combined_report.md";

async function exists(path: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), path));
    return true;
  } catch {
    return false;
  }
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function readManifest(): Promise<Manifest> {
  return JSON.parse(await readFile(resolve(process.cwd(), manifestPath), "utf8")) as Manifest;
}

async function deckEntries(manifest: Manifest): Promise<{ decks: DeckEntry[]; warnings: string[] }> {
  const warnings: string[] = [];
  const decks: DeckEntry[] = [];

  for (const chapter of manifest.chapters
    .filter((chapter) => chapter.enabled !== false)
    .sort((a, b) => a.order - b.order)) {
    const paths = chapterPaths({ chapterId: chapter.id });
    const pptxPath = paths.deckPptxPath;
    const pdfPath = paths.deckPdfPath;
    if (!(await exists(pptxPath))) {
      warnings.push(`Missing chapter deck: ${pptxPath}`);
      continue;
    }
    decks.push({
      id: chapter.id,
      order: chapter.order,
      title: chapter.title ?? chapter.id,
      dir: chapter.dir,
      pptxPath,
      pdfPath
    });
  }

  return { decks, warnings };
}

async function writeReport(
  reportPath: string,
  method: string,
  outputPptx: string,
  outputPdf: string,
  decks: DeckEntry[],
  warnings: string[]
): Promise<void> {
  const lines = [
    "# Combined Deck Report",
    "",
    `- Executed at: ${new Date().toISOString()}`,
    `- Manifest: \`${manifestPath}\``,
    `- Method: ${method}`,
    `- Output PPTX: \`${outputPptx}\``,
    `- Output PDF: \`${outputPdf}\``,
    `- Chapter count: ${decks.length}`,
    "",
    "## Chapters",
    "",
    ...decks.map((deck) => `- ${deck.order}. ${deck.id}: ${deck.title} (\`${deck.pptxPath}\`)`),
    "",
    "## Warnings",
    "",
    ...(warnings.length > 0 ? warnings.map((warning) => `- ${warning}`) : ["- None"]),
    ""
  ];

  await mkdir(dirname(resolve(process.cwd(), reportPath)), { recursive: true });
  await writeFile(resolve(process.cwd(), reportPath), lines.join("\n"), "utf8");
}

async function copySingleDeck(
  deck: DeckEntry,
  outputPptx: string,
  outputPdf: string,
  reportPath: string,
  warnings: string[]
): Promise<void> {
  await mkdir(dirname(resolve(process.cwd(), outputPptx)), { recursive: true });
  await copyFile(resolve(process.cwd(), deck.pptxPath), resolve(process.cwd(), outputPptx));
  if (await exists(deck.pdfPath)) {
    await copyFile(resolve(process.cwd(), deck.pdfPath), resolve(process.cwd(), outputPdf));
  } else {
    warnings.push(`Chapter PDF not found; ${outputPdf} was not copied: ${deck.pdfPath}`);
  }
  await writeReport(reportPath, "single chapter copy", outputPptx, outputPdf, [deck], warnings);
}

async function mergeWithPowerPointCom(
  decks: DeckEntry[],
  outputPptx: string,
  outputPdf: string
): Promise<boolean> {
  if (process.platform !== "win32" || decks.length === 0) {
    return false;
  }

  const absoluteDecks = decks.map((deck) => resolve(process.cwd(), deck.pptxPath));
  const deckArray = absoluteDecks.map(psQuote).join(", ");
  const script = `
$ErrorActionPreference = 'Stop'
$decks = @(${deckArray})
$outputPptx = ${psQuote(resolve(process.cwd(), outputPptx))}
$outputPdf = ${psQuote(resolve(process.cwd(), outputPdf))}
$powerPoint = New-Object -ComObject PowerPoint.Application
$presentation = $null
try {
  $presentation = $powerPoint.Presentations.Open($decks[0], $true, $false, $false)
  for ($i = 1; $i -lt $decks.Count; $i++) {
    [void]$presentation.Slides.InsertFromFile($decks[$i], $presentation.Slides.Count)
  }
  $presentation.SaveAs($outputPptx, 24)
  $presentation.SaveAs($outputPdf, 32)
  Write-Output "Merged $($decks.Count) deck(s)."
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
    if (result.stderr.trim()) {
      console.log(result.stderr.trim());
    }
    return false;
  }

  if (result.stdout.trim()) {
    console.log(result.stdout.trim());
  }
  return exists(outputPptx);
}

async function main(): Promise<void> {
  const manifest = await readManifest();
  const outputPptx = manifest.outputs?.pptx ?? defaultOutputPptx;
  const outputPdf = manifest.outputs?.pdf ?? defaultOutputPdf;
  const reportPath = manifest.outputs?.report ?? defaultReportPath;
  const { decks, warnings } = await deckEntries(manifest);

  if (decks.length === 0) {
    warnings.push("No enabled chapter decks were available to merge.");
    await writeReport(reportPath, "no-op", outputPptx, outputPdf, decks, warnings);
    console.log(`[warn] ${warnings[warnings.length - 1]}`);
    return;
  }

  if (decks.length === 1) {
    await copySingleDeck(decks[0] as DeckEntry, outputPptx, outputPdf, reportPath, warnings);
    const fileStats = await stat(resolve(process.cwd(), outputPptx));
    console.log(`[ok] Copied single chapter deck to ${outputPptx} (${fileStats.size} bytes).`);
    return;
  }

  await mkdir(dirname(resolve(process.cwd(), outputPptx)), { recursive: true });
  if (await mergeWithPowerPointCom(decks, outputPptx, outputPdf)) {
    await writeReport(reportPath, "PowerPoint COM merge", outputPptx, outputPdf, decks, warnings);
    const fileStats = await stat(resolve(process.cwd(), outputPptx));
    console.log(`[ok] Merged ${decks.length} chapter decks to ${outputPptx} (${fileStats.size} bytes).`);
    return;
  }

  warnings.push("Automatic multi-deck merge requires PowerPoint COM on Windows; merge manually or run on a machine with PowerPoint.");
  await writeReport(reportPath, "manual merge required", outputPptx, outputPdf, decks, warnings);
  console.log(`[warn] ${warnings[warnings.length - 1]}`);
}

await main();
