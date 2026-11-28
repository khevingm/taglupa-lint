// Parseo compartido por el lint (analyzer.js) y el índice del proyecto (indexer/):
// segmentos de JS dentro del documento, etiquetas de plantilla, Babel, recorrido del AST y posiciones.
import { parse } from '@babel/parser';
import { TEMPLATE_MARK, unwrap } from './static-value.js';

// Lenguajes cuyo archivo entero es JS/TS.
const SCRIPT_LANGUAGES = {
  javascript: { typescript: false, jsx: true },
  javascriptreact: { typescript: false, jsx: true },
  typescript: { typescript: true, jsx: false },
  typescriptreact: { typescript: true, jsx: true },
};
// Lenguajes con el JS dentro de <script>, que además pueden llevar etiquetas de plantilla.
const TEMPLATE_LANGUAGES = new Set(['html', 'php', 'blade', 'liquid', 'handlebars', 'twig']);
export const SUPPORTED_LANGUAGES = [...Object.keys(SCRIPT_LANGUAGES), ...TEMPLATE_LANGUAGES, 'vue', 'svelte', 'astro'];

// Extensión de archivo → lenguaje (para el índice, que lee archivos sin abrirlos en el editor).
export const LANGUAGE_BY_EXTENSION = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascriptreact',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescriptreact',
  html: 'html', htm: 'html', vue: 'vue', svelte: 'svelte', astro: 'astro',
  php: 'php', liquid: 'liquid', hbs: 'handlebars', handlebars: 'handlebars', twig: 'twig',
};

export function languageForPath(path) {
  if (/\.blade\.php$/i.test(path)) return 'blade';
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return extension ? LANGUAGE_BY_EXTENSION[extension] || null : null;
}

const SKIPPED_KEYS = new Set(['loc', 'extra', 'leadingComments', 'trailingComments', 'innerComments', 'comments', 'tokens', 'errors']);
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self', 'top', 'parent']);

// ── Segmentos de JS dentro del documento ──────────────────────

export function scriptSegments(text, languageId) {
  const options = SCRIPT_LANGUAGES[languageId];
  if (options) return [{ start: 0, end: text.length, ...options }];

  const segments = [];
  if (languageId === 'astro') {
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (frontmatter) segments.push({ start: 4, end: 4 + frontmatter[1].length, typescript: true, jsx: false });
  }
  const scriptTag = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  for (const match of text.matchAll(scriptTag)) {
    const attributes = match[1];
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1];
    if (type && !/module|javascript|ecmascript|babel|jsx|typescript/i.test(type)) continue;
    const lang = /\blang\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1] || '';
    const start = match.index + match[0].indexOf('>') + 1;
    segments.push({ start, end: start + match[2].length, typescript: /^(ts|typescript|tsx)$/i.test(lang), jsx: /x$/i.test(lang) });
  }
  return segments;
}

const TEMPLATE_TAGS = [
  { pattern: /\{\{--[\s\S]*?--\}\}/g, replace: 'blank' }, // comentario de Blade
  { pattern: /<\?(?:=|php\s+echo\b)[\s\S]*?\?>/g, replace: 'mark' }, // <?= $total ?>
  { pattern: /<\?[\s\S]*?\?>/g, replace: 'blank' }, // <?php if (...) ?>
  { pattern: /\{!![\s\S]*?!!\}/g, replace: 'mark' }, // {!! $total !!}
  { pattern: /\{\{\s*(?:[#/^>!]|else\b)[\s\S]*?\}\}/g, replace: 'blank' }, // {{#each}} {{/if}} {{else}}
  { pattern: /\{\{\{?[\s\S]*?\}?\}\}/g, replace: 'mark' }, // {{ order.total }}
  { pattern: /\{%[\s\S]*?%\}/g, replace: 'blank' }, // {% if %}
  { pattern: /\{#[\s\S]*?#\}/g, replace: 'blank' }, // {# comentario de Twig #}
];

// Tapa las etiquetas de plantilla conservando la longitud: los valores pasan a ser identificadores
// (desconocidos) y las instrucciones, espacios.
export function maskTemplateTags(code) {
  let masked = code;
  for (const { pattern, replace } of TEMPLATE_TAGS) {
    masked = masked.replace(pattern, (tag) => tag.replace(/[^\r\n]/g, replace === 'mark' ? TEMPLATE_MARK : ' '));
  }
  return masked;
}

export function parseSegment(text, segment, languageId) {
  let code = text.slice(segment.start, segment.end);
  if (TEMPLATE_LANGUAGES.has(languageId)) code = maskTemplateTags(code);
  const plugins = [];
  if (segment.typescript) plugins.push('typescript');
  if (segment.jsx) plugins.push('jsx');
  // Los espacios delante mantienen las posiciones del documento completo.
  return parse(' '.repeat(segment.start) + code, {
    sourceType: 'unambiguous',
    errorRecovery: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowImportExportEverywhere: true,
    allowUndeclaredExports: true,
    plugins,
  });
}

// ── Recorrido del AST ─────────────────────────────────────────

// visit(node, ancestors) puede devolver una función, que se llama al salir del nodo.
export function walk(node, visit, ancestors = []) {
  const leave = visit(node, ancestors);
  ancestors.push(node);
  for (const key of Object.keys(node)) {
    if (SKIPPED_KEYS.has(key)) continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const element of child) if (element && typeof element.type === 'string') walk(element, visit, ancestors);
    } else if (child && typeof child.type === 'string') {
      walk(child, visit, ancestors);
    }
  }
  ancestors.pop();
  if (typeof leave === 'function') leave();
}

export const isMember = (node) => node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';
export const isCall = (node) => node.type === 'CallExpression' || node.type === 'OptionalCallExpression';
export const isFunction = (node) => node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' || node.type === 'ObjectMethod' || node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod';

export function memberName(node) {
  if (!node.computed && (node.property.type === 'Identifier' || node.property.type === 'PrivateName')) return node.property.name ?? node.property.id?.name;
  const property = unwrap(node.property);
  return property.type === 'StringLiteral' ? property.value : null;
}

// dataLayer, window.dataLayer, window['dataLayer'], (window.dataLayer = window.dataLayer || [])
export function dataLayerReference(rawNode, names) {
  const node = unwrap(rawNode);
  if (node.type === 'Identifier') return names.includes(node.name) ? node : null;
  if (isMember(node)) return names.includes(memberName(node)) ? node : null;
  if (node.type === 'AssignmentExpression' || node.type === 'LogicalExpression') return dataLayerReference(node.left, names);
  return null;
}

export function pushTarget(callNode, names) {
  const callee = unwrap(callNode.callee);
  if (!isMember(callee) || memberName(callee) !== 'push') return null;
  return dataLayerReference(callee.object, names);
}

export function isGtag(callNode) {
  const callee = unwrap(callNode.callee);
  if (callee.type === 'Identifier') return callee.name === 'gtag';
  if (!isMember(callee) || memberName(callee) !== 'gtag') return false;
  const owner = unwrap(callee.object);
  return owner.type === 'Identifier' && GLOBAL_OBJECTS.has(owner.name);
}

// Nombre del dataLayer al que apunta la referencia: window.dataLayerShop → 'dataLayerShop'.
export function dataLayerName(reference) {
  return reference.type === 'Identifier' ? reference.name : memberName(reference);
}

// ── Posiciones ────────────────────────────────────────────────

export function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

export function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}
