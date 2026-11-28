// Panel «Mapa de tageos»: una pestaña del editor (Webview) con el grafo interactivo.
// No abre ninguna web: el HTML y la librería del grafo van dentro de la extensión y funcionan sin conexión.
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { toUri } from './workspace-scanner.js';

export class GraphPanel {
  static current = null;

  // focusId: nodo que se selecciona al abrir (p. ej. desde el CodeLens de un emisor).
  static show(context, scanner, strings, openLocation, focusId = null) {
    if (GraphPanel.current) {
      GraphPanel.current.panel.reveal();
    } else {
      GraphPanel.current = new GraphPanel(context, scanner, strings, openLocation);
    }
    GraphPanel.current.focus(focusId);
    return GraphPanel.current;
  }

  focus(id) {
    this.pendingFocus = id;
    if (id && this.ready) this.panel.webview.postMessage({ type: 'focus', id });
  }

  constructor(context, scanner, strings, openLocation) {
    this.scanner = scanner;
    this.strings = strings;
    const distUri = vscode.Uri.joinPath(context.extensionUri, 'dist');
    this.panel = vscode.window.createWebviewPanel('taglupaLint.graph', strings.graph.title, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [distUri],
    });
    this.panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'images', 'icon.png');
    this.panel.webview.html = this.html(distUri);

    const disposables = [
      this.panel.webview.onDidReceiveMessage((message) => {
        if (message?.type === 'ready') {
          this.ready = true;
          this.post();
          if (this.pendingFocus) this.panel.webview.postMessage({ type: 'focus', id: this.pendingFocus });
        }
        else if (message?.type === 'open' && typeof message.file === 'string') openLocation(message.file, Number(message.start) || 0);
        // Estado del dibujo: lo leen las pruebas de integración (comando taglupaLint._graphState).
        else if (message?.type === 'rendered') this.rendered = { mode: message.mode, nodes: message.nodes, edges: message.edges };
        else if (message?.type === 'error') {
          this.error = message.message;
          console.error('TagLupa Lint: error en el mapa de tageos:', message.message);
        }
      }),
      scanner.onDidChange((inventory) => inventory && this.post()),
    ];
    this.panel.onDidDispose(() => {
      disposables.forEach((disposable) => disposable.dispose());
      GraphPanel.current = null;
    });
    scanner.ensureStarted();
  }

  setLayout(layout) {
    this.rendered = null;
    this.panel.webview.postMessage({ type: 'setLayout', layout });
  }

  post() {
    const inventory = this.scanner.inventory;
    if (!inventory) return;
    // Rutas relativas al workspace para las etiquetas.
    const relative = {};
    const add = (path) => {
      if (path && !relative[path]) relative[path] = vscode.workspace.asRelativePath(toUri(path));
    };
    for (const tag of inventory.tags) {
      add(tag.file);
      tag.owner?.calledFrom.forEach((call) => add(call.file));
    }
    for (const emitter of inventory.emitters) add(emitter.file);
    this.panel.webview.postMessage({ type: 'inventory', inventory, relative, strings: this.strings.graphUi });
  }

  html(distUri) {
    const webview = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'graph.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'graph.css'));
    const script3d = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'graph3d.js'));
    // El grafo (Cytoscape) dibuja en <canvas> y ajusta estilos desde JS: hace falta 'unsafe-inline' en style-src.
    return `<!doctype html>
<html lang="${vscode.env.language}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style}">
<title>${escapeHtml(this.strings.graph.title)}</title>
</head>
<body data-graph3d="${script3d}">
<header class="toolbar">
  <input id="search" type="search" spellcheck="false">
  <div class="segmented" role="group">
    <button id="layout-layered" type="button" class="active"></button>
    <button id="layout-network" type="button"></button>
    <button id="layout-3d" type="button"></button>
  </div>
  <button id="rotate" type="button" hidden></button>
  <button id="fit" type="button"></button>
  <label class="check"><input id="only-problems" type="checkbox"><span id="only-problems-label"></span></label>
  <div id="filters" class="filters"></div>
  <span id="stats" class="stats"></span>
</header>
<main>
  <div id="grid" class="grid"></div>
  <div id="graph" class="graph"></div>
  <div id="graph3d" class="graph" hidden></div>
  <aside id="details" class="details" hidden></aside>
  <p id="empty" class="empty" hidden></p>
</main>
<footer id="hint" class="hint"></footer>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
