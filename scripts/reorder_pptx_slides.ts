import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";

import JSZip from "jszip";

interface Args {
  input: string | undefined;
  output: string | undefined;
  pages: string | undefined;
  exportPdf: boolean;
  pdfOutput: string | undefined;
  inPlace: boolean;
  allowDuplicates: boolean;
  help: boolean;
}

interface PagePlan {
  originalSlideCount: number;
  outputSlideCount: number;
  pages: number[];
}

function parseArgs(argv = process.argv.slice(2)): Args {
  const args: Args = {
    input: undefined,
    output: undefined,
    pages: undefined,
    pdfOutput: undefined,
    exportPdf: false,
    inPlace: false,
    allowDuplicates: false,
    help: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--input") {
      args.input = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg?.startsWith("--input=")) {
      args.input = arg.slice("--input=".length);
      continue;
    }
    if (arg === "--output") {
      args.output = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg?.startsWith("--output=")) {
      args.output = arg.slice("--output=".length);
      continue;
    }
    if (arg === "--pages") {
      args.pages = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg?.startsWith("--pages=")) {
      args.pages = arg.slice("--pages=".length);
      continue;
    }
    if (arg === "--pdf-output") {
      args.pdfOutput = argv[index + 1];
      args.exportPdf = true;
      index += 1;
      continue;
    }
    if (arg?.startsWith("--pdf-output=")) {
      args.pdfOutput = arg.slice("--pdf-output=".length);
      args.exportPdf = true;
      continue;
    }
    if (arg === "--export-pdf") {
      args.exportPdf = true;
      continue;
    }
    if (arg === "--in-place") {
      args.inPlace = true;
      continue;
    }
    if (arg === "--allow-duplicates") {
      args.allowDuplicates = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      args.help = true;
      continue;
    }
  }

  return args;
}

function usage(): string {
  return [
    "Usage:",
    "  tsx scripts/reorder_pptx_slides.ts --input deck.pptx --pages 4,3,5- [--output reordered.pptx] [--export-pdf]",
    "",
    "Page spec:",
    "  4,3,5-       Keep original slide 4, then 3, then 5 through the end.",
    "  1-3,7,10-12  Keep ranges and individual slides.",
    "  all           Keep all slides in current order.",
    "",
    "Notes:",
    "  Page numbers are 1-based original PPTX slide numbers.",
    "  Duplicates are rejected unless --allow-duplicates is supplied.",
    "  If --output is omitted, a *_reordered.pptx file is written next to the input.",
    "  Use --in-place to overwrite the input after creating a backup."
  ].join("\n");
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), path));
    return true;
  } catch {
    return false;
  }
}

async function slideCountFromPptx(pptxPath: string): Promise<number> {
  const zip = await JSZip.loadAsync(await readFile(resolve(process.cwd(), pptxPath)));
  return Object.values(zip.files).filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file.name)).length;
}

function parsePageSpec(spec: string, slideCount: number, allowDuplicates: boolean): PagePlan {
  const normalized = spec.trim();
  if (!normalized) {
    throw new Error("Page spec is empty.");
  }
  if (/^(all|\*)$/i.test(normalized)) {
    return {
      originalSlideCount: slideCount,
      outputSlideCount: slideCount,
      pages: Array.from({ length: slideCount }, (_value, index) => index + 1)
    };
  }

  const pages: number[] = [];
  for (const rawPart of normalized.split(",")) {
    const part = rawPart.trim();
    if (!part) {
      continue;
    }

    const range = part.match(/^(\d*)-(\d*)$/);
    if (range) {
      const start = range[1] ? Number(range[1]) : 1;
      const end = range[2] ? Number(range[2]) : slideCount;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < 1 || start > slideCount || end > slideCount) {
        throw new Error(`Invalid range "${part}" for a ${slideCount}-slide deck.`);
      }
      const step = start <= end ? 1 : -1;
      for (let page = start; step > 0 ? page <= end : page >= end; page += step) {
        pages.push(page);
      }
      continue;
    }

    const page = Number(part);
    if (!Number.isInteger(page) || page < 1 || page > slideCount) {
      throw new Error(`Invalid page "${part}" for a ${slideCount}-slide deck.`);
    }
    pages.push(page);
  }

  if (pages.length === 0) {
    throw new Error("Page spec did not select any slides.");
  }

  if (!allowDuplicates) {
    const seen = new Set<number>();
    const duplicates = pages.filter((page) => {
      if (seen.has(page)) {
        return true;
      }
      seen.add(page);
      return false;
    });
    if (duplicates.length > 0) {
      throw new Error(`Duplicate page(s) in spec: ${[...new Set(duplicates)].join(", ")}. Use --allow-duplicates only if intentional.`);
    }
  }

  return {
    originalSlideCount: slideCount,
    outputSlideCount: pages.length,
    pages
  };
}

function defaultOutputPath(inputPath: string): string {
  const extension = extname(inputPath) || ".pptx";
  return inputPath.slice(0, inputPath.length - extension.length) + "_reordered" + extension;
}

function defaultPdfOutputPath(outputPptxPath: string): string {
  const extension = extname(outputPptxPath) || ".pptx";
  return outputPptxPath.slice(0, outputPptxPath.length - extension.length) + ".pdf";
}

