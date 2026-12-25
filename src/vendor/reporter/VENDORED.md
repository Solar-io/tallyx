# Vendored: the shared report package (send path only)

A copy of the parts of the shared in-app report package (GPL-3.0-or-later, Copyright solar.io)
that build, seal, sign, upload and queue a report. It is vendored so a plain clone builds on its
own. Upstream commit: `38c4a17d49d30029a30d14879319a93b11675a1b`. GPLv3 section 13 lets it be
combined with Tallyx (AGPL-3.0).

Local changes, kept small so a re-sync is a diff review:

- `bundle.ts`: a bug report no longer needs a screenshot. Tallyx attaches none, because a picture
  of the screen would carry the person's tasks. The receiving end accepts reports without one.
- The default outbox database name is `report-outbox` (Tallyx passes its own).
- Comments that pointed at private documents are reworded; the example URL is a placeholder.

Not copied: the package's dialog, screenshot and drawing code (Tallyx has its own dialog in
`src/components/report/`), and its tests.
