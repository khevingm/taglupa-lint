# Changelog

## 1.0.0

First public release.

### Lint

- 22 GA4 and ecommerce rules for `dataLayer.push` and `gtag('event', …)`, checked in the code without running it.
- Quick fixes, GA4 event name autocomplete and ecommerce snippets.
- JavaScript, TypeScript, JSX/TSX, HTML, Vue, Svelte, Astro, PHP, Blade, Liquid, Handlebars and Twig.
- English and Spanish.

### Tag inventory

- Tag inventory in the Activity Bar: every `dataLayer.push`, `gtag('event')` and helper call in the workspace, grouped by event, destination/function or file.
- Detects tracking helpers across files (imports, aliases, re-exports, hooks, CommonJS) and event names from constants and enums.
- The project is indexed in the background a few seconds after opening it.
- Status bar item with the number of tags and a CodeLens above each tracking helper ("8 tags use sendToData() · see in the map").
- Export the inventory to CSV and JSON.

### Tag map

- Interactive graph with layered and network views, search, filters and lint status.
- 3D view: rotate, zoom and fly through the graph (three.js / WebGL), with auto-rotate, search, filters and the same details panel. Particles show the direction of each tag towards the dataLayer.
- Gradient background with a dot grid, node icons, animated links and smooth transitions between views.