async function backupExistingFile(path: string, reason: string): Promise<string | undefined> {
  if (!(await exists(path))) {
    return undefined;
  }

  const backupDir = resolve(process.cwd(), "dist", "backups");
  await mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = resolve(backupDir, `${basename(path, extname(path))}.${reason}.${stamp}${extname(path)}`);
  await copyFile(resolve(process.cwd(), path), backupPath);
  return backupPath;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function writePlan(outputPptxPath: string, inputPptxPath: string, pdfOutputPath: string | undefined, plan: PagePlan): Promise<void> {
  const reportPath = outputPptxPath.slice(0, outputPptxPath.length - extname(outputPptxPath).length) + "_reorder_report.md";
  const lines = [
    "# PPTX Slide Reorder Report",
    "",
    `- Executed at: ${new Date().toISOString()}`,
    `- Input PPTX: \`${inputPptxPath}\``,
    `- Output PPTX: \`${outputPptxPath}\``,
    `- Output PDF: ${pdfOutputPath ? `\`${pdfOutputPath}\`` : "not exported"}`,
    `- Original slide count: ${plan.originalSlideCount}`,
    `- Output slide count: ${plan.outputSlideCount}`,
    `- Page order: ${plan.pages.join(", ")}`,
    ""
  ];
  await writeFile(resolve(process.cwd(), reportPath), lines.join("\n"), "utf8");
}

async function applyWithPowerPointCom(
  inputPptxPath: string,
  outputPptxPath: string,
  pdfOutputPath: string | undefined,
  plan: PagePlan
): Promise<boolean> {
  if (process.platform !== "win32") {
    return false;
  }

  const pageArray = plan.pages.join(", ");
  const script = `
$ErrorActionPreference = 'Stop'
$inputPptx = ${psQuote(resolve(process.cwd(), inputPptxPath))}
$outputPptx = ${psQuote(resolve(process.cwd(), outputPptxPath))}
$pdfOutput = ${pdfOutputPath ? psQuote(resolve(process.cwd(), pdfOutputPath)) : "$null"}
$pages = @(${pageArray})
$tagName = 'CodexOriginalSlideIndex'
$powerPoint = New-Object -ComObject PowerPoint.Application
$presentation = $null
try {
  $presentation = $powerPoint.Presentations.Open($inputPptx, $false, $false, $false)
  for ($i = 1; $i -le $presentation.Slides.Count; $i++) {
    [void]$presentation.Slides.Item($i).Tags.Add($tagName, [string]$i)
  }

  for ($target = 0; $target -lt $pages.Count; $target++) {
    $originalIndex = [string]$pages[$target]
    $found = $null
    for ($i = 1; $i -le $presentation.Slides.Count; $i++) {
      $candidate = $presentation.Slides.Item($i)
      if ($candidate.Tags.Item($tagName) -eq $originalIndex) {
        $found = $candidate
        break
      }
    }
    if ($found -eq $null) {
      throw "Could not find original slide $originalIndex"
    }
    $found.MoveTo($target + 1)
  }

  for ($i = $presentation.Slides.Count; $i -gt $pages.Count; $i--) {
    $presentation.Slides.Item($i).Delete()
  }

  for ($i = 1; $i -le $presentation.Slides.Count; $i++) {
    try { $presentation.Slides.Item($i).Tags.Delete($tagName) } catch {}
  }

  $presentation.SaveAs($outputPptx, 24)
  if ($pdfOutput -ne $null) {
    $presentation.SaveAs($pdfOutput, 32)
  }
  Write-Output "Reordered $($pages.Count) slide(s)."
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
    if (result.stdout.trim()) {
      console.log(result.stdout.trim());
    }
    if (result.stderr.trim()) {
      console.log(result.stderr.trim());
    }
    return false;
  }

  if (result.stdout.trim()) {
    console.log(result.stdout.trim());
  }
  return exists(outputPptxPath);
}

async function main(): Promise<void> {
  const args = parseArgs();
  if (args.help) {
    console.log(usage());
    return;
  }

  if (!args.input || !args.pages) {
    console.log(usage());
    process.exitCode = 1;
    return;
  }

  if (!(await exists(args.input))) {
    throw new Error(`Input PPTX not found: ${args.input}`);
  }

  const outputPptx = args.inPlace ? args.input : (args.output ?? defaultOutputPath(args.input));
  const pdfOutput = args.exportPdf ? (args.pdfOutput ?? defaultPdfOutputPath(outputPptx)) : undefined;
  const slideCount = await slideCountFromPptx(args.input);
  const plan = parsePageSpec(args.pages, slideCount, args.allowDuplicates);

  await mkdir(resolve(process.cwd(), dirname(outputPptx)), { recursive: true });
  const backupPath = await backupExistingFile(outputPptx, args.inPlace ? "before_reorder" : "overwritten_by_reorder");
  if (backupPath) {
    console.log(`Backup: ${backupPath}`);
  }

  const ok = await applyWithPowerPointCom(args.input, outputPptx, pdfOutput, plan);
  if (!ok) {
    throw new Error("PowerPoint COM reorder failed. Run on Windows with PowerPoint installed.");
  }

  const fileStats = await stat(resolve(process.cwd(), outputPptx));
  await writePlan(outputPptx, args.input, pdfOutput, plan);
  console.log(`Output PPTX: ${outputPptx} (${fileStats.size} bytes)`);
  if (pdfOutput) {
    const pdfStats = await stat(resolve(process.cwd(), pdfOutput));
    console.log(`Output PDF: ${pdfOutput} (${pdfStats.size} bytes)`);
  }
}

await main();
