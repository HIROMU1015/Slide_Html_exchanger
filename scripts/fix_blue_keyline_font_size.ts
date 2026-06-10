import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";

import JSZip from "jszip";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  raw?: {
    x: number;
    y: number;
    cx: number;
    cy: number;
  };
}

interface ShapeInfo {
  index: number;
  xml: string;
  box: Box | undefined;
  text: string;
  colors: string[];
}

interface FixStats {
  slidesTouched: number;
  keylineTextShapes: number;
  rPrChanged: number;
  missingRPrAdded: number;
  autofitDisabled: number;
  textBoxesResized: number;
}

const emuPerInch = 914400;
const minTextBoxHeightEmu = 411480; // 0.45in; enough for 18pt with 1.3 line spacing.
const targetFontSize = "1800";
const keylineBlue = "1D4ED8";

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

function decodeXml(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function inches(value: string): number {
  return Number(value) / emuPerInch;
}

function shapeBox(xml: string): Box | undefined {
  const off = xml.match(/<a:off x="(-?\d+)" y="(-?\d+)"\/>/);
  const ext = xml.match(/<a:ext cx="(\d+)" cy="(\d+)"\/>/);
  if (!off || !ext) {
    return undefined;
  }
  return {
    x: inches(off[1] ?? "0"),
    y: inches(off[2] ?? "0"),
    w: inches(ext[1] ?? "0"),
    h: inches(ext[2] ?? "0"),
    raw: {
      x: Number(off[1] ?? "0"),
      y: Number(off[2] ?? "0"),
      cx: Number(ext[1] ?? "0"),
      cy: Number(ext[2] ?? "0")
    }
  };
}

function shapeText(xml: string): string {
  return [...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)]
    .map((match) => decodeXml(match[1] ?? ""))
    .join("");
}

function shapeColors(xml: string): string[] {
  return [...new Set([...xml.matchAll(/<a:srgbClr val="([0-9A-Fa-f]+)"/g)].map((match) => (match[1] ?? "").toUpperCase()))];
}

function shapesFromSlide(xml: string): ShapeInfo[] {
  return [...xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)].map((match, index) => ({
    index,
    xml: match[0],
    box: shapeBox(match[0]),
    text: shapeText(match[0]),
    colors: shapeColors(match[0])
  }));
}

function isBlueKeylineBar(shape: ShapeInfo): boolean {
  if (!shape.box) {
    return false;
  }
  return shape.colors.includes(keylineBlue) &&
    shape.box.w <= 0.18 &&
    shape.box.h >= 0.2;
}

function overlapsVertically(left: Box, right: Box): boolean {
  const leftCenter = left.y + left.h / 2;
  const rightCenter = right.y + right.h / 2;
  return Math.abs(leftCenter - rightCenter) < Math.max(0.38, left.h / 1.1);
}

function isTextToRightOfBar(shape: ShapeInfo, bar: ShapeInfo): boolean {
  if (!shape.box || !bar.box) {
    return false;
  }
  if (!shape.text.trim() && !shape.xml.includes("<a14:m")) {
    return false;
  }
  return shape.box.x > bar.box.x + bar.box.w - 0.02 &&
    shape.box.x < bar.box.x + 1.8 &&
    overlapsVertically(bar.box, shape.box);
}

function setSizeOnRPrTag(tag: string, stats: FixStats): string {
  if (/\bsz="1800"/.test(tag)) {
    return tag;
  }
  stats.rPrChanged += 1;
  if (/\bsz="\d+"/.test(tag)) {
    return tag.replace(/\bsz="\d+"/, `sz="${targetFontSize}"`);
  }
  return tag.replace(/\/?>$/, (ending) => ` sz="${targetFontSize}"${ending}`);
}

function normalizeTextRunSizes(xml: string, stats: FixStats): string {
  let replaced = xml.replace(/<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>/g, (tag) => setSizeOnRPrTag(tag, stats));
  replaced = replaced.replace(/<a:endParaRPr\b[^>]*\/>|<a:endParaRPr\b[^>]*>/g, (tag) => setSizeOnRPrTag(tag, stats));
  replaced = replaced.replace(/<a:r>((?:(?!<a:rPr\b)[\s\S])*?<a:t\b)/g, (_match, afterOpen: string) => {
    stats.missingRPrAdded += 1;
    return `<a:r><a:rPr lang="ja-JP" sz="${targetFontSize}"/>${afterOpen}`;
  });
  return replaced;
}

