# slide_project

Workspace for converting Gemini-generated HTML slides into editable PowerPoint files.

This project now uses a multi-chapter layout with top-level input and output folders. Each chapter owns its own HTML input, reference PDF, intermediate `slide_data.json`, generated PPTX/PDF, and validation reports.

## Folder Layout

```text
docs/
  CODEX_GUIDE.md
  gem_prompt.md
  source_paper.README.md
  source_paper.pdf
chapters/
  manifest.json
input/
  ch01/
    slides.html
    slides_reference.pdf
    equation_registry.json
    inbox/
    archive/
    assets/
output/
  ch01/
    slide_data.json
    deck.pptx
    deck.pdf
    fix_report.md
    visual_check_report.md
    preview/
src/
  parse_html.ts
  generate_pptx.ts
  layout_rules.ts
  rich_text.ts
  theme.ts
  types.ts
scripts/
  check_inputs.ts
  inspect_html.ts
  export_pptx_to_pdf.ts
  visual_compare.ts
  merge_decks.ts
dist/
  seminar_deck.pptx
  seminar_deck.pdf
  combined_report.md
```

The recommended workflow is now `input/<chapterId>/` for source material and `output/<chapterId>/` for generated files. The `chapters/` folder is kept for `manifest.json` and lightweight chapter notes.

## Git Upload Policy

This repository is intended to store the conversion environment, not chapter-specific source material or generated decks.

Tracked by default:

- TypeScript source under `src/`
- Utility scripts under `scripts/`
- Guide files under `docs/`
- Chapter manifest and placeholder files
- Node project files such as `package.json`, `package-lock.json`, and `tsconfig.json`

Ignored by default:

- `node_modules/` and `.tools/`
- source paper PDFs
- chapter input HTML/PDF files
- generated `slide_data.json`
- generated PPTX/PDF files, reports, and preview images
- final combined files under `dist/`

Before pushing, run:

```powershell
.\scripts\npm-local.ps1 run typecheck
.\scripts\npm-local.ps1 run check -- --chapter ch01
git status --short --ignored
```

See `docs/GIT_UPLOAD_CHECKLIST.md` for the first-upload steps.

## Shared Source Paper

Place the original paper PDF at `docs/source_paper.pdf`. This file is shared by all chapters and is optional for normal generation.

Use the paper only when equation text in `input/<chapterId>/slides.html` or `input/<chapterId>/slides_reference.pdf` is hard to read. It should be used to disambiguate equations, not to add new claims, explanations, citations, or slide content.

`npm run check` reports `docs/source_paper.pdf` as an optional input so the project can still run before the paper is supplied.

## Setup

Install Node.js 20 or newer, then run:

```bash
npm install
```

This machine also has a portable Node.js copy under `.tools/`. In PowerShell, run project commands through:

```powershell
.\scripts\npm-local.ps1 run check -- --chapter ch01
```

## Chapter Workflow

Scripts accept `--chapter <chapterId>`. If omitted, `ch01` is used.

Recommended user workflow:

1. Use one of the default chapter workspaces, `ch00` through `ch10`.
2. Place new or updated files in the chapter inbox:

```text
input/ch02/inbox/
  gemini-code-xxxx.html
  reference_new.pdf
  equation_registry.json
```

3. Ask Codex to process the chapter.

Codex can then run the full pipeline with one command:

```powershell
.\scripts\npm-local.ps1 run process:chapter -- --chapter ch02
```

This runs typecheck, input check, HTML inspection, `slide_data.json` creation, PPTX generation, PDF export, and visual validation for that chapter.

During processing, `prepare_chapter_inputs.ts` promotes the newest inbox HTML/PDF/registry files to the canonical files:

```text
input/<chapterId>/slides.html
input/<chapterId>/slides_reference.pdf
input/<chapterId>/equation_registry.json
```

Any previous canonical files are copied to `input/<chapterId>/archive/<timestamp>/previous/`.
When the full conversion pipeline completes successfully, the inbox contents are moved to `input/<chapterId>/archive/<timestamp>/inbox/`, leaving `input/<chapterId>/inbox/` empty. If the pipeline fails, the inbox is left intact.

All chapter conversions use the shared implementation in `src/`. The text size defaults, rich-text preservation, and shape templates described below apply to any chapter processed with `--chapter <chapterId>`; avoid chapter-local workarounds unless the source HTML itself requires a unique layout.

Fresh clones include empty tracked workspaces for `ch00` through `ch10`:

```text
input/chXX/
  inbox/
  archive/
  assets/
output/chXX/
  preview/
```

Only `.gitkeep` placeholders are tracked in these folders. Real chapter HTML, reference PDFs, equation registries, generated decks, exported PDFs, reports, and previews remain ignored by Git.

For manual step-by-step work, use:

```powershell
.\scripts\npm-local.ps1 run check -- --chapter ch01
.\scripts\npm-local.ps1 run inspect:html -- --chapter ch01
.\scripts\npm-local.ps1 run parse:html -- --chapter ch01
.\scripts\npm-local.ps1 run build:pptx -- --chapter ch01
.\scripts\npm-local.ps1 run export:pdf -- --chapter ch01
.\scripts\npm-local.ps1 run visual:check -- --chapter ch01
```

