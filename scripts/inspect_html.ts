import { parseHtmlDeck } from "../src/parse_html.js";
import { currentChapterPaths } from "../src/chapter_paths.js";

const paths = currentChapterPaths();
const data = await parseHtmlDeck({
  htmlPath: paths.htmlPath,
  referencePdfPath: paths.referencePdfPath,
  templatePptxPath: paths.templatePptxPath,
  slideDataPath: paths.slideDataPath,
  reportPath: paths.fixReportPath,
  writeFiles: false
});

const report = {
  chapter: paths.chapterId,
  source: data.source.html,
  deckSelector: data.deck.selector,
  slideSelector: data.deck.slideSelector,
  slideCount: data.deck.slideCount,
  warnings: data.warnings,
  slides: data.slides.map((slide) => ({
    index: slide.index,
    chapter: slide.chapter ?? null,
    slide: slide.slide ?? null,
    title: slide.title ?? null,
    leadSource: slide.lead?.source ?? null,
    layoutTypes: slide.visualStructure.layoutTypes,
    recognizedClasses: slide.visualStructure.recognizedClasses,
    counts: slide.visualStructure.counts,
    warnings: slide.warnings
  }))
};

console.log(JSON.stringify(report, null, 2));
