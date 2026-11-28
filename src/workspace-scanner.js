// Lee los archivos del workspace y mantiene el ProjectIndex al día (archivos guardados, cambios sin
// guardar, archivos nuevos o borrados). Avisa con onDidChange cuando hay un inventario nuevo.
import * as vscode from 'vscode';
import { posix } from 'node:path';
import { LANGUAGE_BY_EXTENSION, languageForPath } from './parse.js';
import { ProjectIndex, aliasesFromConfig, parseJsonc } from './indexer/project-index.js';

const INCLUDE = `**/*.{${Object.keys(LANGUAGE_BY_EXTENSION).join(',')}}`;
const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/out/**', '**/.next/**', '**/.nuxt/**', '**/.output/**', '**/.svelte-kit/**', '**/.vercel/**', '**/coverage/**', '**/vendor/**', '**/storybook-static/**', '**/*.min.js', '**/*.bundle.js', '**/*.map'];
const MAX_FILE_SIZE = 1_000_000;
const REBUILD_DELAY_MS = 600;

// Ruta del índice: barras normales y la letra de unidad en minúscula (d:/proyecto/src/a.js).
export const toIndexPath = (uri) => uri.fsPath.replace(/\\/g, '/').replace(/^([A-Z]):/, (match, drive) => `${drive.toLowerCase()}:`);
export const toUri = (path) => vscode.Uri.file(path);

export class WorkspaceScanner {
  constructor(readSettings) {
    this.readSettings = readSettings;
    this.index = new ProjectIndex();
    this.inventory = null;
    this.state = 'idle'; // idle | scanning | ready
    this.emitter = new vscode.EventEmitter();
    this.onDidChange = this.emitter.event;
    this.disposables = [];
    this.timer = null;
    this.started = null;
  }

  // Empieza el primer escaneo (una sola vez) y devuelve la promesa del inventario.
  ensureStarted() {
    if (!this.started) {
      this.started = this.scan();
      this.watch();
    }
    return this.started;
  }

  async scan() {
    this.state = 'scanning';
    this.emitter.fire(null);
    const settings = this.readSettings();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'TagLupa' }, async (progress) => {
      progress.report({ message: settings.strings.scanning });
      this.index = new ProjectIndex();
      this.index.setOptions(await this.indexOptions(settings));
      const exclude = `{${[...DEFAULT_EXCLUDE, ...settings.exclude].join(',')}}`;
      const uris = await vscode.workspace.findFiles(INCLUDE, exclude, settings.maxFiles);
      let count = 0;
      for (const uri of uris) {
        await this.readIntoIndex(uri);
        // Cede el hilo de vez en cuando para no bloquear el editor.
        if (++count % 50 === 0) await new Promise((resolve) => setImmediate(resolve));
      }
      // Los documentos abiertos pueden tener cambios sin guardar.
      for (const document of vscode.workspace.textDocuments) this.updateDocument(document, false);
      this.rebuild();
    });
    return this.inventory;
  }

  async indexOptions(settings) {
    const roots = (vscode.workspace.workspaceFolders || []).map((folder) => toIndexPath(folder.uri));
    const aliases = [];
    const configs = await vscode.workspace.findFiles('**/{tsconfig,jsconfig}.json', '**/node_modules/**', 30);
    for (const uri of configs) {
      try {
        const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
        aliases.push(...aliasesFromConfig(parseJsonc(text), posix.dirname(toIndexPath(uri))));
      } catch {
        // tsconfig con "extends" a un paquete o JSON inválido: se ignora.
      }
    }
    aliases.sort((first, second) => second.prefix.length - first.prefix.length);
    return { dataLayerNames: settings.dataLayerNames, aliases, roots };
  }

  async readIntoIndex(uri) {
    const path = toIndexPath(uri);
    if (!languageForPath(path)) return;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.size > MAX_FILE_SIZE) return;
      const bytes = await vscode.workspace.fs.readFile(uri);
      this.index.setFile(path, new TextDecoder().decode(bytes));
    } catch {
      this.index.removeFile(path);
    }
  }

  updateDocument(document, schedule = true) {
    if (document.uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(document.uri)) return;
    const path = toIndexPath(document.uri);
    if (!languageForPath(path) || document.getText().length > MAX_FILE_SIZE) return;
    if (this.index.files.get(path)?.text === document.getText()) return;
    this.index.setFile(path, document.getText());
    if (schedule) this.scheduleRebuild();
  }

  watch() {
    const watcher = vscode.workspace.createFileSystemWatcher(INCLUDE);
    const reread = async (uri) => {
      if (/[\\/](node_modules|\.git|dist|build|out|\.next|coverage)[\\/]/.test(uri.fsPath)) return;
      await this.readIntoIndex(uri);
      this.scheduleRebuild();
    };
    this.disposables.push(
      watcher,
      watcher.onDidCreate(reread),
      watcher.onDidChange((uri) => {
        // Si está abierto en el editor, manda el texto del editor.
        if (!vscode.workspace.textDocuments.some((document) => document.uri.toString() === uri.toString() && document.isDirty)) reread(uri);
      }),
      watcher.onDidDelete((uri) => {
        this.index.removeFile(toIndexPath(uri));
        this.scheduleRebuild();
      }),
      vscode.workspace.onDidChangeTextDocument((event) => this.updateDocument(event.document)),
    );
  }

  scheduleRebuild() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.rebuild(), REBUILD_DELAY_MS);
  }

  rebuild() {
    try {
      this.inventory = this.index.build();
    } catch (error) {
      console.error('TagLupa Lint: no se pudo construir el inventario', error);
    }
    this.state = 'ready';
    this.emitter.fire(this.inventory);
  }

  // Ajustes cambiados: se vuelve a escanear todo.
  async restart() {
    if (!this.started) return;
    this.started = this.scan();
    await this.started;
  }

  dispose() {
    clearTimeout(this.timer);
    this.disposables.forEach((disposable) => disposable.dispose());
    this.emitter.dispose();
  }
}
