import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import JSZip from "jszip";

interface ConversionStats {
  slidesTouched: number;
  h0Count: number;
  h1Count: number;
  splitRunH0Count: number;
  splitRunH1Count: number;
  hamiltonianSimulationCount: number;
  hamiltonianCount: number;
  normalized1720Count: number;
  totalCount: number;
}

type SubscriptDigit = "0" | "1";

interface TextRunPart {
  kind: "run";
  originalXml: string;
  rPr: string;
  originalText: string;
  text: string;
}

interface RawPart {
  kind: "raw";
  xml: string;
}

type ParagraphPart = TextRunPart | RawPart;
type ConvertedTextPart = string | { subscript: SubscriptDigit; splitRun?: boolean };

const hamiltonianJa = "\u30cf\u30df\u30eb\u30c8\u30cb\u30a2\u30f3";
const hamiltonianSimulationJa = "\u30cf\u30df\u30eb\u30c8\u30cb\u30a2\u30f3\u30b7\u30df\u30e5\u30ec\u30fc\u30b7\u30e7\u30f3";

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

function preserveSpaceAttr(value: string): string {
  return /^\s|\s$|\s{2,}/.test(value) ? ' xml:space="preserve"' : "";
}

function textRun(text: string, rPr: string): string {
  if (!text) {
    return "";
  }
  return `<a:r>${rPr}<a:t${preserveSpaceAttr(text)}>${escapeXml(text)}</a:t></a:r>`;
}

function runPrOpenTag(rPr: string): string {
  const match = rPr.match(/<a:rPr\b([^>]*)>/);
  if (!match) {
    return '<a:rPr lang="ja-JP">';
  }

  const attrs = (match[1] ?? "")
    .replace(/\sbaseline="-?\d+"/g, "")
    .replace(/\sdirty="[^"]*"/g, "")
    .replace(/\ssmtClean="[^"]*"/g, "");
  return `<a:rPr${attrs}>`;
}

function runPrChildren(rPr: string): string {
  const match = rPr.match(/<a:rPr\b[^>]*>([\s\S]*?)<\/a:rPr>/);
  return match?.[1] ?? "";
}

function mathRunPr(rPr: string): string {
  const children = runPrChildren(rPr);
  const fill = children.match(/<a:solidFill\b[\s\S]*?<\/a:solidFill>/)?.[0] ?? "";
  return [
    runPrOpenTag(rPr),
    fill,
    '<a:latin typeface="Cambria Math" panose="02040503050406030204" pitchFamily="18" charset="0"/>',
    '<a:cs typeface="Cambria Math" panose="02040503050406030204" pitchFamily="18" charset="0"/>',
    "</a:rPr>"
  ].join("");
}

function ommlTextRun(text: string, mathRPr: string): string {
  return `<m:r>${mathRPr}<m:t>${escapeXml(text)}</m:t></m:r>`;
}

function ommlSubscript(subscript: SubscriptDigit, rPr: string): string {
  const mathRPr = mathRunPr(rPr);
  return [
    "<m:sSub>",
    `<m:sSubPr><m:ctrlPr>${mathRPr}</m:ctrlPr></m:sSubPr>`,
    `<m:e>${ommlTextRun("H", mathRPr)}</m:e>`,
    `<m:sub>${ommlTextRun(subscript, mathRPr)}</m:sub>`,
    "</m:sSub>"
  ].join("");
}

function mathInlineRun(subscript: SubscriptDigit, rPr: string): string {
  return [
    '<a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">',
    '<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">',
    `<m:oMath>${ommlSubscript(subscript, rPr)}</m:oMath>`,
    "</m:oMathPara>",
    "</a14:m>"
  ].join("");
}

function isTokenBoundaryBefore(value: string, index: number): boolean {
  if (index <= 0) {
    return true;
  }
  return !/[A-Z0-9_]/.test(value[index - 1] ?? "");
}

function isTokenBoundaryAfter(value: string, index: number): boolean {
  if (index >= value.length) {
    return true;
  }
  return !/[A-Z0-9_]/.test(value[index] ?? "");
}

function subscriptDigit(value: string | undefined): SubscriptDigit | undefined {
  if (value === "0" || value?.charCodeAt(0) === 0x2080) {
    return "0";
  }
  if (value === "1" || value?.charCodeAt(0) === 0x2081) {
    return "1";
  }
  return undefined;
}

