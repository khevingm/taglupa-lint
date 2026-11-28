// Entrada de la extensión de VS Code: conecta el analizador con los diagnósticos, los arreglos
// rápidos y el autocompletado, y el índice del proyecto con el inventario (árbol) y el mapa (grafo).
import * as vscode from 'vscode';
import { SUPPORTED_LANGUAGES, analyze } from './analyzer.js';
import { GA4_EVENTS, eventNamePrefix } from './events.js';
import { languageFor, translate, uiStrings } from './messages.js';
import { WorkspaceScanner, toIndexPath, toUri } from './workspace-scanner.js';
import { InventoryTree } from './inventory-tree.js';
import { GraphPanel } from './graph-panel.js';
import { inventoryCsv, inventoryJson } from './export.js';
import SNIPPETS from '../snippets/ga4.json';

// Lenguajes que VS Code no trae de serie: si se declaran en contributes.snippets y falta su extensión,
// VS Code muestra un aviso. A estos se les ofrecen los snippets desde el código.
const EXTRA_SNIPPET_LANGUAGES = ['vue', 'svelte', 'astro', 'blade', 'liquid', 'twig'];

const SOURCE = 'TagLupa';
const AUTO_SCAN_DELAY_MS = 4000;
const FIRST_SCAN_KEY = 'taglupaLint.firstScanAnnounced';
const DEBOUNCE_MS = 250;
// Archivos más grandes suelen ser bundles minificados: no se analizan.
const MAX_LENGTH = 1_000_000;
const TAGLUPA_URL = 'https://taglupa.com/?utm_source=vscode&utm_medium=taglupa-lint';
const SEVERITY = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
};

const selector = SUPPORTED_LANGUAGES.map((language) => ({ language }));
const language = () => languageFor(vscode.env.language);

function readSettings(uri) {
  const config = vscode.workspace.getConfiguration('taglupaLint', uri);
  return {
    dataLayerNames: config.get('dataLayerNames', ['dataLayer']),
    requiredParams: config.get('requiredParams', {}),
    defaultCurrency: config.get('defaultCurrency', 'USD'),
    disabledRules: config.get('disabledRules', []),
  };
}

export function activate(context) {
  const diagnostics = vscode.languages.createDiagnosticCollection('taglupa');
  // uri → { version, findings }: los arreglos rápidos se sacan de aquí.
  const results = new Map();
  const timers = new Map();

  function lint(document) {
    const key = document.uri.toString();
    if (!SUPPORTED_LANGUAGES.includes(document.languageId) || document.getText().length > MAX_LENGTH) {
      diagnostics.delete(document.uri);
      results.delete(key);
      return;
    }
    const { findings, parseFailed } = analyze(document.getText(), document.languageId, readSettings(document.uri));
    // Con el código a medio escribir, Babel a veces no puede recuperarse: se mantienen los avisos anteriores.
    if (parseFailed && !findings.length && results.has(key)) return;

    const lang = language();
    results.set(key, { version: document.version, findings });
    diagnostics.set(
      document.uri,
      findings.map((finding) => {
        const range = new vscode.Range(document.positionAt(finding.start), document.positionAt(finding.end));
        const diagnostic = new vscode.Diagnostic(range, translate(finding.messageId, finding.params, lang), SEVERITY[finding.severity]);
        diagnostic.source = SOURCE;
        diagnostic.code = { value: finding.rule, target: vscode.Uri.parse(`${TAGLUPA_URL}&utm_campaign=${finding.rule}`) };
        return diagnostic;
      }),
    );
  }

  function schedule(document) {
    const key = document.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      lint(document);
    }, DEBOUNCE_MS));
  }

  context.subscriptions.push(
    diagnostics,
    vscode.workspace.onDidOpenTextDocument(lint),
    vscode.workspace.onDidChangeTextDocument((event) => schedule(event.document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      diagnostics.delete(document.uri);
      results.delete(document.uri.toString());
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('taglupaLint')) vscode.workspace.textDocuments.forEach(lint);
    }),
    vscode.languages.registerCodeActionsProvider(selector, { provideCodeActions: (document, range, codeContext) => codeActions(document, range, codeContext, results) }, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
    vscode.languages.registerCompletionItemProvider(selector, { provideCompletionItems: completeEventName }, "'", '"', '`'),
    vscode.languages.registerCompletionItemProvider(EXTRA_SNIPPET_LANGUAGES.map((language) => ({ language })), { provideCompletionItems: completeSnippet }),
    vscode.commands.registerCommand('taglupaLint.openTagLupa', () => vscode.env.openExternal(vscode.Uri.parse(`${TAGLUPA_URL}&utm_campaign=command`))),
    { dispose: () => timers.forEach(clearTimeout) },
  );

  vscode.workspace.textDocuments.forEach(lint);
  activateInventory(context);
}

// ── Inventario del proyecto: árbol, grafo y exportación ───────

