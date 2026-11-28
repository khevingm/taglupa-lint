// Busca en un documento los dataLayer.push(...) y gtag('event', ...) y les aplica las reglas.
// No depende de la API de VS Code: devuelve posiciones en caracteres (offsets) y se prueba con node --test.
import { toStatic, unwrap } from './static-value.js';
import { isCall, lineOf, lineStarts, parseSegment, pushTarget, isGtag, scriptSegments, walk } from './parse.js';
import { RULES, checkCall } from './rules.js';

export { SUPPORTED_LANGUAGES, maskTemplateTags } from './parse.js';

export const DEFAULT_SETTINGS = {
  dataLayerNames: ['dataLayer'],
  requiredParams: {},
  defaultCurrency: 'USD',
  disabledRules: [],
};

function isClearObject(node) {
  const value = toStatic(node);
  if (value.kind !== 'object' || value.partial || value.props.size !== 1) return false;
  const ecommerce = value.props.get('ecommerce')?.value;
  return ecommerce?.kind === 'literal' && ecommerce.value === null;
}

function isClearStatement(statement, names) {
  if (statement?.type !== 'ExpressionStatement') return false;
  const expression = unwrap(statement.expression);
  if (!isCall(expression) || !pushTarget(expression, names)) return false;
  return expression.arguments.some(isClearObject);
}

// ¿Se envía { ecommerce: null } justo antes? Devuelve null si no se puede saber (p. ej. dentro de un return).
function clearCheck(callNode, argumentIndex, ancestors, names) {
  if (callNode.arguments.slice(0, argumentIndex).some(isClearObject)) return { cleared: true };
  const parent = ancestors[ancestors.length - 1];
  const grandparent = ancestors[ancestors.length - 2];
  if (parent?.type !== 'ExpressionStatement' || unwrap(parent.expression) !== callNode || !grandparent) return null;
  const body = Array.isArray(grandparent.body) ? grandparent.body : Array.isArray(grandparent.consequent) ? grandparent.consequent : null;
  if (!body) return null;
  const index = body.indexOf(parent);
  let previous = index - 1;
  while (previous >= 0 && body[previous].type === 'EmptyStatement') previous--;
  return { cleared: isClearStatement(body[previous], names), statement: parent };
}

// ── Comentarios de desactivación ──────────────────────────────

const DISABLE_COMMENT = /^\s*taglupa-lint-disable(-next-line)?(?:\s+([\w\s,-]+?))?\s*$/;

function readDisableComments(comments, starts) {
  const byLine = new Map();
  const file = new Set();
  for (const comment of comments || []) {
    const match = DISABLE_COMMENT.exec(comment.value.replace(/\*+$/, ''));
    if (!match) continue;
    const rules = match[2] ? match[2].split(/[\s,]+/).filter(Boolean) : ['*'];
    const target = match[1] ? byLine : null;
    if (target) {
      const line = lineOf(starts, comment.end) + 1;
      target.set(line, new Set([...(target.get(line) || []), ...rules]));
    } else {
      for (const rule of rules) file.add(rule);
    }
  }
  return { byLine, file };
}

// ── Arreglos rápidos ──────────────────────────────────────────

function createFixes(text, starts, quote, settings) {
  const indentOf = (offset) => /^[ \t]*/.exec(text.slice(starts[lineOf(starts, offset)]))[0];
  const startsLine = (offset) => /^[ \t]*$/.test(text.slice(starts[lineOf(starts, offset)], offset));
  const fix = (titleId, titleParams, edits) => ({ title: { id: titleId, params: titleParams }, edits });

  return {
    replaceNode: (node, replacement, titleId, titleParams = {}) => fix(titleId, titleParams, [{ start: node.start, end: node.end, text: replacement }]),
    replaceString(node, value, titleId, titleParams) {
      const original = text[node.start];
      const nodeQuote = original === '"' || original === "'" || original === '`' ? original : quote;
      return fix(titleId, titleParams, [{ start: node.start, end: node.end, text: nodeQuote + value + nodeQuote }]);
    },
    wrapNumber: (node) => fix('fix.wrap-number', {}, [{ start: node.start, end: node.end, text: `Number(${text.slice(node.start, node.end)})` }]),
    addCurrency(propertyNode, objectNode) {
      const currency = settings.defaultCurrency;
      const sameLine = lineOf(starts, propertyNode.start) === lineOf(starts, objectNode.start);
      const insertion = sameLine ? `, currency: ${quote}${currency}${quote}` : `,\n${indentOf(propertyNode.start)}currency: ${quote}${currency}${quote}`;
      return fix('fix.add-currency', { currency }, [{ start: propertyNode.end, end: propertyNode.end, text: insertion }]);
    },
    insertClear(call) {
      const { statement } = call.clearCheck;
      const clear = `${call.dataLayerText}.push({ ecommerce: null });`;
      const insertion = startsLine(statement.start) ? `${clear}\n${indentOf(statement.start)}` : `${clear} `;
      return fix('fix.clear-ecommerce', {}, [{ start: statement.start, end: statement.start, text: insertion }]);
    },
    disableLine(rule, offset) {
      const lineStart = starts[lineOf(starts, offset)];
      return fix('fix.disable-line', { rule }, [{ start: lineStart, end: lineStart, text: `${indentOf(offset)}// taglupa-lint-disable-next-line ${rule}\n` }]);
    },
  };
}

