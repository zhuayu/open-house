---
name: open-design-homepage
title: openhouse Homepage
description: An interactive openhouse product page built with React Three Fiber and Next.js. The preview combines a 3D wordmark, responsive parallax, variable fonts and scroll-driven motion.
license: MIT
---

# openhouse Homepage

An openhouse demonstration of a 3D product landing page in the sandboxed preview.

Use the page as a visual reference for a WebGL product site. Adapt the copy, work samples and links to the project brief.

## What it is

- **Interactive 3D hero** — a real-time `openhouse` wordmark rendered with **React Three Fiber / Three.js**, plus a cursor-reactive parallax layer and a floating sticker collage.
- **Scroll-driven narrative** — the work grid, capabilities copy, and decorative stickers animate as the page scrolls.
- **Work details** — open a public project to view its full-size artwork, title and year. Use the arrow keys to browse, click the artwork to zoom, or press Escape to return to the same card.
- **Craft details** — custom variable fonts (TikTok Sans, Geist Mono, Departure Mono), a light/dark theme toggle, an optional ambient soundtrack, and a live clock / cursor-coordinate HUD.

## How it is built (for reference)

- **Stack**: Next.js (App Router, Turbopack build) + React Three Fiber + Three.js, exported as a static, self-contained bundle.
- **3D geometry** uses an extruded openhouse wordmark in `assets/model/hello.gltf`. The contact scene uses Draco compression. The repository build uses the decoder from the Web workspace’s Three.js dependency. It prepares `assets/geometry/models.js` from the three models so previews need no network requests for geometry. Run `node scripts/showcase.mjs` at the repository root after changing a mesh.
- **Imagery** (work thumbnails, stickers) ships as **lossless WebP** — pixel-identical to the source PNGs at a fraction of the size, so every file stays under the 1 MB repository blob limit and the template needs no external asset host.
- **Self-contained & path-portable**: all assets load relative to the entry file, so the bundle renders correctly whether served from the site root or a nested preview subpath.

The static export contains six public works and no Next.js post pages. Keep
the local WebP href, `data-work` slug and `aria-haspopup="dialog"` in both
the exported markup and the hydrated work grid. Reintroducing Next.js links
would prefetch missing pages and navigate away from the preview. Leave
external links and access-controlled entries on their existing paths.

The exported Turbopack loader normalizes each registered script URL against
`document.baseURI` before identifying its chunk. Preserve that compatibility
change when refreshing the export: sandbox preview hosts can rewrite script
attributes to absolute URLs with workspace query parameters. Comparing those
attributes directly with the relative `./assets/_next/` prefix leaves bootstrap
dependencies unresolved and the page stuck on its loading bar. Keep query
parameters on requests; only normalize chunk identity. Normalize pending-load
keys too, because Flight hydration asks for relative, unscoped chunk URLs.

The exported router keeps the serialized homepage path when its location is
`about:srcdoc`, and uses `document.baseURI` to resolve router/prefetch URLs.
Otherwise the opaque iframe URL either throws or selects a nonexistent route.
The plugin asset route permits opaque-origin reads only for declared assets
of bundled plugins, allowing WebGL textures, model fetches and fonts to load
without adding `allow-same-origin` to the preview sandbox.

## Using it

Use the plugin preview to load `example.html` over local HTTP. The fonts, textures, preprocessed 3D meshes are included in the built plugin. Browser file URLs may restrict asset loading.
