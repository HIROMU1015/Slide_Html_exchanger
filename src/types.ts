export type SlideElementKind =
  | "heading"
  | "lead"
  | "paragraph"
  | "list"
  | "card"
  | "flow"
  | "comparison"
  | "connector"
  | "image"
  | "table"
  | "equation"
  | "note"
  | "unknown";

export type SlideTextRole =
  | "title"
  | "lead"
  | "paragraph"
  | "list"
  | "card"
  | "equation"
  | "flow"
  | "comparison"
  | "connector"
  | "note";

export interface SlideElement {
  id: string;
  kind: SlideElementKind;
  text?: string;
  html?: string;
  source?: string;
  notes?: string;
}

export interface SlideTextBlock {
  id: string;
  role: SlideTextRole;
  source: string;
  text: string;
  html?: string;
  items?: string[];
}

export interface SlideLeadCandidate {
  source: string;
  text: string;
}

export interface SlideCardStructure {
  index: number;
  number?: string;
  header?: string;
  text: string;
  items: string[];
}

export interface SlideFlowStructure {
  index: number;
  direction: "horizontal" | "vertical";
  items: string[];
  arrows: string[];
}

export interface SlideComparisonStructure {
  columns: Array<{
    index: number;
    header?: string;
    text: string;
    items: string[];
  }>;
  dividers: string[];
}

export interface SlideVisualStructure {
  layoutTypes: string[];
  recognizedClasses: Record<string, number>;
  counts: {
    cards: number;
    equations: number;
    flowHorizontal: number;
    flowVertical: number;
    flowItems: number;
    flowArrows: number;
    vsContainers: number;
    vsColumns: number;
    lists: number;
    notes: number;
    bottomConnectors: number;
    images: number;
    svgs: number;
    tables: number;
  };
  cards: SlideCardStructure[];
  flows: SlideFlowStructure[];
  comparison?: SlideComparisonStructure;
  equations: Array<{
    index: number;
    text: string;
    html?: string;
  }>;
  notes: string[];
}

export interface Slide {
  index: number;
  chapter?: string;
  slide?: string;
  title?: string;
  lead?: SlideLeadCandidate;
  body: SlideTextBlock[];
  visualStructure: SlideVisualStructure;
  elements: SlideElement[];
  reconstructionHints: string[];
  warnings: string[];
  notes?: string;
}

export interface SlideData {
  version: 1;
  source: {
    html: string;
    referencePdf?: string;
    templatePptx?: string;
  };
  generatedAt: string | null;
  deck: {
    selector: "main.deck";
    slideSelector: "section.slide";
    slideCount: number;
    expectedAspectRatio: "16:9";
    htmlCanvas: {
      widthPx: 1280;
      heightPx: 720;
    };
  };
  slides: Slide[];
  warnings: string[];
}

export const emptySlideData: SlideData = {
  version: 1,
  source: {
    html: "input/slides.html",
    referencePdf: "input/slides_reference.pdf",
    templatePptx: "input/template.pptx"
  },
  generatedAt: null,
  deck: {
    selector: "main.deck",
    slideSelector: "section.slide",
    slideCount: 0,
    expectedAspectRatio: "16:9",
    htmlCanvas: {
      widthPx: 1280,
      heightPx: 720
    }
  },
  slides: [],
  warnings: []
};
