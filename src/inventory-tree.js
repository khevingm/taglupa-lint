// Vista de árbol «Inventario de tageos» en la barra lateral de TagLupa.
//   Por evento:            purchase (2) → Checkout.jsx:7 · vía sendEcommerce
//   Por destino y función: dataLayer (GTM-ABC123) → sendEcommerce() → purchase → Checkout.jsx:7
//   Por archivo:           src/pages/Checkout.jsx → purchase :7
import * as vscode from 'vscode';
import { destinationLabel } from './graph-model.js';
import { toUri } from './workspace-scanner.js';

const ICONS = {
  event: new vscode.ThemeIcon('symbol-event'),
  dynamic: new vscode.ThemeIcon('symbol-variable'),
  data: new vscode.ThemeIcon('symbol-field'),
  function: new vscode.ThemeIcon('symbol-function'),
  library: new vscode.ThemeIcon('package'),
  destination: new vscode.ThemeIcon('database'),
  file: vscode.ThemeIcon.File,
  error: new vscode.ThemeIcon('error', new vscode.ThemeColor('problemsErrorIcon.foreground')),
  warning: new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground')),
};

export class InventoryTree {
  constructor(scanner, strings, translateUi) {
    this.scanner = scanner;
    this.strings = strings;
    this.t = translateUi;
    this.groupBy = 'event';
    this.changeEmitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changeEmitter.event;
    scanner.onDidChange(() => this.changeEmitter.fire());
  }

  setGroupBy(mode) {
    this.groupBy = mode;
    this.changeEmitter.fire();
  }

  getTreeItem(node) {
    return node.item;
  }

  getChildren(node) {
    if (node) return node.children ? node.children() : [];
    this.scanner.ensureStarted();
    const inventory = this.scanner.inventory;
    if (!inventory) return [];
    if (!inventory.tags.length) return [];
    const groups = this.groupBy === 'file' ? this.byFile(inventory) : this.groupBy === 'emitter' ? this.byDestination(inventory) : this.byEvent(inventory);
    return [this.openMapNode(), ...groups];
  }

  // Primera fila: el acceso más visible al mapa (los iconos de la cabecera solo se ven al pasar el mouse).
  openMapNode() {
    const item = new vscode.TreeItem(this.strings.openMap, vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon('type-hierarchy', new vscode.ThemeColor('textLink.foreground'));
    item.command = { command: 'taglupaLint.openGraph', title: this.strings.openMap };
    item.tooltip = this.strings['graph.hint'];
    item.contextValue = 'openMap';
    return { item };
  }

  // ── Agrupaciones ────────────────────────────────────────────

  byEvent(inventory) {
    const groups = groupBy(inventory.tags, (tag) => (tag.event ? `0:${tag.event}` : tag.data ? '2:data' : '1:dynamic'));
    return [...groups.entries()].sort(([first], [second]) => first.localeCompare(second)).map(([key, tags]) => {
      const [, name] = key.split(/:(.*)/);
      const label = key.startsWith('0:') ? name : key === '1:dynamic' ? this.strings.dynamic : this.strings.data;
      const icon = key.startsWith('0:') ? ICONS.event : key === '1:dynamic' ? ICONS.dynamic : ICONS.data;
      return this.group(label, tags, icon, () => tags.map((tag) => this.tagNode(tag, inventory, { showEvent: !key.startsWith('0:') })));
    });
  }

  byDestination(inventory) {
    const destinations = new Map(inventory.destinations.map((destination) => [destination.id, destination]));
    const emitters = new Map(inventory.emitters.map((emitter) => [emitter.id, emitter]));
    return [...groupBy(inventory.tags, (tag) => tag.destination).entries()].map(([destinationId, destinationTags]) => {
      const destination = destinations.get(destinationId) || { name: destinationId };
      return this.group(destinationLabel(destination), destinationTags, ICONS.destination, () => {
        // Primera función a la que se llama en el tageo (o push / gtag directo).
        const byEntry = groupBy(destinationTags, (tag) => tag.chain[0] || '(direct)');
        return [...byEntry.entries()].map(([entry, entryTags]) => {
          const emitter = emitters.get(entry);
          const label = entry === '(direct)' ? (destinationId === 'gtag' ? this.strings.directGtag : this.strings.direct) : emitter?.kind === 'library' ? emitter.name : `${emitter?.name || entry}()`;
          const icon = entry === '(direct)' ? ICONS.destination : emitter?.kind === 'library' ? ICONS.library : ICONS.function;
          const node = this.group(label, entryTags, icon, () => {
            const byEventName = groupBy(entryTags, (tag) => tag.event || (tag.data ? this.strings.data : `ƒ ${tag.expression || '?'}`));
            return [...byEventName.entries()].sort(([first], [second]) => first.localeCompare(second)).map(([eventName, eventTags]) =>
              this.group(eventName, eventTags, eventTags[0].event ? ICONS.event : ICONS.dynamic, () => eventTags.map((tag) => this.tagNode(tag, inventory, { showChain: true }))));
          });
          if (emitter?.file) {
            node.item.description = `${node.item.description} · ${vscode.workspace.asRelativePath(toUri(emitter.file))}`;
            node.item.contextValue = 'emitter';
            node.item.resourceUri = toUri(emitter.file);
            node.item.command = openCommand(emitter.file, emitter.start);
          }
          return node;
        });
      });
    });
  }

  byFile(inventory) {
    const groups = groupBy(inventory.tags, (tag) => tag.file);
    return [...groups.entries()].sort(([first], [second]) => first.localeCompare(second)).map(([file, tags]) => {
      const node = this.group(vscode.workspace.asRelativePath(toUri(file)), tags, ICONS.file, () => tags.map((tag) => this.tagNode(tag, inventory, { showEvent: true, hideFile: true })));
      node.item.resourceUri = toUri(file);
      return node;
    });
  }

  // ── Elementos ───────────────────────────────────────────────

  group(label, tags, icon, children) {
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed);
    const errors = tags.reduce((sum, tag) => sum + (tag.problems?.errors || 0), 0);
    const warnings = tags.reduce((sum, tag) => sum + (tag.problems?.warnings || 0), 0);
    item.iconPath = errors ? ICONS.error : warnings ? ICONS.warning : icon;
    item.description = tags.length === 1 ? this.strings.call : this.t('calls', { count: tags.length });
    return { item, children };
  }

