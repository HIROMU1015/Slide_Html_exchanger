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
  equationId?: string;
  source?: string;
  notes?: string;
}

export interface SlideTextBlock {
  id: string;
  role: SlideTextRole;
  source: string;
  classes?: string[];
  parentClasses?: string[];
  layout?: SlideElementLayout;
  text: string;
  html?: string;
  equationId?: string;
  items?: string[];
}

export interface SlideLeadCandidate {
  source: string;
  text: string;
  html?: string;
}

export interface SlideCardStructure {
  index: number;
  classes?: string[];
  layout?: SlideElementLayout;
  active?: boolean;
  number?: string;
  header?: string;
  headerHtml?: string;
  text: string;
  html?: string;
  items: string[];
  itemHtmls?: string[];
}

export interface SlideFlowStructure {
  index: number;
  direction: "horizontal" | "vertical";
  layout?: SlideElementLayout;
  items: string[];
  itemHtmls?: string[];
  arrows: string[];
}

export interface SlideElementLayout {
  x: number;
  y: number;
  w: number;
  h: number;
  classes?: string[];
  html?: string;
  text?: string;
  color?: string;
  backgroundColor?: string;
  borderColor?: string;
  borderLeftColor?: string;
  borderLeftWidth?: number;
  borderTopColor?: string;
  borderTopWidth?: number;
  borderRadius?: number;
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: string;
  textAlign?: string;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  container?: SlideElementLayout;
  children?: SlideElementLayout[];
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
    layout?: SlideElementLayout;
    text: string;
    html?: string;
    equationId?: string;
  }>;
  notes: string[];
}

export interface Slide {
  index: number;
  chapter?: string;
  slide?: string;
  template?: string;
  title?: string;
  titleHtml?: string;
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