function splitH0H1Text(value: string): ConvertedTextPart[] {
  const parts: ConvertedTextPart[] = [];
  let cursor = 0;

  for (let index = 0; index < value.length - 1; index += 1) {
    if (value[index] !== "H" || !isTokenBoundaryBefore(value, index)) {
      continue;
    }

    const subscript = subscriptDigit(value[index + 1]);
    if (!subscript || !isTokenBoundaryAfter(value, index + 2)) {
      continue;
    }

    if (cursor < index) {
      parts.push(value.slice(cursor, index));
    }
    parts.push({ subscript });
    cursor = index + 2;
    index += 1;
  }

  if (cursor < value.length) {
    parts.push(value.slice(cursor));
  }
  return parts;
}

function runProperties(runXml: string): string {
  const match = runXml.match(/<a:rPr\b[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/);
  return match?.[0] ?? '<a:rPr lang="ja-JP"/>';
}

function textFromRun(runXml: string): string | undefined {
  const textMatch = runXml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/);
  if (!textMatch?.[1]) {
    return undefined;
  }
  return decodeXml(textMatch[1]);
}

function replaceHamiltonian(text: string, stats: ConversionStats): string {
  return text
    .replace(/Hamiltonian\s+simulation/g, () => {
      stats.hamiltonianSimulationCount += 1;
      return hamiltonianSimulationJa;
    })
    .replace(/\u30cf\u30df\u30eb\u30c8\u30cb\u30a2\u30f3\s+simulation/g, () => {
      stats.hamiltonianSimulationCount += 1;
      return hamiltonianSimulationJa;
    })
    .replace(/Hamiltonian/g, () => {
      stats.hamiltonianCount += 1;
      return hamiltonianJa;
    });
}

function parseParagraphParts(paragraphXml: string, stats: ConversionStats): ParagraphPart[] {
  const parts: ParagraphPart[] = [];
  const runPattern = /<a:r\b[\s\S]*?<\/a:r>/g;
  let cursor = 0;

  for (const match of paragraphXml.matchAll(runPattern)) {
    const runXml = match[0];
    const index = match.index ?? 0;
    if (cursor < index) {
      parts.push({ kind: "raw", xml: paragraphXml.slice(cursor, index) });
    }

    const originalText = textFromRun(runXml);
    if (originalText === undefined) {
      parts.push({ kind: "raw", xml: runXml });
    } else {
      parts.push({
        kind: "run",
        originalXml: runXml,
        rPr: runProperties(runXml),
        originalText,
        text: replaceHamiltonian(originalText, stats)
      });
    }
    cursor = index + runXml.length;
  }

  if (cursor < paragraphXml.length) {
    parts.push({ kind: "raw", xml: paragraphXml.slice(cursor) });
  }

  return parts;
}

function nextRunPartIndex(parts: ParagraphPart[], index: number): number | undefined {
  const nextIndex = index + 1;
  return parts[nextIndex]?.kind === "run" ? nextIndex : undefined;
}

function renderConvertedChunks(chunks: ConvertedTextPart[], rPr: string, stats: ConversionStats): string {
  return chunks.map((chunk) => {
    if (typeof chunk === "string") {
      return textRun(chunk, rPr);
    }

    if (chunk.subscript === "0") {
      stats.h0Count += 1;
      if (chunk.splitRun) {
        stats.splitRunH0Count += 1;
      }
    } else {
      stats.h1Count += 1;
      if (chunk.splitRun) {
        stats.splitRunH1Count += 1;
      }
    }
    stats.totalCount += 1;
    return mathInlineRun(chunk.subscript, rPr);
  }).join("");
}

