# SubZeroDev.Adventures.Content

The published home of the campaign JSON [`SubZeroDev.Adventures`](https://github.com/The-Running-Dev/SubZeroDev.Adventures)
fetches at runtime.

Today, Adventures gets campaign content by submoduling the entire
[`SubZeroDev.GameEngine`](https://github.com/The-Running-Dev/SubZeroDev.GameEngine) repo and
running its exporter at build time — content only ships when the player repo ships. This repo
exists to break that coupling: it submodules the engine itself, runs the same exporter, and
**publishes** the result at this repo's Pages root, so Adventures can fetch fresh content
without a redeploy.

## Status

In progress. Concretely real:

- The wire format this repo publishes to (`formatVersion` 2 — a `kindId`-discriminated
  `content` field, manifest entries carrying `id`/`version`/`digest` rather than bare
  filenames) is graduated, real engine surface — no longer the "SPIKE: not a contract"
  disclaimer `SubZeroDev.GameEngine`'s `index.ts` used to carry.
- The shape is governed by a real, generated contract in
  [`SubZeroDev.ServiceContract`](https://github.com/The-Running-Dev/SubZeroDev.ServiceContract)
  (the content-document contract there), not hand-authored — end-to-end verified with `ajv`
  against real campaign JSON, including that a document with the wrong kind's content shape is
  correctly rejected. That validation is what caught a real, pre-existing engine defect
  (`ComparisonCondition.value` required but not always present on the wire) before it ever
  reached this stage — see `SubZeroDev.GameEngine`'s `0.6.1`.
- Both land on real `main` branches:
  [`SubZeroDev.GameEngine`#294](https://github.com/The-Running-Dev/SubZeroDev.GameEngine/pull/294)
  (rebase-merged) for the graduation, and `SubZeroDev.ServiceContract`'s `main` for the content
  contract (this org's branch protection allows a direct push there; GameEngine's does not,
  hence the PR).
- Published via an `actions/deploy-pages` workflow, mirroring `SubZeroDev.Adventures`'s own
  `.github/workflows/deploy.yml`. The campaign JSON lives at this repo's root and is served at
  the Pages root — `manifest.json` here is `/manifest.json` there, no intermediate path
  segment. `scripts/build-site.mjs` assembles the deployed artifact from the manifest's own
  file list, so nothing outside the published content (`scripts/`, `site/`, the submodules) can
  be served by accident.
- A deploy from `main` then calls the running Adventures server's `POST /api/content/refresh`
  (the `refresh` job in `.github/workflows/deploy.yml`), which rebuilds its catalog from what
  was just published. It needs the `CONTENT_REFRESH_SECRET` Actions secret, the same value the
  Adventures deployment holds. Without it the job warns and skips. A non-2xx answer fails the
  run, and a 502 means the server could not build the new content and kept the previous catalog.
- A generated `index.html` lists the published campaigns at the Pages root, so browsing it in a
  browser renders instead of 404ing. It is a content index, not a playable site — fetching the
  manifest and campaign JSON directly remains the supported path.

## Translating

`npm run translate` fills in the Bulgarian that is missing from the published campaigns:

```powershell
npm run translate -- --dry-run
```

```powershell
npm run translate -- --campaign bulgaria-driving
```

Without `--campaign` it runs over every campaign in `manifest.json`. It needs a signed-in
`codex` CLI, or `OPENAI_API_KEY` with `--backend openai`. Authored text in
`translations/authored/` always wins and is never sent. Machine output goes to
`translations/generated/` and is **unreviewed**. After editing
`bulgaria-bureaucracy.bg.ts`, run `npm run export:authored`.

`npm run build:site` turns both folders into `translations/<id>.<locale>.json` on the published
site, so committing a file there publishes it, reviewed or not.

## `site/`

Not part of the publish pipeline. See [`site/README.md`](site/README.md) — it is a parked,
unadapted copy of the engine's own landing page, kept as the starting point for a future
community-facing UI, not for anything this repo currently ships.
