import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";

import JSZip from "jszip";

interface FixStats {
  slidesTouched: number;
  titlesChanged: number;
}

const targetTitle = "\u30cf\u30df\u30eb\u30c8\u30cb\u30a2\u30f3\u30b7\u30df\u30e5\u30ec\u30fc\u30b7\u30e7\u30f3";
const removedSuffix = "\u3068\u8ad6\u6587\u306e\u554f\u984c\u610f\u8b58";
const targetFontSize = "2200";
const minTitleWidthEmu = 4620000;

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

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeXml(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function shapeText(xml: string): string {
  return [...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)]
    .map((match) => decodeXml(match[1] ?? ""))
    .join("");
}

function setTagSize(tag: string): string {
  if (/\bsz="\d+"/.test(tag)) {
    return tag.replace(/\bsz="\d+"/, `sz="${targetFontSize}"`);
  }
  return tag.replace(/\/?>$/, (ending) => ` sz="${targetFontSize}"${ending}`);
}

function titleRunProperties(shapeXml: string): string {
  const rPr = shapeXml.match(/<a:rPr\b[\s\S]*?<\/a:rPr>/)?.[0] ?? '<a:rPr lang="en-US" b="1"/>';
  return rPr.replace(/<a:rPr\b[^>]*>/, (tag) => setTagSize(tag));
}

function firstParagraphProperties(shapeXml: string): string {
  return shapeXml.match(/<a:pPr\b[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/)?.[0] ?? '<a:pPr marL="0" indent="0" algn="l"><a:buNone/></a:pPr>';
}

function bodyProperties(shapeXml: string): string {
  const bodyPr = shapeXml.match(/<a:bodyPr\b[\s\S]*?<\/a:bodyPr>|<a:bodyPr\b[^>]*\/>/)?.[0] ?? '<a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"/>';
  return bodyPr
    .replace(/<a:normAutofit\b[^>]*\/>/g, "<a:noAutofit/>")
    .replace(/<a:spAutoFit\b[^>]*\/>/g, "<a:noAutofit/>");
}

function endParaProperties(rPr: string): string {
  const openTag = rPr.match(/<a:rPr\b[^>]*>/)?.[0] ?? '<a:rPr lang="en-US"/>';
  const attrs = openTag
    .replace(/^<a:rPr/, "")
    .replace(/>$/, "")
    .replace(/\sb="[^"]*"/g, "")
    .replace(/\si="[^"]*"/g, "");
  return `<a:endParaRPr${attrs}/>`;
}

function replacementTextBody(shapeXml: string): string {
  const rPr = titleRunProperties(shapeXml);
  return [
    "<p:txBody>",
    bodyProperties(shapeXml),
    "<a:lstStyle/>",
    "<a:p>",
    firstParagraphProperties(shapeXml),
    `<a:r>${rPr}<a:t>${escapeXml(targetTitle)}</a:t></a:r>`,
    endParaProperties(rPr),
    "</a:p>",
    "</p:txBody>"
  ].join("");
}

function resizeTitleShape(shapeXml: string): string {
  const ext = shapeXml.match(/<a:ext cx="(\d+)" cy="(\d+)"\/>/);
  if (!ext) {
    return shapeXml;
  }
  const currentWidth = Number(ext[1] ?? "0");
  if (currentWidth >= minTitleWidthEmu) {
    return shapeXml;
  }
  return shapeXml.replace(/<a:ext cx="\d+" cy="(\d+)"\/>/, `<a:ext cx="${minTitleWidthEmu}" cy="$1"/>`);
}

function shouldReplaceShape(shapeXml: string): boolean {
  const text = shapeText(shapeXml);
  return text === targetTitle || (text.includes(targetTitle) && text.includes(removedSuffix));
}

function replaceSlideXml(xml: string, stats: FixStats): string {
  let touched = false;
  const replaced = xml.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (shapeXml) => {
    if (!shouldReplaceShape(shapeXml)) {
      return shapeXml;
    }
    touched = true;
    stats.titlesChanged += 1;
    return resizeTitleShape(shapeXml.replace(/<p:txBody\b[\s\S]*?<\/p:txBody>/, replacementTextBody(shapeXml)));
  });

  if (touched) {
    stats.slidesTouched += 1;
  }
  return replaced;
}

const input = argValue("--input");
const output = argValue("--output") ?? input;

if (!input || !output) {
  throw new Error("Usage: tsx scripts/fix_toc_major1_title.ts --input deck.pptx [--output deck.pptx]");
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
  titlesChanged: 0
};

for (const file of slideFiles) {
  const xml = await file.async("string");
  const replaced = replaceSlideXml(xml, stats);
  if (replaced !== xml) {
    zip.file(file.name, replaced);
  }
}

await writeFile(outputPath, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));

console.log(`Input: ${inputPath}`);
console.log(`Output: ${outputPath}`);
console.log(`Slides touched: ${stats.slidesTouched}`);
console.log(`Titles changed: ${stats.titlesChanged}`);
