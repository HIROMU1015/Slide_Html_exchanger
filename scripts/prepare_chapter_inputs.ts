import { access, copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { currentChapterPaths } from "../src/chapter_paths.js";

interface Candidate {
  path: string;
  mtimeMs: number;
}

const paths = currentChapterPaths();
const inboxDir = `${paths.inputDir}/inbox`;
const archiveDir = `${paths.inputDir}/archive`;
const archiveStamp = process.env.CHAPTER_INPUT_ARCHIVE_STAMP ?? new Date().toISOString().replace(/[:.]/g, "-");

async function exists(path: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), path));
    return true;
  } catch {
    return false;
  }
}

async function filesAreSame(left: string, right: string): Promise<boolean> {
  if (!(await exists(left)) || !(await exists(right))) {
    return false;
  }
  const [leftBuffer, rightBuffer] = await Promise.all([
    readFile(resolve(process.cwd(), left)),
    readFile(resolve(process.cwd(), right))
  ]);
  return leftBuffer.equals(rightBuffer);
}

async function newestCandidate(inputDir: string, pattern: RegExp, destinationPath: string): Promise<Candidate | undefined> {
  const destinationName = basename(destinationPath).toLowerCase();
  if (!(await exists(inputDir))) {
    return undefined;
  }

  const files = await readdir(resolve(process.cwd(), inputDir));
  const candidates: Candidate[] = [];

  for (const file of files) {
    if (file.toLowerCase() === destinationName || !pattern.test(file)) {
      continue;
    }
    const relativePath = `${inputDir}/${file}`;
    const fileStat = await stat(resolve(process.cwd(), relativePath));
    if (fileStat.isFile()) {
      candidates.push({ path: relativePath, mtimeMs: fileStat.mtimeMs });
    }
  }

  return candidates.sort((left, right) =>
    right.mtimeMs - left.mtimeMs || left.path.localeCompare(right.path)
  )[0];
}

async function archiveCurrentDestination(destinationPath: string): Promise<void> {
  if (!(await exists(destinationPath))) {
    return;
  }

  const archivePath = `${archiveDir}/${archiveStamp}/previous/${basename(destinationPath)}`;
  await mkdir(resolve(process.cwd(), dirname(archivePath)), { recursive: true });
  await copyFile(resolve(process.cwd(), destinationPath), resolve(process.cwd(), archivePath));
}

async function promoteCandidate(label: string, pattern: RegExp, destinationPath: string): Promise<void> {
  const inboxCandidate = await newestCandidate(inboxDir, pattern, destinationPath);
  const fallbackCandidate = !inboxCandidate && !(await exists(destinationPath))
    ? await newestCandidate(paths.inputDir, pattern, destinationPath)
    : undefined;
  const candidate = inboxCandidate ?? fallbackCandidate;
  if (!candidate) {
    console.log(`[ok] ${label}: no inbox input found.`);
    return;
  }

  if (await filesAreSame(candidate.path, destinationPath)) {
    console.log(`[ok] ${label}: ${destinationPath} already matches ${candidate.path}.`);
    return;
  }

  await archiveCurrentDestination(destinationPath);
  await mkdir(resolve(process.cwd(), dirname(destinationPath)), { recursive: true });
  await copyFile(resolve(process.cwd(), candidate.path), resolve(process.cwd(), destinationPath));
  console.log(`[ok] ${label}: promoted ${candidate.path} -> ${destinationPath}.`);
}

await mkdir(resolve(process.cwd(), inboxDir), { recursive: true });
await mkdir(resolve(process.cwd(), archiveDir), { recursive: true });

await promoteCandidate("HTML slides", /\.html$/i, paths.htmlPath);
await promoteCandidate("Reference PDF", /\.pdf$/i, paths.referencePdfPath);
await promoteCandidate("Equation registry", /equation_registry.*\.json$/i, `${paths.inputDir}/equation_registry.json`);
