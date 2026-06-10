import { spawn, spawnSync } from "node:child_process";
import {
  access,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";

import { chapterPaths } from "../src/chapter_paths.js";

interface InputFile {
  path: string;
  name: string;
  mtimeMs: number;
}

interface SupplementBundle {
  id: string;
  label: string;
  html: InputFile;
  pdf?: InputFile | undefined;
  equationRegistry?: InputFile | undefined;
  source: "manifest" | "directory" | "flat";
  order: number;
  warnings: string[];
}

interface ManifestSet {
  id?: string;
  label?: string;
  html: string;
  pdf?: string;
  referencePdf?: string;
  json?: string;
  equationRegistry?: string;
  order?: number;
}

interface SupplementManifest {
  sets: ManifestSet[];
}

interface ProcessedBundle extends SupplementBundle {
  partDir: string;
  deckPptxPath: string;
  deckPdfPath: string;
}

const defaultSupplementChapterId = "chSupplement";
const tsxCliPath = resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const tscCliPath = resolve(process.cwd(), "node_modules/typescript/lib/tsc.js");
const archiveStamp = process.env.CHAPTER_INPUT_ARCHIVE_STAMP ?? new Date().toISOString().replace(/[:.]/g, "-");

function argValue(name: string): string | undefined {
  const prefix = `${name}=`;
  for (let index = 0; index < process.argv.length; index += 1) {
    const arg = process.argv[index];
    if (arg === name) {
      return process.argv[index + 1];
    }
    if (arg?.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), path));
    return true;
  } catch {
    return false;
  }
}

function isHtml(name: string): boolean {
  return /\.html?$/i.test(name);
}

function isPdf(name: string): boolean {
  return /\.pdf$/i.test(name);
}

function isJson(name: string): boolean {
  return /\.json$/i.test(name);
}

function safeId(value: string): string {
  const cleaned = value
    .normalize("NFKC")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || "supplement";
}

function stem(name: string): string {
  return basename(name, extname(name));
}

function normalizedKey(name: string): string {
  return stem(name)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/\b(gemini|code)\b/g, "")
    .replace(/\b(slides?|source|reference|ref|equations?|equation|registry|eq|json|html|pdf)\b/g, "")
    .replace(/equation[_ -]*registry/g, "")
    .replace(/slide[_ -]*reference/g, "")
    .replace(/[-_\s]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function tokens(value: string): string[] {
  return normalizedKey(value)
    .split(/[_\s-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !/^\d{8,}$/.test(token));
}

function longestCommonSubstringLength(left: string, right: string): number {
  if (!left || !right) {
    return 0;
  }
  const previous = new Array<number>(right.length + 1).fill(0);
  let best = 0;
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = 0;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const backup = previous[rightIndex] ?? 0;
      if (left[leftIndex - 1] === right[rightIndex - 1]) {
        previous[rightIndex] = diagonal + 1;
        best = Math.max(best, previous[rightIndex] ?? 0);
      } else {
        previous[rightIndex] = 0;
      }
      diagonal = backup;
    }
  }
  return best;
}

function relationScore(htmlName: string, candidateName: string): number {
  const htmlKey = normalizedKey(htmlName);
  const candidateKey = normalizedKey(candidateName);
  if (!htmlKey || !candidateKey) {
    return 0;
  }
  if (htmlKey === candidateKey) {
    return 100;
  }
  if (candidateKey.startsWith(htmlKey) || htmlKey.startsWith(candidateKey)) {
    return 90;
  }
  if (candidateKey.includes(htmlKey) || htmlKey.includes(candidateKey)) {
    return 80;
  }

  const htmlTokens = new Set(tokens(htmlName));
  const candidateTokens = new Set(tokens(candidateName));
  const sharedTokens = [...htmlTokens].filter((token) => candidateTokens.has(token));
  const tokenScore = sharedTokens.length > 0
    ? Math.min(70, 25 + sharedTokens.length * 15)
    : 0;
  const compactHtml = htmlKey.replace(/_/g, "");
  const compactCandidate = candidateKey.replace(/_/g, "");
  const commonLength = longestCommonSubstringLength(compactHtml, compactCandidate);
  const minLength = Math.min(compactHtml.length, compactCandidate.length);
  const substringScore = minLength > 0 ? Math.round((commonLength / minLength) * 55) : 0;
  return Math.max(tokenScore, substringScore);
}

async function inputFile(path: string): Promise<InputFile> {
  const fileStat = await stat(resolve(process.cwd(), path));
  return {
    path,
    name: basename(path),
    mtimeMs: fileStat.mtimeMs
  };
}

