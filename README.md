# slide_project

Workspace for converting Gemini-generated HTML slides into editable PowerPoint files.

This project now uses a multi-chapter layout. Each chapter owns its own HTML input, reference PDF, intermediate `slide_data.json`, generated PPTX/PDF, and validation reports.

## Folder Layout

```text
docs/
  CODEX_GUIDE.md
  gem_prompt.md
  source_paper.README.md
  source_paper.pdf
chapters/
  manifest.json
  ch01/
    input/
      slides.html
      slides_reference.pdf
    output/
      deck.pptx
      deck.pdf
      fix_report.md
      visual_check_report.md
    slide_data.json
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

Root-level `input/`, `output/`, and `slide_data.json` remain for compatibility, but the recommended workflow is `chapters/<chapterId>/`.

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

Use the paper only when equation text in `chapters/<chapterId>/input/slides.html` or `chapters/<chapterId>/input/slides_reference.pdf` is hard to read. It should be used to disambiguate equations, not to add new claims, explanations, citations, or slide content.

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

1. Ask Codex to create a new chapter folder and manifest entry, such as `ch02`.
2. Place only these files yourself:

```text
chapters/ch02/input/slides.html
chapters/ch02/input/slides_reference.pdf
```

3. Ask Codex to process the chapter.

Codex can then run the full pipeline with one command:

```powershell
.\scripts\npm-local.ps1 run process:chapter -- --chapter ch02
```

This runs typecheck, input check, HTML inspection, `slide_data.json` creation, PPTX generation, PDF export, and visual validation for that chapter.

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

`export:pdf` tries LibreOffice first, then PowerPoint COM on Windows. If neither is available, create `chapters/<chapterId>/output/deck.pdf` manually from `chapters/<chapterId>/output/deck.pptx`, then run `visual:check`.

The reference PDF is a visual reference, not a pixel-perfect target. Keep slide count, titles, major text, emphasized terms, comparison labels, and flow structure intact while preserving editable PowerPoint objects.

## Merge Decks

Chapter order is defined in `chapters/manifest.json`. To build the combined seminar deck:

```powershell
.\scripts\npm-local.ps1 run merge:decks
```

With one enabled chapter, this copies `chapters/ch01/output/deck.pptx` to `dist/seminar_deck.pptx`. With multiple enabled chapters, the script uses PowerPoint COM on Windows to merge each chapter deck.

## Current Status

- HTML inspection: `scripts/inspect_html.ts`
- Intermediate data: `chapters/<chapterId>/slide_data.json`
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
- `.equation-box` becomes editable text with light accent fill and an accent left bar.
- Equation text should be plain LaTeX-style text such as `\exp{-iHt}`; do not emulate equations with bold or italic styling. On Japanese Windows, `\` may display as `¥`.
- If an equation is unclear in the HTML or reference PDF, consult `docs/source_paper.pdf` only to preserve the correct equation text.
- `.accent-text`, accent inline styles, yellow inline styles, `sup`, `sub`, and `br` are handled by `src/rich_text.ts` where practical.
- Normal text should remain editable and should not be converted into slide screenshots.
