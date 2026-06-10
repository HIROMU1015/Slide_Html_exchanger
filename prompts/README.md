# Prompt Registry

This directory stores the prompts that define the HTML slide generation and PPTX conversion workflow.

## Current Prompt Set

- `gemini/gemini_unified_prompt_v5_inline_equation_registry.md`
  - Prompt passed to Gemini for generating chapter HTML.
  - Includes fixed HTML/CSS rules, equation registry handling, and `span.inline-equation[data-equation-id]` guidance.

- `gpt/gpt_project_prompt_short_v8_inline_equation.md`
  - Short GPT-side prompt for preparing chapter input packages.
  - Use this when the full prompt would be too large for ordinary chapter preparation.

- `gpt/gpt_prompt_full_v8_inline_equation_registry.md`
  - Full GPT-side prompt for preparing chapter input packages.
  - Use this when the chapter needs more detailed equation registry or layout guidance.

- `codex/codex_inline_equation_conversion_instructions.md`
  - Codex-side implementation note for converting inline equations into PowerPoint Office Math.
  - This complements the existing block equation conversion based on `.equation-box[data-equation-id]`.

## Workflow

1. GPT prepares a chapter input package and equation registry.
2. Gemini receives the Gemini prompt plus the chapter package and outputs a single chapter HTML file.
3. Codex converts the HTML into PPTX/PDF and validates visual structure, font size, and equation conversion.

## Update Rule

When prompt versions change, add the new file here instead of relying on files in `Downloads`.
Keep old versions if they are useful for comparison, and update this README so the active prompt set is clear.