async function listFiles(dir: string): Promise<InputFile[]> {
  if (!(await exists(dir))) {
    return [];
  }
  const entries = await readdir(resolve(process.cwd(), dir), { withFileTypes: true });
  const files: InputFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    files.push(await inputFile(`${dir}/${entry.name}`));
  }
  return files.sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
}

async function listDirectories(dir: string): Promise<string[]> {
  if (!(await exists(dir))) {
    return [];
  }
  const entries = await readdir(resolve(process.cwd(), dir), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
}

function chooseCandidate(
  html: InputFile,
  candidates: InputFile[],
  usedPaths: Set<string>,
  warnings: string[],
  label: string
): InputFile | undefined {
  const available = candidates.filter((candidate) => !usedPaths.has(candidate.path));
  if (available.length === 0) {
    return undefined;
  }

  const scored = available
    .map((candidate) => ({
      candidate,
      score: relationScore(html.name, candidate.name)
    }))
    .sort((left, right) =>
      right.score - left.score ||
      left.candidate.mtimeMs - right.candidate.mtimeMs ||
      left.candidate.name.localeCompare(right.candidate.name)
    );

  const best = scored[0];
  if (!best) {
    return undefined;
  }

  const second = scored[1];
  if (second && best.score === second.score && best.score < 100) {
    throw new Error(
      `Ambiguous ${label} for ${html.path}: ${best.candidate.path} and ${second.candidate.path} both scored ${best.score}. ` +
      "Put each supplement set in its own inbox subfolder, or add input/chSupplement/inbox/manifest.json."
    );
  }

  if (best.score === 0 && available.length > 1) {
    throw new Error(
      `Could not match ${label} for ${html.path}. ` +
      "Use matching file stems, set subfolders, or input/chSupplement/inbox/manifest.json."
    );
  }

  if (best.score === 0) {
    warnings.push(`${label}: used the only available candidate ${best.candidate.path}.`);
  }

  usedPaths.add(best.candidate.path);
  return best.candidate;
}

async function manifestBundles(inboxDir: string): Promise<SupplementBundle[] | undefined> {
  const manifestPath = `${inboxDir}/manifest.json`;
  if (!(await exists(manifestPath))) {
    return undefined;
  }
  const manifest = JSON.parse(await readFile(resolve(process.cwd(), manifestPath), "utf8")) as SupplementManifest;
  if (!Array.isArray(manifest.sets)) {
    throw new Error(`${manifestPath} must contain a "sets" array.`);
  }

  const bundles: SupplementBundle[] = [];
  for (let index = 0; index < manifest.sets.length; index += 1) {
    const set = manifest.sets[index];
    if (!set?.html) {
      throw new Error(`${manifestPath}: sets[${index}].html is required.`);
    }
    const htmlPath = `${inboxDir}/${set.html}`;
    const pdfPath = set.referencePdf ?? set.pdf;
    const equationRegistryPath = set.equationRegistry ?? set.json;
    if (!(await exists(htmlPath))) {
      throw new Error(`${manifestPath}: HTML not found: ${set.html}`);
    }
    if (pdfPath && !(await exists(`${inboxDir}/${pdfPath}`))) {
      throw new Error(`${manifestPath}: PDF not found: ${pdfPath}`);
    }
    if (equationRegistryPath && !(await exists(`${inboxDir}/${equationRegistryPath}`))) {
      throw new Error(`${manifestPath}: JSON not found: ${equationRegistryPath}`);
    }

    bundles.push({
      id: safeId(set.id ?? stem(set.html)),
      label: set.label ?? set.id ?? stem(set.html),
      html: await inputFile(htmlPath),
      pdf: pdfPath ? await inputFile(`${inboxDir}/${pdfPath}`) : undefined,
      equationRegistry: equationRegistryPath ? await inputFile(`${inboxDir}/${equationRegistryPath}`) : undefined,
      source: "manifest",
      order: set.order ?? index + 1,
      warnings: []
    });
  }

  return bundles.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

async function directoryBundles(inboxDir: string): Promise<SupplementBundle[]> {
  const directories = await listDirectories(inboxDir);
  const bundles: SupplementBundle[] = [];

  for (const directoryName of directories) {
    const setDir = `${inboxDir}/${directoryName}`;
    const files = await listFiles(setDir);
    const htmlFiles = files.filter((file) => isHtml(file.name));
    if (htmlFiles.length === 0) {
      continue;
    }
    const pdfFiles = files.filter((file) => isPdf(file.name));
    const jsonFiles = files.filter((file) => isJson(file.name));
    const usedPdfs = new Set<string>();
    const usedJsons = new Set<string>();

    for (let index = 0; index < htmlFiles.length; index += 1) {
      const html = htmlFiles[index] as InputFile;
      const warnings: string[] = [];
      const suffix = htmlFiles.length > 1 ? `_${index + 1}_${safeId(stem(html.name))}` : "";
      bundles.push({
        id: safeId(`${directoryName}${suffix}`),
        label: htmlFiles.length > 1 ? `${directoryName} / ${stem(html.name)}` : directoryName,
        html,
        pdf: chooseCandidate(html, pdfFiles, usedPdfs, warnings, "reference PDF"),
        equationRegistry: chooseCandidate(html, jsonFiles, usedJsons, warnings, "equation registry"),
        source: "directory",
        order: bundles.length + 1,
        warnings
      });
    }
  }

  return bundles;
}

async function flatBundles(inboxDir: string, startOrder: number): Promise<SupplementBundle[]> {
  const files = await listFiles(inboxDir);
  const htmlFiles = files.filter((file) => isHtml(file.name));
  const pdfFiles = files.filter((file) => isPdf(file.name));
  const jsonFiles = files.filter((file) => isJson(file.name) && file.name.toLowerCase() !== "manifest.json");
  const usedPdfs = new Set<string>();
  const usedJsons = new Set<string>();
  const bundles: SupplementBundle[] = [];

  for (let index = 0; index < htmlFiles.length; index += 1) {
    const html = htmlFiles[index] as InputFile;
    const warnings: string[] = [];
    bundles.push({
      id: safeId(stem(html.name)),
      label: stem(html.name),
      html,
      pdf: chooseCandidate(html, pdfFiles, usedPdfs, warnings, "reference PDF"),
      equationRegistry: chooseCandidate(html, jsonFiles, usedJsons, warnings, "equation registry"),
      source: "flat",
      order: startOrder + index,
      warnings
    });
  }

  return bundles;
}

async function discoverBundles(inboxDir: string): Promise<SupplementBundle[]> {
  await mkdir(resolve(process.cwd(), inboxDir), { recursive: true });
  const manifest = await manifestBundles(inboxDir);
  if (manifest) {
    return manifest;
  }

  const directorySets = await directoryBundles(inboxDir);
  const flatSets = await flatBundles(inboxDir, directorySets.length + 1);
  return [...directorySets, ...flatSets].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

function runNodeStep(label: string, commandArgs: string[]): Promise<void> {
  return new Promise((resolveStep, rejectStep) => {
    console.log(`\n[supplement] ${label}`);
    const child = spawn(process.execPath, commandArgs, {
      cwd: process.cwd(),
      stdio: "inherit"
    });

    child.on("error", rejectStep);
    child.on("exit", (code) => {
      if (code === 0) {
        resolveStep();
        return;
      }
      rejectStep(new Error(`${label} failed with exit code ${code ?? "unknown"}`));
    });
  });
}

function runTsStep(label: string, scriptPath: string, chapterId: string): Promise<void> {
  return runNodeStep(label, [tsxCliPath, scriptPath, "--chapter", chapterId]);
}

async function copyIfExists(sourcePath: string, destinationPath: string): Promise<boolean> {
  if (!(await exists(sourcePath))) {
    return false;
  }
  await mkdir(resolve(process.cwd(), dirname(destinationPath)), { recursive: true });
  await copyFile(resolve(process.cwd(), sourcePath), resolve(process.cwd(), destinationPath));
  return true;
}

async function removeIfExists(path: string): Promise<void> {
  if (await exists(path)) {
    await rm(resolve(process.cwd(), path), { force: true });
  }
}

async function archiveCurrentCanonical(chapterId: string): Promise<void> {
  const paths = chapterPaths({ chapterId });
  const archiveDir = `${paths.inputDir}/archive/${archiveStamp}/previous`;
  for (const inputPath of [
    paths.htmlPath,
    paths.referencePdfPath,
    `${paths.inputDir}/equation_registry.json`
  ]) {
    if (await exists(inputPath)) {
      await copyIfExists(inputPath, `${archiveDir}/${basename(inputPath)}`);
    }
  }
}

async function promoteBundle(bundle: SupplementBundle, chapterId: string): Promise<void> {
  const paths = chapterPaths({ chapterId });
  await mkdir(resolve(process.cwd(), paths.inputDir), { recursive: true });
  await copyFile(resolve(process.cwd(), bundle.html.path), resolve(process.cwd(), paths.htmlPath));

  if (bundle.pdf) {
    await copyFile(resolve(process.cwd(), bundle.pdf.path), resolve(process.cwd(), paths.referencePdfPath));
  } else {
    await removeIfExists(paths.referencePdfPath);
  }

  const registryPath = `${paths.inputDir}/equation_registry.json`;
  if (bundle.equationRegistry) {
    await copyFile(resolve(process.cwd(), bundle.equationRegistry.path), resolve(process.cwd(), registryPath));
  } else {
    await removeIfExists(registryPath);
  }
}

async function processBundle(bundle: SupplementBundle, chapterId: string, skipVisual: boolean): Promise<ProcessedBundle> {
  const paths = chapterPaths({ chapterId });
  const partId = `${String(bundle.order).padStart(3, "0")}_${safeId(bundle.id)}`;
  const partDir = `${paths.outputDir}/parts/${partId}`;

  console.log(`\n[supplement] Processing ${bundle.label}`);
  console.log(`[supplement] HTML: ${bundle.html.path}`);
  console.log(`[supplement] Reference PDF: ${bundle.pdf?.path ?? "none"}`);
  console.log(`[supplement] Equation registry: ${bundle.equationRegistry?.path ?? "none"}`);

  await promoteBundle(bundle, chapterId);
  await runTsStep("check inputs", "scripts/check_inputs.ts", chapterId);
  await runTsStep("inspect HTML", "scripts/inspect_html.ts", chapterId);
  await runTsStep("parse HTML to slide_data.json", "src/parse_html.ts", chapterId);
  await runTsStep("build PPTX", "src/generate_pptx.ts", chapterId);
  await runTsStep("export PDF", "scripts/export_pptx_to_pdf.ts", chapterId);
  if (!skipVisual) {
    await runTsStep("visual check", "scripts/visual_compare.ts", chapterId);
  }

  await mkdir(resolve(process.cwd(), partDir), { recursive: true });
  await copyIfExists(paths.htmlPath, `${partDir}/slides.html`);
  await copyIfExists(paths.referencePdfPath, `${partDir}/slides_reference.pdf`);
  await copyIfExists(`${paths.inputDir}/equation_registry.json`, `${partDir}/equation_registry.json`);
  await copyIfExists(paths.slideDataPath, `${partDir}/slide_data.json`);
  await copyIfExists(paths.fixReportPath, `${partDir}/fix_report.md`);
  await copyIfExists(paths.visualReportPath, `${partDir}/visual_check_report.md`);
  await copyIfExists(paths.deckPptxPath, `${partDir}/deck.pptx`);
  await copyIfExists(paths.deckPdfPath, `${partDir}/deck.pdf`);

  return {
    ...bundle,
    partDir,
    deckPptxPath: `${partDir}/deck.pptx`,
    deckPdfPath: `${partDir}/deck.pdf`
  };
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function mergeWithPowerPointCom(decks: ProcessedBundle[], outputPptx: string, outputPdf: string): Promise<boolean> {
  if (process.platform !== "win32" || decks.length === 0) {
    return false;
  }

  const deckArray = decks
    .map((deck) => psQuote(resolve(process.cwd(), deck.deckPptxPath)))
    .join(", ");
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
  Write-Output "Merged $($decks.Count) supplement deck(s)."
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

async function copySingleProcessedBundle(bundle: ProcessedBundle, outputPptx: string, outputPdf: string): Promise<void> {
  await copyFile(resolve(process.cwd(), bundle.deckPptxPath), resolve(process.cwd(), outputPptx));
  if (await exists(bundle.deckPdfPath)) {
    await copyFile(resolve(process.cwd(), bundle.deckPdfPath), resolve(process.cwd(), outputPdf));
  }
}

async function archiveInbox(inboxDir: string, archiveDir: string): Promise<void> {
  if (!(await exists(inboxDir))) {
    return;
  }
  const entries = await readdir(resolve(process.cwd(), inboxDir), { withFileTypes: true });
  const archiveInboxDir = `${archiveDir}/${archiveStamp}/inbox`;
  await mkdir(resolve(process.cwd(), archiveInboxDir), { recursive: true });

  for (const entry of entries) {
    const sourcePath = `${inboxDir}/${entry.name}`;
    const destinationPath = `${archiveInboxDir}/${entry.name}`;
    await mkdir(resolve(process.cwd(), dirname(destinationPath)), { recursive: true });
    await rename(resolve(process.cwd(), sourcePath), resolve(process.cwd(), destinationPath));
    console.log(`[supplement] Archived ${sourcePath} -> ${destinationPath}`);
  }
}

async function writeReport(
  reportPath: string,
  bundles: ProcessedBundle[],
  warnings: string[],
  outputPptx: string,
  outputPdf: string,
  method: string
): Promise<void> {
  const lines = [
    "# Supplement Deck Report",
    "",
    `- Executed at: ${new Date().toISOString()}`,
    `- Method: ${method}`,
    `- Output PPTX: \`${outputPptx}\``,
    `- Output PDF: \`${outputPdf}\``,
    `- Supplement set count: ${bundles.length}`,
    "",
    "## Sets",
    "",
    ...bundles.flatMap((bundle) => [
      `### ${bundle.order}. ${bundle.label}`,
      "",
      `- ID: \`${bundle.id}\``,
      `- Source mode: ${bundle.source}`,
      `- HTML: \`${bundle.html.path}\``,
      `- Reference PDF: ${bundle.pdf ? `\`${bundle.pdf.path}\`` : "none"}`,
      `- Equation registry: ${bundle.equationRegistry ? `\`${bundle.equationRegistry.path}\`` : "none"}`,
      `- Part PPTX: \`${bundle.deckPptxPath}\``,
      `- Part PDF: \`${bundle.deckPdfPath}\``,
      ...(bundle.warnings.length > 0 ? ["- Matching warnings:", ...bundle.warnings.map((warning) => `  - ${warning}`)] : []),
      ""
    ]),
    "## Warnings",
    "",
    ...(warnings.length > 0 ? warnings.map((warning) => `- ${warning}`) : ["- None"]),
    ""
  ];

  await mkdir(resolve(process.cwd(), dirname(reportPath)), { recursive: true });
  await writeFile(resolve(process.cwd(), reportPath), lines.join("\n"), "utf8");
}

async function main(): Promise<void> {
  const chapterId = argValue("--chapter") ?? defaultSupplementChapterId;
  const skipVisual = hasFlag("--skip-visual");
  const paths = chapterPaths({ chapterId });
  const inboxDir = `${paths.inputDir}/inbox`;
  const archiveDir = `${paths.inputDir}/archive`;
  const reportPath = `${paths.outputDir}/supplement_report.md`;
  const warnings: string[] = [];

  await mkdir(resolve(process.cwd(), paths.inputDir), { recursive: true });
  await mkdir(resolve(process.cwd(), paths.outputDir), { recursive: true });
  await mkdir(resolve(process.cwd(), inboxDir), { recursive: true });
  await mkdir(resolve(process.cwd(), archiveDir), { recursive: true });

  const bundles = await discoverBundles(inboxDir);
  if (bundles.length === 0) {
    warnings.push(`No supplement HTML files found in ${inboxDir}.`);
    await writeReport(reportPath, [], warnings, paths.deckPptxPath, paths.deckPdfPath, "no-op");
    console.log(`[warn] ${warnings[0]}`);
    return;
  }

  process.env.CHAPTER_INPUT_ARCHIVE_STAMP = archiveStamp;

  await runNodeStep("typecheck", [tscCliPath, "--noEmit"]);
  await archiveCurrentCanonical(chapterId);

  const processed: ProcessedBundle[] = [];
  for (const bundle of bundles) {
    processed.push(await processBundle(bundle, chapterId, skipVisual));
  }

  let method = "single supplement copy";
  if (processed.length === 1) {
    await copySingleProcessedBundle(processed[0] as ProcessedBundle, paths.deckPptxPath, paths.deckPdfPath);
  } else if (await mergeWithPowerPointCom(processed, paths.deckPptxPath, paths.deckPdfPath)) {
    method = "PowerPoint COM merge";
  } else {
    method = "manual merge required";
    warnings.push("Automatic supplement merge requires PowerPoint COM on Windows.");
  }

  await writeReport(reportPath, processed, warnings, paths.deckPptxPath, paths.deckPdfPath, method);
  if (warnings.length === 0 || !warnings.some((warning) => warning.includes("requires PowerPoint COM"))) {
    await archiveInbox(inboxDir, archiveDir);
  }

  console.log(`\n[supplement] Done: ${paths.deckPptxPath}`);
  console.log(`[supplement] Report: ${reportPath}`);
}

await main();