function activateInventory(context) {
  const lang = language();
  const strings = uiStrings(lang);
  const translateUi = (key, params) => translate(`ui.${key}`, params, lang);
  const scanner = new WorkspaceScanner(() => {
    const config = vscode.workspace.getConfiguration('taglupaLint');
    return {
      dataLayerNames: config.get('dataLayerNames', ['dataLayer']),
      exclude: config.get('inventory.exclude', []),
      maxFiles: config.get('inventory.maxFiles', 5000),
      strings,
    };
  });
  const tree = new InventoryTree(scanner, strings, translateUi);
  const view = vscode.window.createTreeView('taglupaLint.inventory', { treeDataProvider: tree, showCollapseAll: true });
  const updateMessage = () => {
    const inventory = scanner.inventory;
    if (scanner.state === 'scanning') view.message = strings.scanning;
    else if (inventory) view.message = inventory.tags.length ? translateUi('scanned', { tags: inventory.tags.length, files: new Set(inventory.tags.map((tag) => tag.file)).size }) : strings.noTags;
    vscode.commands.executeCommand('setContext', 'taglupaLint.inventoryReady', Boolean(inventory));
  };
  const relative = (path) => vscode.workspace.asRelativePath(toUri(path));

  context.subscriptions.push(
    scanner,
    view,
    scanner.onDidChange(updateMessage),
    vscode.commands.registerCommand('taglupaLint.openLocation', openLocation),
    vscode.commands.registerCommand('taglupaLint.refreshInventory', async () => {
      if (scanner.started) await scanner.restart();
      else await scanner.ensureStarted();
    }),
    vscode.commands.registerCommand('taglupaLint.groupInventory', async () => {
      const options = ['event', 'emitter', 'file'].map((mode) => ({ label: strings[`groupBy.${mode}`], mode, picked: tree.groupBy === mode }));
      const choice = await vscode.window.showQuickPick(options, { placeHolder: strings.groupBy });
      if (choice) tree.setGroupBy(choice.mode);
    }),
    vscode.commands.registerCommand('taglupaLint.openGraph', (focusId) => GraphPanel.show(context, scanner, { graph: { title: strings['graph.title'] }, graphUi: strings }, openLocation, typeof focusId === 'string' ? focusId : null)),
    vscode.commands.registerCommand('taglupaLint.exportInventory', async () => {
      const inventory = await scanner.ensureStarted() || scanner.inventory;
      if (!inventory) return;
      const format = await vscode.window.showQuickPick([{ label: 'CSV', id: 'csv' }, { label: 'JSON', id: 'json' }], { placeHolder: strings['export.format'] });
      if (!format) return;
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
      const target = await vscode.window.showSaveDialog({
        defaultUri: folder ? vscode.Uri.joinPath(folder, `taglupa-inventory.${format.id}`) : undefined,
        filters: format.id === 'csv' ? { CSV: ['csv'] } : { JSON: ['json'] },
      });
      if (!target) return;
      const content = format.id === 'csv' ? inventoryCsv(inventory, relative) : inventoryJson(inventory, relative);
      // BOM en el CSV para que Excel lea bien las tildes.
      await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(format.id === 'csv' ? `﻿${content}` : content));
      vscode.window.showInformationMessage(translateUi('export.done', { path: vscode.workspace.asRelativePath(target) }));
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('taglupaLint.dataLayerNames') || event.affectsConfiguration('taglupaLint.inventory')) scanner.restart();
    }),
    // Para las pruebas de integración (no aparecen en la paleta de comandos).
    vscode.commands.registerCommand('taglupaLint._inventory', () => scanner.ensureStarted().then(() => scanner.inventory)),
    vscode.commands.registerCommand('taglupaLint._graphSetLayout', (layout) => GraphPanel.current?.setLayout(layout)),
    vscode.commands.registerCommand('taglupaLint._graphState', () => (GraphPanel.current ? { rendered: GraphPanel.current.rendered || null, error: GraphPanel.current.error || null } : null)),
  );

  // Escaneo: en cuanto se abre la vista o, en segundo plano, unos segundos después de activar la extensión
  // (lo necesitan la barra de estado, el aviso inicial y los CodeLens).
  if (view.visible) scanner.ensureStarted();
  const autoScan = setTimeout(() => {
    if (vscode.workspace.workspaceFolders?.length) scanner.ensureStarted();
  }, AUTO_SCAN_DELAY_MS);
  context.subscriptions.push(view.onDidChangeVisibility((event) => event.visible && scanner.ensureStarted()), { dispose: () => clearTimeout(autoScan) });

  // Barra de estado: «⑂ 13 tageos» → abre el mapa.
  const statusBar = vscode.window.createStatusBarItem('taglupaLint.tags', vscode.StatusBarAlignment.Left, 50);
  statusBar.name = 'TagLupa';
  statusBar.command = 'taglupaLint.openGraph';
  const updateStatusBar = () => {
    const inventory = scanner.inventory;
    const enabled = vscode.workspace.getConfiguration('taglupaLint').get('statusBar', true);
    if (!enabled || !inventory?.tags.length) {
      statusBar.hide();
      return;
    }
    const files = new Set(inventory.tags.map((tag) => tag.file)).size;
    statusBar.text = `$(type-hierarchy) ${translateUi('statusBar', { tags: inventory.tags.length })}`;
    statusBar.tooltip = translateUi('statusBar.tooltip', { tags: inventory.tags.length, files });
    statusBar.show();
  };

  // Aviso único (por instalación) la primera vez que se encuentran tageos.
  const announce = async (inventory) => {
    if (!inventory?.tags.length || context.globalState.get(FIRST_SCAN_KEY)) return;
    await context.globalState.update(FIRST_SCAN_KEY, true);
    const files = new Set(inventory.tags.map((tag) => tag.file)).size;
    const choice = await vscode.window.showInformationMessage(translateUi('firstScan', { tags: inventory.tags.length, files }), strings['firstScan.map'], strings['firstScan.inventory']);
    if (choice === strings['firstScan.map']) vscode.commands.executeCommand('taglupaLint.openGraph');
    else if (choice === strings['firstScan.inventory']) vscode.commands.executeCommand('taglupaLint.inventory.focus');
  };

  // CodeLens sobre cada función emisora: «8 tageos usan sendToData() · ver en el mapa».
  const codeLensChanged = new vscode.EventEmitter();
  const codeLensProvider = {
    onDidChangeCodeLenses: codeLensChanged.event,
    provideCodeLenses(document) {
      const inventory = scanner.inventory;
      if (!inventory || !vscode.workspace.getConfiguration('taglupaLint').get('codeLens', true)) return [];
      const path = toIndexPath(document.uri);
      return inventory.emitters
        .filter((emitter) => emitter.file === path && emitter.tags > 0)
        .map((emitter) => {
          const position = document.positionAt(emitter.start);
          const title = emitter.tags === 1 ? translateUi('codeLens.emitterOne', { name: emitter.name }) : translateUi('codeLens.emitter', { count: emitter.tags, name: emitter.name });
          return new vscode.CodeLens(new vscode.Range(position, position), { title: `$(type-hierarchy) ${title}`, command: 'taglupaLint.openGraph', arguments: [`emitter:${emitter.id}`] });
        });
    },
  };

  context.subscriptions.push(
    statusBar,
    codeLensChanged,
    vscode.languages.registerCodeLensProvider(selector, codeLensProvider),
    scanner.onDidChange((inventory) => {
      updateStatusBar();
      codeLensChanged.fire();
      announce(inventory);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('taglupaLint.statusBar')) updateStatusBar();
      if (event.affectsConfiguration('taglupaLint.codeLens')) codeLensChanged.fire();
    }),
  );
}