function renderParagraphParts(parts: ParagraphPart[], stats: ConversionStats): string {
  const consumedPrefixes = new Map<number, number>();
  const output: string[] = [];

  for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
    const part = parts[partIndex];
    if (!part) {
      continue;
    }
    if (part.kind === "raw") {
      output.push(part.xml);
      continue;
    }

    const consumed = consumedPrefixes.get(partIndex) ?? 0;
    const text = part.text.slice(consumed);
    if (!text) {
      continue;
    }

    const chunks: ConvertedTextPart[] = [];
    let cursor = 0;
    for (let charIndex = 0; charIndex < text.length; charIndex += 1) {
      if (text[charIndex] !== "H" || !isTokenBoundaryBefore(text, charIndex)) {
        continue;
      }

      const sameRunSubscript = subscriptDigit(text[charIndex + 1]);
      if (sameRunSubscript && isTokenBoundaryAfter(text, charIndex + 2)) {
        if (cursor < charIndex) {
          chunks.push(text.slice(cursor, charIndex));
        }
        chunks.push({ subscript: sameRunSubscript });
        cursor = charIndex + 2;
        charIndex += 1;
        continue;
      }

      const nextIndex = nextRunPartIndex(parts, partIndex);
      const nextPart = nextIndex === undefined ? undefined : parts[nextIndex];
      const nextConsumed = nextIndex === undefined ? 0 : consumedPrefixes.get(nextIndex) ?? 0;
      const nextText = nextPart?.kind === "run" ? nextPart.text.slice(nextConsumed) : "";
      const splitSubscript = charIndex === text.length - 1 ? subscriptDigit(nextText[0]) : undefined;

      if (splitSubscript && isTokenBoundaryAfter(nextText, 1)) {
        if (cursor < charIndex) {
          chunks.push(text.slice(cursor, charIndex));
        }
        chunks.push({ subscript: splitSubscript, splitRun: true });
        consumedPrefixes.set(nextIndex!, nextConsumed + 1);
        cursor = charIndex + 1;
      }
    }

    if (cursor < text.length) {
      chunks.push(text.slice(cursor));
    }

    const hasConversion = chunks.some((chunk) => typeof chunk !== "string");
    const textChangedOnlyByHamiltonian = consumed === 0 && part.text !== part.originalText;
    const unchanged = consumed === 0 && !textChangedOnlyByHamiltonian && !hasConversion;
    if (unchanged) {
      output.push(part.originalXml);
      continue;
    }

    output.push(renderConvertedChunks(chunks, part.rPr, stats));
  }

  return output.join("");
}

function replaceSlideXml(xml: string, stats: ConversionStats): string {
  const before = stats.totalCount + stats.hamiltonianCount + stats.hamiltonianSimulationCount + stats.normalized1720Count;
  const replaced = xml.replace(/<a:p\b[\s\S]*?<\/a:p>/g, (paragraphXml) => {
    const parts = parseParagraphParts(paragraphXml, stats);
    return renderParagraphParts(parts, stats);
  });
  const normalized = replaced.replace(/\bsz="1720"/g, () => {
    stats.normalized1720Count += 1;
    return 'sz="1800"';
  });
  if (stats.totalCount + stats.hamiltonianCount + stats.hamiltonianSimulationCount + stats.normalized1720Count > before) {
    stats.slidesTouched += 1;
  }
  return normalized;
}

const input = argValue("--input");
const output = argValue("--output");

if (!input) {
  throw new Error("Usage: tsx scripts/convert_h0_h1_inline_math.ts --input input.pptx [--output output.pptx]");
}

const inputPath = resolve(process.cwd(), input);
const outputPath = resolve(
  process.cwd(),
  output ?? `${dirname(input)}/${basename(input, ".pptx")}_h0h1_math.pptx`
);
const zip = await JSZip.loadAsync(await readFile(inputPath));
const slideFiles = Object.values(zip.files)
  .filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file.name))
  .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));

const stats: ConversionStats = {
  slidesTouched: 0,
  h0Count: 0,
  h1Count: 0,
  splitRunH0Count: 0,
  splitRunH1Count: 0,
  hamiltonianSimulationCount: 0,
  hamiltonianCount: 0,
  normalized1720Count: 0,
  totalCount: 0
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
console.log(`H0 converted: ${stats.h0Count}`);
console.log(`H1 converted: ${stats.h1Count}`);
console.log(`Split-run H0 converted: ${stats.splitRunH0Count}`);
console.log(`Split-run H1 converted: ${stats.splitRunH1Count}`);
console.log(`Total converted: ${stats.totalCount}`);
console.log(`Hamiltonian simulation replaced: ${stats.hamiltonianSimulationCount}`);
console.log(`Hamiltonian replaced: ${stats.hamiltonianCount}`);
console.log(`1720 font sizes normalized to 1800: ${stats.normalized1720Count}`);
