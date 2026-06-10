# Git Upload Checklist

Use this checklist before pushing the project to a remote repository.

## Keep In Git

- `src/`
- `scripts/`
- `docs/` guide files, except local PDFs
- `chapters/manifest.json`
- chapter note files such as `chapters/<chapterId>/README.md`
- `package.json`, `package-lock.json`, `tsconfig.json`
- `.gitignore` and `.gitattributes`

## Keep Local Only

- `node_modules/`
- `.tools/`
- `docs/source_paper.pdf`
- `input/<chapterId>/`
- `output/<chapterId>/`
- `dist/`

## Before Push

```powershell
.\scripts\npm-local.ps1 run typecheck
.\scripts\npm-local.ps1 run check -- --chapter ch01
git status --short --ignored
```

Confirm that real slide HTML, reference PDFs, source papers, generated PPTX/PDF files, and preview images are ignored unless you intentionally want to publish them.

## First Upload

```powershell
git init
git add .
git status --short
git commit -m "Initial slide conversion workspace"
git remote add origin <repository-url>
git push -u origin main
```

If Git creates the default branch as `master`, either push that branch or rename it with:

```powershell
git branch -M main
```