async function openLocation(file, start = 0) {
  const document = await vscode.workspace.openTextDocument(toUri(file));
  const position = document.positionAt(start);
  await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position), preserveFocus: false });
}

function codeActions(document, range, codeContext, results) {
  const result = results.get(document.uri.toString());
  if (!result || result.version !== document.version) return [];
  const lang = language();
  const actions = [];

  for (const diagnostic of codeContext.diagnostics) {
    if (diagnostic.source !== SOURCE) continue;
    const rule = typeof diagnostic.code === 'object' ? diagnostic.code.value : diagnostic.code;
    const finding = result.findings.find((candidate) => candidate.rule === rule
      && document.offsetAt(diagnostic.range.start) === candidate.start
      && document.offsetAt(diagnostic.range.end) === candidate.end);
    if (!finding) continue;

    finding.fixes.forEach((fix, index) => {
      const action = new vscode.CodeAction(translate(fix.title.id, fix.title.params, lang), vscode.CodeActionKind.QuickFix);
      action.diagnostics = [diagnostic];
      action.isPreferred = index === 0 && fix.title.id !== 'fix.disable-line';
      action.edit = new vscode.WorkspaceEdit();
      for (const edit of fix.edits) {
        action.edit.replace(document.uri, new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.text);
      }
      actions.push(action);
    });
  }
  return actions;
}

function completeEventName(document, position) {
  const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
  const typed = eventNamePrefix(linePrefix);
  if (typed === null) return undefined;
  const range = new vscode.Range(position.translate(0, -typed.length), position);
  return GA4_EVENTS.map((event, index) => {
    const item = new vscode.CompletionItem(event.name, vscode.CompletionItemKind.Event);
    item.range = range;
    item.detail = event.ecommerce ? 'GA4 · ecommerce' : 'GA4';
    if (event.params.length) item.documentation = new vscode.MarkdownString(event.params.map((param) => `\`${param}\``).join(' · '));
    item.sortText = String(index).padStart(3, '0');
    return item;
  });
}

function completeSnippet(document, position) {
  const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
  if (eventNamePrefix(linePrefix) !== null) return undefined;
  return Object.values(SNIPPETS).flatMap((snippet) => snippet.prefix.map((prefix) => {
    const item = new vscode.CompletionItem(prefix, vscode.CompletionItemKind.Snippet);
    item.insertText = new vscode.SnippetString(snippet.body.join('\n'));
    item.detail = snippet.description;
    item.documentation = new vscode.MarkdownString().appendCodeblock(snippet.body.join('\n').replace(/\$\{\d+:([^}]*)\}|\$\d+/g, '$1'), 'javascript');
    return item;
  }));
}

export function deactivate() {}