function disableAutofit(xml: string, stats: FixStats): string {
  let changed = false;
  let replaced = xml.replace(/<a:normAutofit\b[^>]*\/>/g, () => {
    changed = true;
    return "<a:noAutofit/>";
  });
  replaced = replaced.replace(/<a:spAutoFit\b[^>]*\/>/g, () => {
    changed = true;
    return "<a:noAutofit/>";
  });
  if (!/<a:(?:noAutofit|normAutofit|spAutoFit)\b/.test(replaced)) {
    replaced = replaced.replace(/(<a:bodyPr\b[^>]*>)/, "$1<a:noAutofit/>");
    changed = true;
  }
  if (changed) {
    stats.autofitDisabled += 1;
  }
  return replaced;
}

function resizeTextBoxIfNeeded(xml: string, shape: ShapeInfo, bar: ShapeInfo, stats: FixStats): string {
  if (!shape.box?.raw || !bar.box?.raw || shape.box.raw.cy >= minTextBoxHeightEmu) {
    return xml;
  }

  const centerY = bar.box.raw.y + bar.box.raw.cy / 2;
  const nextY = Math.max(0, Math.round(centerY - minTextBoxHeightEmu / 2));
  stats.textBoxesResized += 1;

  return xml
    .replace(/<a:off x="(-?\d+)" y="-?\d+"\/>/, `<a:off x="$1" y="${nextY}"/>`)
    .replace(/<a:ext cx="(\d+)" cy="\d+"\/>/, `<a:ext cx="$1" cy="${minTextBoxHeightEmu}"/>`);
}

function replaceShapeAt(xml: string, targetShape: ShapeInfo, replacement: string): string {
  let shapeIndex = 0;
  return xml.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (shapeXml) => {
    if (shapeIndex === targetShape.index) {
      shapeIndex += 1;
      return replacement;
    }
    shapeIndex += 1;
    return shapeXml;
  });
}

function fixSlideXml(xml: string, stats: FixStats): string {
  let currentXml = xml;
  const shapes = shapesFromSlide(xml);
  const bars = shapes.filter(isBlueKeylineBar);
  const targets = new Map<number, { shape: ShapeInfo; bar: ShapeInfo }>();

  for (const bar of bars) {
    for (const shape of shapes) {
      if (isTextToRightOfBar(shape, bar)) {
        targets.set(shape.index, { shape, bar });
      }
    }
  }

  if (targets.size === 0) {
    return xml;
  }

  for (const { shape, bar } of targets.values()) {
    let replacedShape = normalizeTextRunSizes(shape.xml, stats);
    replacedShape = disableAutofit(replacedShape, stats);
    replacedShape = resizeTextBoxIfNeeded(replacedShape, shape, bar, stats);
    if (replacedShape !== shape.xml) {
      currentXml = replaceShapeAt(currentXml, shape, replacedShape);
    }
  }

  if (currentXml !== xml) {
    stats.slidesTouched += 1;
    stats.keylineTextShapes += targets.size;
  }

  return currentXml;
}

const input = argValue("--input");
const output = argValue("--output") ?? input;

if (!input || !output) {
  throw new Error("Usage: tsx scripts/fix_blue_keyline_font_size.ts --input deck.pptx [--output deck.pptx]");
}

const inputPath = resolve(process.cwd(), input);
const outputPath = resolve(process.cwd(), output);
if (inputPath === outputPath) {
  const backupDir = resolve(process.cwd(), "dist", "backups");
  await mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupName = `${basename(input, extname(input))}.${stamp}${extname(input)}`;
  await copyFile(inputPath, resolve(backupDir, backupName));
  console.log(`Backup: ${resolve(backupDir, backupName)}`);
}

const zip = await JSZip.loadAsync(await readFile(inputPath));
const slideFiles = Object.values(zip.files)
  .filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file.name))
  .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));

const stats: FixStats = {
  slidesTouched: 0,
  keylineTextShapes: 0,
  rPrChanged: 0,
  missingRPrAdded: 0,
  autofitDisabled: 0,
  textBoxesResized: 0
};

for (const file of slideFiles) {
  const xml = await file.async("string");
  const replaced = fixSlideXml(xml, stats);
  if (replaced !== xml) {
    zip.file(file.name, replaced);
  }
}

await writeFile(outputPath, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));

console.log(`Input: ${inputPath}`);
console.log(`Output: ${outputPath}`);
console.log(`Slides touched: ${stats.slidesTouched}`);
console.log(`Key-line text shapes touched: ${stats.keylineTextShapes}`);
console.log(`Run properties changed: ${stats.rPrChanged}`);
console.log(`Missing run properties added: ${stats.missingRPrAdded}`);
console.log(`Autofit disabled: ${stats.autofitDisabled}`);
console.log(`Text boxes resized: ${stats.textBoxesResized}`);