For temporary compatibility with the old root-level paths, pass `--legacy-root`.

## Validation Phase

After generating a chapter PPTX, run:

```powershell
.\scripts\npm-local.ps1 run typecheck
.\scripts\npm-local.ps1 run build:pptx -- --chapter ch01
.\scripts\npm-local.ps1 run export:pdf -- --chapter ch01
.\scripts\npm-local.ps1 run visual:check -- --chapter ch01
```

`export:pdf` tries LibreOffice first, then PowerPoint COM on Windows. If neither is available, create `output/<chapterId>/deck.pdf` manually from `output/<chapterId>/deck.pptx`, then run `visual:check`.

The reference PDF is a visual reference, not a pixel-perfect target. Keep slide count, titles, major text, emphasized terms, comparison labels, and flow structure intact while preserving editable PowerPoint objects.

Also perform a layout-focused side-by-side check against `input/<chapterId>/slides_reference.pdf`, preferably by creating `output/<chapterId>/preview/reference_vs_generated_sheet.png`. For this check, focus on shape types, major positions, grid/flow/card/equation/note structure, and missing or extra layout regions. Ignore text overlap, wrapping, or cramped text unless a text-fit review is explicitly requested.

## Merge Decks

Chapter order is defined in `chapters/manifest.json`. To build the combined seminar deck:

```powershell
.\scripts\npm-local.ps1 run merge:decks
```

With one enabled chapter, this copies `output/ch01/deck.pptx` to `dist/seminar_deck.pptx`. With multiple enabled chapters, the script uses PowerPoint COM on Windows to merge each chapter deck.

## Current Status

- HTML inspection: `scripts/inspect_html.ts`
- Intermediate data: `output/<chapterId>/slide_data.json`
- PPTX generation: `src/generate_pptx.ts`
- PDF export: `scripts/export_pptx_to_pdf.ts`
- Visual validation: `scripts/visual_compare.ts`
- Full validation runner: `scripts/validate_deck.ts`
- Full chapter pipeline: `scripts/process_chapter.ts`
- Final deck assembly: `scripts/merge_decks.ts`

## PPTX Reconstruction Defaults

Shared design tokens live in `src/theme.ts`. They define colors, fonts, spacing, text sizes, and strokes as defaults for reconstructing the HTML structure, not as a rigid slide template.

Key mappings:

- `.card`, `.flow-item`, `.vs-column` become editable PowerPoint shapes.
- `.equation-box` becomes editable text with a white rounded panel and a layered rounded accent left bar.
- `section.slide[data-template="toc"]` becomes an editable table-of-contents slide. The source HTML should provide `.number-card` or `.card` items with a number, title, and subtitle; PPTX generation ignores the card frames and lays the items out as a two-column TOC on the normal slide background.
- `section.slide[data-template="toc-divider"]` uses the same TOC layout as a chapter divider. Mark the next chapter item with `data-active="true"` on its `.number-card` or `.card`; that item stays in the normal text color while the other chapter items are dimmed. The title line, such as `Table of contents`, stays in the normal title color.
- `.lead`, `.text-block`, `.key-line`, `.note`, `.next-note`, and card body text use 18pt as the shared PPTX default.
- The default PPTX slide background is `THEME.colors.pageBg` in `src/theme.ts`. For one run, override it with `PPTX_SLIDE_BACKGROUND`, for example: `$env:PPTX_SLIDE_BACKGROUND='FFFFFF'; .\scripts\npm-local.ps1 run process:chapter -- --chapter ch01`.
- `strong` / `b` markup is preserved in body text, card items, and flow items, including partial bold phrases inside a sentence.
- Equation text should be plain LaTeX-style text such as `\exp{-iHt}`; do not emulate equations with bold or italic styling. On Japanese Windows, `\` may display as `¥`.
- If an equation is unclear in the HTML or reference PDF, consult `docs/source_paper.pdf` only to preserve the correct equation text.
- `.accent-text`, accent inline styles, yellow inline styles, `sup`, `sub`, and `br` are handled by `src/rich_text.ts` where practical.
- Normal text should remain editable and should not be converted into slide screenshots.

Example TOC source:

```html
<section class="slide" data-chapter="0" data-slide="2" data-template="toc">
  <h2 class="slide-title">Table of contents</h2>
  <div class="content">
    <div class="grid-3">
      <div class="number-card">
        <div class="number">01</div>
        <div class="card-title">章タイトル</div>
        <p>章のサブタイトル</p>
      </div>
    </div>
  </div>
</section>
```

For a divider slide:

```html
<section class="slide" data-chapter="0" data-slide="divider-01" data-template="toc-divider">
  <h2 class="slide-title">Table of contents</h2>
  <div class="content">
    <div class="number-card" data-active="true">
      <div class="number">01</div>
      <div class="card-title">章タイトル</div>
      <p>章のサブタイトル</p>
    </div>
  </div>
</section>
```
