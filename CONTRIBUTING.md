# Contributing to Tallyx

Thanks for helping. Tallyx is licensed under AGPL-3.0-only (see `LICENSE`), so contributions are accepted under the same license.

## Setup

Follow "Build it yourself" in the [README](README.md). You need Node.js 22.18 or later. This repository holds the apps only: there is no server to run, and no account is needed.

## Before you open a pull request

Run these from the repository root. All must pass:

```bash
npm run typecheck
npm run test:unit
```

Add or update tests for behaviour you change. A test should fail before your fix and pass after it.

## Commits

- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat(scope): ...`, `fix(scope): ...`, `docs: ...`, `chore: ...`.
- Sign off each commit (`git commit -s`). The sign-off certifies that you have the right to submit the change under AGPL-3.0-only.
- A `feat` or `fix` that users would notice needs a changelog entry in the same commit: add `changes/unreleased/<short-slug>.json` containing `{"type": "feature" | "fix", "text": "What the user can now do, in one or two sentences."}`. Internal-only changes add a `Changelog: none` trailer to the commit message instead.

## Pull requests

- Keep a pull request to one purpose. Describe what changed and how you checked it.
- Do not include secrets, `.env` files, database files, or personal data in commits or screenshots.
- Security problems go through the private process in [SECURITY.md](SECURITY.md), not a public issue or pull request.

## Code style

Match the code around your change. TypeScript is strict.
