import { access, mkdir, readdir, rename, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { currentChapterPaths } from "../src/chapter_paths.js";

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

async function uniquePath(path: string): Promise<string> {
  if (!(await exists(path))) {
    return path;
  }

  const dotIndex = basename(path).lastIndexOf(".");
  const base = dotIndex > 0 ? path.slice(0, path.length - (basename(path).length - dotIndex)) : path;
  const extension = dotIndex > 0 ? basename(path).slice(dotIndex) : "";
  for (let index = 1; index < 1000; index += 1) {
    const candidate = `${base}_${index}${extension}`;
    if (!(await exists(candidate))) {
      return candidate;
    }
  }
  throw new Error(`Could not create unique archive path for ${path}`);
}

if (!(await exists(inboxDir))) {
  console.log(`[ok] Inbox cleanup: ${inboxDir} does not exist.`);
  process.exit(0);
}

const entries = await readdir(resolve(process.cwd(), inboxDir));
const movableEntries: string[] = [];
for (const entry of entries) {
  const sourcePath = `${inboxDir}/${entry}`;
  const entryStat = await stat(resolve(process.cwd(), sourcePath));
  if (entryStat.isFile() || entryStat.isDirectory()) {
    movableEntries.push(entry);
  }
}

if (movableEntries.length === 0) {
  console.log(`[ok] Inbox cleanup: ${inboxDir} is already empty.`);
  process.exit(0);
}

const archiveInboxDir = `${archiveDir}/${archiveStamp}/inbox`;
await mkdir(resolve(process.cwd(), archiveInboxDir), { recursive: true });

for (const entry of movableEntries) {
  const sourcePath = `${inboxDir}/${entry}`;
  const destinationPath = await uniquePath(`${archiveInboxDir}/${entry}`);
  await mkdir(resolve(process.cwd(), dirname(destinationPath)), { recursive: true });
  await rename(resolve(process.cwd(), sourcePath), resolve(process.cwd(), destinationPath));
  console.log(`[ok] Inbox cleanup: archived ${sourcePath} -> ${destinationPath}.`);
}
