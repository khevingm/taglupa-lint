// Empaqueta la extensión y el panel del grafo, y regenera los snippets.
//   dist/extension.cjs  src/extension.js con @babel/parser dentro (Node, lo carga VS Code)
//   dist/graph.js       src/webview/graph.js con Cytoscape dentro (navegador del Webview)
//   dist/graph3d.js     src/webview/graph3d.js con three.js y 3d-force-graph (vista 3D, se carga aparte)
//   dist/graph.css      estilos del panel
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import './snippets.mjs';

const common = { bundle: true, minify: true, legalComments: 'eof', logLevel: 'info' };

await build({
  ...common,
  entryPoints: ['src/extension.js'],
  outfile: 'dist/extension.cjs',
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  external: ['vscode'],
});

await build({
  ...common,
  entryPoints: ['src/webview/graph.js'],
  outfile: 'dist/graph.js',
  format: 'iife',
  platform: 'browser',
  target: 'chrome110',
});

// Vista 3D (three.js): aparte, porque pesa y solo se carga al elegir «3D».
await build({
  ...common,
  entryPoints: ['src/webview/graph3d.js'],
  outfile: 'dist/graph3d.js',
  format: 'iife',
  platform: 'browser',
  target: 'chrome110',
});

mkdirSync('dist', { recursive: true });
copyFileSync('src/webview/graph.css', 'dist/graph.css');