  tagNode(tag, inventory, { showEvent = false, showChain = false, hideFile = false } = {}) {
    const emitters = new Map(inventory.emitters.map((emitter) => [emitter.id, emitter]));
    const chainNames = tag.chain.map((key) => emitters.get(key)?.name || key.split('#').at(-1));
    const location = `${vscode.workspace.asRelativePath(toUri(tag.file))}:${tag.line}`;
    const eventName = tag.event || (tag.data ? this.strings.data : `ƒ ${tag.expression || '?'}`);
    const label = showEvent ? (hideFile ? `${eventName} :${tag.line}` : `${eventName} · ${location}`) : location;

    const parts = [];
    if (tag.owner) parts.push(this.t('inside', { name: tag.owner.name }));
    if (chainNames.length && !showChain) parts.push(this.t('via', { chain: chainNames.join(' → ') }));
    const item = new vscode.TreeItem(label, tag.owner?.calledFrom.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.description = parts.join(' · ');
    item.iconPath = tag.problems?.errors ? ICONS.error : tag.problems?.warnings ? ICONS.warning : tag.event ? ICONS.event : tag.data ? ICONS.data : ICONS.dynamic;
    item.command = openCommand(tag.file, tag.start);
    item.tooltip = this.tooltip(tag, chainNames, location, inventory);
    item.contextValue = 'tag';
    const children = tag.owner?.calledFrom.length
      ? () => tag.owner.calledFrom.map((call) => {
        const callItem = new vscode.TreeItem(`${vscode.workspace.asRelativePath(toUri(call.file))}:${call.line}`, vscode.TreeItemCollapsibleState.None);
        callItem.iconPath = new vscode.ThemeIcon('call-incoming');
        callItem.description = this.strings.calledFrom;
        callItem.command = openCommand(call.file, call.start);
        return { item: callItem };
      })
      : null;
    return { item, children };
  }

  tooltip(tag, chainNames, location, inventory) {
    const destination = inventory.destinations.find((candidate) => candidate.id === tag.destination);
    const markdown = new vscode.MarkdownString();
    markdown.appendMarkdown(`**${escapeMarkdown(tag.event || (tag.data ? this.strings.data : this.strings.dynamic))}**`);
    if (tag.expression) markdown.appendMarkdown(` — \`${escapeMarkdown(tag.expression)}\``);
    markdown.appendMarkdown(`\n\n${escapeMarkdown(location)}\n\n`);
    markdown.appendMarkdown(`${this.strings.chain}: ${escapeMarkdown([...chainNames.map((name) => `${name}()`), destination ? destinationLabel(destination) : tag.destination].join(' → '))}\n\n`);
    if (tag.owner) markdown.appendMarkdown(`${escapeMarkdown(this.t('inside', { name: tag.owner.name }))}${tag.owner.exported.length ? ` · ${this.strings.exported}` : ''}\n\n`);
    if (tag.keys.length) markdown.appendMarkdown(`${this.strings.keys}: ${tag.keys.map((key) => `\`${escapeMarkdown(key)}\``).join(' ')}\n\n`);
    if (tag.problems?.errors) markdown.appendMarkdown(`$(error) ${this.t('errors', { count: tag.problems.errors })}  `);
    if (tag.problems?.warnings) markdown.appendMarkdown(`$(warning) ${this.t('warnings', { count: tag.problems.warnings })}`);
    if (tag.inferred) markdown.appendMarkdown(`\n\n$(info) ${this.strings.inferred}`);
    markdown.supportThemeIcons = true;
    return markdown;
  }
}

export function openCommand(file, start) {
  return { command: 'taglupaLint.openLocation', title: '', arguments: [file, start] };
}

function groupBy(list, keyOf) {
  const groups = new Map();
  for (const element of list) {
    const key = keyOf(element);
    groups.set(key, [...(groups.get(key) || []), element]);
  }
  return groups;
}

const escapeMarkdown = (text) => String(text).replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
