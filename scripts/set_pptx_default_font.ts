import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import JSZip from "jszip";

interface FontArgs {
  inputPath: string;
  fontFace: string;
}

interface FontUpdateStats {
  xmlFilesTouched: number;
  replacements: number;
  skippedMathBlocks: number;
}

function parseArgs(argv = process.argv.slice(2)): FontArgs {
  let inputPath = "dist/seminar_deck.pptx";
  let fontFace = "Meiryo UI";

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--input") {
      inputPath = argv[index + 1] ?? inputPath;
      index += 1;
      continue;
    }
    if (arg?.startsWith("--input=")) {
      inputPath = arg.slice("--input=".length);
      continue;
    }
    if (arg === "--font") {
      fontFace = argv[index + 1] ?? fontFace;
      index += 1;
      continue;
    }
    if (arg?.startsWith("--font=")) {
      fontFace = arg.slice("--font=".length);
    }
  }

  return { inputPath, fontFace };
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function updateFontTags(xml: string, fontFace: string): { xml: string; replacements: number } {
  let replacements = 0;
  const escapedFont = escapeXmlAttribute(fontFace);
  const updated = xml.replace(
    /(<a:(?:latin|ea|cs)\b[^>]*?\stypeface=")([^"]*)("[^>]*>)/g,
    (match: string, before: string, typeface: string, after: string) => {
      if (typeface === fontFace || typeface === "Cambria Math") {
        return match;
      }
      replacements += 1;
      return `${before}${escapedFont}${after}`;
    }
  );

  return { xml: updated, replacements };
}

function updateXmlOutsideOfficeMath(xml: string, fontFace: string): { xml: string; replacements: number; mathBlocks: number } {
  const mathBlockPattern = /<a14:m\b[\s\S]*?<\/a14:m>/g;
  let cursor = 0;
  let replacements = 0;
  let mathBlocks = 0;
  const parts: string[] = [];

  for (const match of xml.matchAll(mathBlockPattern)) {
    const index = match.index ?? 0;
    const before = updateFontTags(xml.slice(cursor, index), fontFace);
    parts.push(before.xml);
    replacements += before.replacements;
    parts.push(match[0]);
    mathBlocks += 1;
    cursor = index + match[0].length;
  }

  const after = updateFontTags(xml.slice(cursor), fontFace);
  parts.push(after.xml);
  replacements += after.replacements;

  return { xml: parts.join(""), replacements, mathBlocks };
}

async function setPptxDefaultFont(args: FontArgs): Promise<void> {
  const absoluteInput = resolve(process.cwd(), args.inputPath);
  const zip = await JSZip.loadAsync(await readFile(absoluteInput));
  const stats: FontUpdateStats = {
    xmlFilesTouched: 0,
    replacements: 0,
    skippedMathBlocks: 0
  };

  const xmlFiles = Object.values(zip.files).filter((file) =>
    !file.dir &&
    file.name.startsWith("ppt/") &&
    file.name.endsWith(".xml")
  );

  for (const file of xmlFiles) {
    const xml = await file.async("string");
    const updated = updateXmlOutsideOfficeMath(xml, args.fontFace);
    stats.skippedMathBlocks += updated.mathBlocks;
    if (updated.replacements === 0) {
      continue;
    }
    zip.file(file.name, updated.xml);
    stats.xmlFilesTouched += 1;
    stats.replacements += updated.replacements;
  }

  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE"
  });
  const tempPath = `${absoluteInput}.tmp`;
  await writeFile(tempPath, buffer);
  await rename(tempPath, absoluteInput);

  console.log(`Updated ${args.inputPath}`);
  console.log(`- Font: ${args.fontFace}`);
  console.log(`- XML files touched: ${stats.xmlFilesTouched}`);
  console.log(`- Typeface replacements: ${stats.replacements}`);
  console.log(`- Office Math blocks left unchanged: ${stats.skippedMathBlocks}`);
}

await setPptxDefaultFont(parseArgs());