function detectQuote(node, text) {
  let found = null;
  walk(node, (child) => {
    if (!found && child.type === 'StringLiteral' && (text[child.start] === "'" || text[child.start] === '"')) found = text[child.start];
  });
  return found || "'";
}

// ── Análisis ──────────────────────────────────────────────────

/**
 * @returns {{ findings: Array, events: Array, parseFailed: boolean }}
 *   findings: { rule, severity, start, end, messageId, params, fixes: [{ title, edits }] }
 *   events:   { name, kind, start, end } de cada evento encontrado (para un futuro inventario)
 */
export function analyze(text, languageId, userSettings = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...userSettings };
  const names = settings.dataLayerNames.length ? settings.dataLayerNames : DEFAULT_SETTINGS.dataLayerNames;
  const disabled = new Set(settings.disabledRules);
  const starts = lineStarts(text);
  const findings = [];
  const events = [];
  let parseFailed = false;

  for (const segment of scriptSegments(text, languageId)) {
    let ast;
    try {
      ast = parseSegment(text, segment, languageId);
    } catch {
      parseFailed = true;
      continue;
    }
    const disableComments = readDisableComments(ast.comments, starts);

    walk(ast.program, (node, ancestors) => {
      if (!isCall(node)) return;
      const inJsx = ancestors.some((ancestor) => ancestor.type === 'JSXExpressionContainer' || ancestor.type === 'JSXAttribute');
      const calls = [];

      const target = pushTarget(node, names);
      if (target) {
        node.arguments.forEach((argument, index) => {
          if (argument.type === 'SpreadElement' || isClearObject(argument)) return;
          const payload = toStatic(argument);
          if (payload.kind !== 'object') return;
          const eventValue = payload.props.get('event')?.value || null;
          const hasEcommerce = payload.props.get('ecommerce')?.value.kind === 'object';
          calls.push({
            kind: 'push',
            payload,
            eventValue,
            eventName: eventValue?.kind === 'literal' && typeof eventValue.value === 'string' ? eventValue.value : null,
            reportNode: eventValue?.node || unwrap(node.callee),
            dataLayerText: text.slice(target.start, target.end),
            clearCheck: hasEcommerce ? clearCheck(node, index, ancestors, names) : null,
          });
        });
      } else if (isGtag(node)) {
        const [command, eventArgument, params] = node.arguments;
        const commandValue = command && toStatic(command);
        if (commandValue?.kind !== 'literal' || commandValue.value !== 'event' || !eventArgument) return;
        const eventValue = toStatic(eventArgument);
        const payload = params ? toStatic(params) : null;
        calls.push({
          kind: 'gtag',
          payload: payload?.kind === 'object' ? payload : null,
          eventValue,
          eventName: eventValue.kind === 'literal' && typeof eventValue.value === 'string' ? eventValue.value : null,
          reportNode: eventValue.node,
        });
      }
      if (!calls.length) return;

      const callLine = lineOf(starts, node.start);
      const lineDisabled = disableComments.byLine.get(callLine);
      const isOff = (rule) => disabled.has(rule) || disableComments.file.has('*') || disableComments.file.has(rule) || lineDisabled?.has('*') || lineDisabled?.has(rule);
      const fixes = createFixes(text, starts, detectQuote(node, text), settings);

      for (const call of calls) {
        if (call.eventName !== null) events.push({ name: call.eventName, kind: call.kind, start: call.eventValue.node.start, end: call.eventValue.node.end });
        checkCall(call, {
          settings,
          fixes,
          report(rule, reportNode, messageId, params, fixList = []) {
            if (isOff(rule)) return;
            const allFixes = inJsx ? fixList : [...fixList, fixes.disableLine(rule, node.start)];
            findings.push({ rule, severity: RULES[rule], start: reportNode.start, end: reportNode.end, messageId, params, fixes: allFixes });
          },
        });
      }
    });
  }

  findings.sort((first, second) => first.start - second.start);
  return { findings, events, parseFailed };
}
