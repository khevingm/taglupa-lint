// Índice de un archivo: qué funciones define, qué importa y exporta, qué constantes tiene y en qué
// puntos envía datos (push al dataLayer, gtag, librerías conocidas) o llama a otras funciones.
// Los valores se guardan como «símbolos» (ver symbolic.js) para poder seguirlos entre archivos.
import { unwrap } from '../static-value.js';
import { dataLayerName, isCall, isFunction, isGtag, isMember, memberName, parseSegment, scriptSegments } from '../parse.js';
import { Scope, collectDeclarations, enumObject, isParamDependent, symbolOf } from './symbolic.js';

// Funciones que envuelven a otra y devuelven algo equivalente: const track = useCallback((n) => ..., [])
const FUNCTION_WRAPPERS = new Set(['useCallback', 'debounce', 'throttle', 'memoize', 'once', 'useEvent', 'useEffectEvent', 'useStableCallback', 'useMemoizedFn', 'useDebouncedCallback', 'useThrottledCallback', 'useEventCallback', 'useLatestCallback']);
// Llamadas que nunca son un tageo: no se guardan.
const IGNORED_ROOTS = new Set(['console', 'Math', 'JSON', 'Object', 'Array', 'Promise', 'Number', 'String', 'Boolean', 'Reflect', 'Date', 'Symbol', 'Intl', 'document', 'navigator', 'localStorage', 'sessionStorage', 'location', 'history', 'require', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'fetch', 'parseInt', 'parseFloat', 'encodeURIComponent', 'decodeURIComponent', 'describe', 'it', 'test', 'expect']);
const IGNORED_METHODS = new Set(['then', 'catch', 'finally', 'map', 'filter', 'forEach', 'reduce', 'find', 'findIndex', 'some', 'every', 'includes', 'indexOf', 'join', 'split', 'replace', 'pop', 'shift', 'unshift', 'slice', 'splice', 'concat', 'keys', 'values', 'entries', 'toString', 'addEventListener', 'removeEventListener', 'querySelector', 'querySelectorAll', 'getElementById', 'preventDefault', 'stopPropagation', 'setState', 'log', 'warn', 'error', 'info', 'debug', 'call', 'apply', 'bind', 'has', 'get', 'set', 'add', 'delete', 'trim', 'toLowerCase', 'toUpperCase', 'toFixed', 'json', 'text', 'append', 'appendChild', 'setAttribute', 'getAttribute']);
const MAX_ARGS = 4;

// Snippet de GTM: (window,document,'script','dataLayer','GTM-XXXX')  ·  gtm.js?id=GTM-XXXX&l=dataLayerShop
const GTM_SNIPPET = /\(\s*window\s*,\s*document\s*,\s*['"]script['"]\s*,\s*['"]([\w$]+)['"]\s*,\s*['"](GTM-[A-Z0-9]+)['"]\s*\)/g;
const GTM_URL = /googletagmanager\.com\/(?:gtm\.js|ns\.html)\?id=(GTM-[A-Z0-9]+)(?:[^"'\s]*?[&?]l=([\w$]+))?/g;
const DATALAYER_INIT = /\b(?:window|globalThis|self)\.([\w$]+)\s*=\s*(?:window|globalThis|self)\.\1\s*\|\|\s*\[\s*\]/g;

/**
 * @param path      ruta del archivo (se guarda en los símbolos de import)
 * @param settings  { dataLayerNames }
 */
export function indexFile(text, languageId, path, settings = {}) {
  const knownNames = settings.dataLayerNames || ['dataLayer'];
  const result = {
    path,
    imports: {}, // nombre local → { source, imported }   imported: 'default' | '*' | nombre
    exports: {}, // nombre exportado → { local } | { source, imported }
    exportAll: [], // export * from '...'
    functions: {}, // nombre → { start, end, line? , params }
    constants: {}, // nombre → símbolo (constantes del módulo y enums)
    sites: [],
    dataLayerNames: [],
    containers: [], // { id: 'GTM-XXX', dataLayer }
    measurementIds: [], // G-XXXX de gtag('config', ...)
    parseFailed: false,
  };

  detectContainers(text, result);
  const isDataLayerName = (name) => knownNames.includes(name) || result.dataLayerNames.includes(name) || /datalayer/i.test(name);

  for (const segment of scriptSegments(text, languageId)) {
    let ast;
    try {
      ast = parseSegment(text, segment, languageId);
    } catch {
      result.parseFailed = true;
      continue;
    }
    indexProgram(ast.program, text, path, result, isDataLayerName);
  }
  return result;
}

export function detectContainers(text, result) {
  const addName = (name) => {
    if (name && !result.dataLayerNames.includes(name)) result.dataLayerNames.push(name);
  };
  const addContainer = (id, dataLayer) => {
    if (!result.containers.some((container) => container.id === id)) result.containers.push({ id, dataLayer });
    addName(dataLayer);
  };
  for (const match of text.matchAll(GTM_SNIPPET)) addContainer(match[2], match[1]);
  for (const match of text.matchAll(GTM_URL)) addContainer(match[1], match[2] || 'dataLayer');
  for (const match of text.matchAll(DATALAYER_INIT)) addName(match[1]);
}

// ── Recorrido con ámbitos ─────────────────────────────────────

function indexProgram(program, text, path, result, isDataLayerName) {
  const moduleScope = new Scope({ kind: 'module', text, path, imports: result.imports });
  const declarations = collectDeclarations(program.body);
  for (const [name, init] of declarations.consts) moduleScope.consts.set(name, init);
  for (const name of declarations.others) moduleScope.shadow.add(name);

  collectModuleShape(program, result, moduleScope);

  // Pila de ámbitos: el de módulo, y uno por cada función (con nombre = «dueña», anónima = interna).
  const scopes = [moduleScope];
  const owners = [null];

  const visit = (node, ancestors) => {
    if (isFunction(node)) {
      const name = functionName(node, ancestors);
      const parent = scopes[scopes.length - 1];
      const scope = new Scope({ kind: name ? 'owner' : 'inner', parent, text, path, imports: result.imports });
      node.params.forEach((param, index) => bindParam(scope, param, index, Boolean(name)));
      if (node.body?.type === 'BlockStatement') {
        const inner = collectDeclarations(node.body.body);
        for (const [constName, init] of inner.consts) scope.consts.set(constName, init);
        for (const otherName of inner.others) scope.shadow.add(otherName);
      }
      if (name) {
        if (!result.functions[name]) result.functions[name] = { start: node.start, end: node.end, params: node.params.length };
        scope.owner = name;
      }
      scopes.push(scope);
      owners.push(name || owners[owners.length - 1]);
      return () => {
        scopes.pop();
        owners.pop();
      };
    }
    if (isCall(node)) indexCall(node, scopes[scopes.length - 1], owners[owners.length - 1], result, isDataLayerName);
    return undefined;
  };
  walkWithLeave(program, visit);
}

function walkWithLeave(node, visit, ancestors = []) {
  const leave = visit(node, ancestors);
  ancestors.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'extra' || key.endsWith('Comments') || key === 'comments' || key === 'errors') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const element of child) if (element && typeof element.type === 'string') walkWithLeave(element, visit, ancestors);
    } else if (child && typeof child.type === 'string') {
      walkWithLeave(child, visit, ancestors);
    }
  }
  ancestors.pop();
  if (typeof leave === 'function') leave();
}

function bindParam(scope, param, index, isOwner) {
  const target = param.type === 'TSParameterProperty' ? param.parameter : param;
  const pattern = target.type === 'AssignmentPattern' ? target.left : target;
  if (!isOwner) {
    for (const name of patternNames(pattern)) scope.shadow.add(name);
    return;
  }
  if (pattern.type === 'Identifier') scope.params.set(pattern.name, { index, path: [] });
  else if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties) {
      // ({ category, ...rest }) → rest se trata como el parámetro entero (aproximación).
      if (property.type === 'RestElement') {
        if (property.argument.type === 'Identifier') scope.params.set(property.argument.name, { index, path: [] });
        continue;
      }
      const key = !property.computed && property.key.type === 'Identifier' ? property.key.name : property.key.type === 'StringLiteral' ? property.key.value : null;
      const value = property.value.type === 'AssignmentPattern' ? property.value.left : property.value;
      if (key && value.type === 'Identifier') scope.params.set(value.name, { index, path: [key] });
      else for (const name of patternNames(value)) scope.shadow.add(name);
    }
  } else {
    for (const name of patternNames(pattern)) scope.shadow.add(name);
  }
}

export function patternNames(pattern) {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name];
    case 'AssignmentPattern':
      return patternNames(pattern.left);
    case 'RestElement':
      return patternNames(pattern.argument);
    case 'ObjectPattern':
      return pattern.properties.flatMap((property) => patternNames(property.type === 'RestElement' ? property : property.value));
    case 'ArrayPattern':
      return pattern.elements.flatMap((element) => patternNames(element));
    default:
      return [];
  }
}

// Nombre de una función, o null si es anónima (un callback en línea).
function functionName(node, ancestors) {
  if (node.type === 'FunctionDeclaration') return node.id?.name || (ancestors.at(-1)?.type === 'ExportDefaultDeclaration' ? 'default' : null);
  const parent = ancestors.at(-1);
  if (node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod') {
    const methodName = node.key.type === 'Identifier' ? node.key.name : node.key.id?.name || null;
    const classNode = ancestors.at(-2);
    const className = classNode?.id?.name || ancestors.at(-3)?.id?.name;
    return methodName ? (className ? `${className}.${methodName}` : methodName) : null;
  }
  if (node.type === 'ObjectMethod') return objectMemberName(node, ancestors.slice(0, -1), parent);
  if (!parent) return null;
  if (parent.type === 'ObjectProperty' && parent.value === node) return objectMemberName(parent, ancestors.slice(0, -2), ancestors.at(-2));
  if (parent.type === 'VariableDeclarator' && parent.init && unwrap(parent.init) === node && parent.id.type === 'Identifier') return parent.id.name;
  if (parent.type === 'ExportDefaultDeclaration') return 'default';
  if (parent.type === 'AssignmentExpression' && parent.right === node) return assignmentName(parent.left);
  // const track = useCallback((name) => ..., [])
  if (isCall(parent) && parent.arguments[0] === node) {
    const callee = unwrap(parent.callee);
    const calleeName = callee.type === 'Identifier' ? callee.name : isMember(callee) ? memberName(callee) : null;
    const declarator = ancestors.at(-2);
    if (FUNCTION_WRAPPERS.has(calleeName) && declarator?.type === 'VariableDeclarator' && declarator.id.type === 'Identifier') return declarator.id.name;
  }
  // Envuelta en paréntesis o en un "as": const f = ((n) => ...) as Fn
  if (parent.type === 'TSAsExpression' || parent.type === 'ParenthesizedExpression' || parent.type === 'TSSatisfiesExpression') {
    return functionName(node, ancestors.slice(0, -1));
  }
  return null;
}

// exports.track = ..., module.exports.track = ..., window.track = ..., obj.track = ...
function assignmentName(left) {
  if (left.type === 'Identifier') return left.name;
  if (isMember(left)) return memberName(left);
  return null;
}

// { track() {} } dentro de const analytics = {...} → «analytics.track»; si no, «track».
function objectMemberName(property, ancestors, objectNode) {
  const key = property.computed ? (property.key.type === 'StringLiteral' ? property.key.value : null) : property.key.type === 'Identifier' ? property.key.name : property.key.type === 'StringLiteral' ? property.key.value : null;
  if (!key) return null;
  const holder = ancestors.at(-1);
  if (objectNode?.type === 'ObjectExpression' && holder?.type === 'VariableDeclarator' && holder.id.type === 'Identifier' && unwrap(holder.init) === objectNode) return `${holder.id.name}.${key}`;
  if (objectNode?.type === 'ObjectExpression' && holder?.type === 'ExportDefaultDeclaration') return `default.${key}`;
  return key;
}

// ── Imports, exports y constantes del módulo ──────────────────

function collectModuleShape(program, result, moduleScope) {
  const addExport = (exported, value) => {
    if (!result.exports[exported]) result.exports[exported] = value;
  };
  for (const statement of program.body) {
    switch (statement.type) {
      case 'ImportDeclaration':
        if (statement.importKind === 'type') break;
        for (const specifier of statement.specifiers) {
          const imported = specifier.type === 'ImportDefaultSpecifier' ? 'default' : specifier.type === 'ImportNamespaceSpecifier' ? '*' : specifier.imported.name ?? specifier.imported.value;
          result.imports[specifier.local.name] = { source: statement.source.value, imported };
        }
        break;
      case 'ExportNamedDeclaration':
        if (statement.source) {
          for (const specifier of statement.specifiers) {
            const exported = specifier.exported.name ?? specifier.exported.value;
            const imported = specifier.type === 'ExportNamespaceSpecifier' ? '*' : specifier.local.name ?? specifier.local.value;
            addExport(exported, { source: statement.source.value, imported });
          }
        } else if (statement.declaration) {
          for (const name of declaredNames(statement.declaration)) addExport(name, { local: name });
        } else {
          for (const specifier of statement.specifiers) addExport(specifier.exported.name ?? specifier.exported.value, { local: specifier.local.name });
        }
        break;
      case 'ExportAllDeclaration':
        if (statement.exported) addExport(statement.exported.name, { source: statement.source.value, imported: '*' });
        else result.exportAll.push(statement.source.value);
        break;
      case 'ExportDefaultDeclaration': {
        const declaration = unwrap(statement.declaration);
        if (declaration.type === 'Identifier') addExport('default', { local: declaration.name });
        else if ((declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') && declaration.id) addExport('default', { local: declaration.id.name });
        else addExport('default', { local: 'default' });
        if (declaration.type === 'ObjectExpression') moduleScope.consts.set('default', declaration);
        break;
      }
      case 'TSEnumDeclaration':
        moduleScope.consts.set(statement.id.name, enumObject(statement));
        break;
      case 'ExpressionStatement':
        collectCommonJs(statement.expression, result, addExport);
        break;
      default:
        break;
    }
    if (statement.type === 'ExportNamedDeclaration' && statement.declaration?.type === 'TSEnumDeclaration') {
      moduleScope.consts.set(statement.declaration.id.name, enumObject(statement.declaration));
    }
    // const x = require('y') / const { a } = require('y')
    const declaration = statement.type === 'VariableDeclaration' ? statement : null;
    for (const declarator of declaration?.declarations || []) collectRequire(declarator, result);
  }

  // const { send } = require('x') es un import, no una variable local desconocida.
  for (const name of Object.keys(result.imports)) moduleScope.shadow.delete(name);

  // Constantes del módulo, como símbolos (se resuelven al usarlas desde otros archivos).
  for (const [name] of moduleScope.consts) {
    const value = moduleScope.resolveIdentifier(name);
    if (value && value.t !== 'dyn') result.constants[name] = value;
  }
}

function declaredNames(declaration) {
  if (declaration.type === 'VariableDeclaration') return declaration.declarations.flatMap((declarator) => patternNames(declarator.id));
  if (declaration.id?.name) return [declaration.id.name];
  return [];
}

function collectRequire(declarator, result) {
  const init = declarator.init && unwrap(declarator.init);
  if (!init || !isCall(init) || init.callee.type !== 'Identifier' || init.callee.name !== 'require') return;
  const source = init.arguments[0]?.type === 'StringLiteral' ? init.arguments[0].value : null;
  if (!source) return;
  if (declarator.id.type === 'Identifier') result.imports[declarator.id.name] = { source, imported: '*' };
  else if (declarator.id.type === 'ObjectPattern') {
    for (const property of declarator.id.properties) {
      if (property.type !== 'ObjectProperty' || property.value.type !== 'Identifier') continue;
      const imported = property.key.type === 'Identifier' ? property.key.name : property.key.value;
      result.imports[property.value.name] = { source, imported };
    }
  }
}

// module.exports = { a, b: c } · module.exports = fn · exports.a = ...
function collectCommonJs(expression, result, addExport) {
  if (expression?.type !== 'AssignmentExpression') return;
  const left = expression.left;
  const isModuleExports = (node) => isMember(node) && memberName(node) === 'exports' && node.object.type === 'Identifier' && node.object.name === 'module';
  if (isModuleExports(left)) {
    const right = unwrap(expression.right);
    if (right.type === 'ObjectExpression') {
      for (const property of right.properties) {
        if (property.type !== 'ObjectProperty' && property.type !== 'ObjectMethod') continue;
        const key = property.key.type === 'Identifier' ? property.key.name : property.key.value;
        const value = property.type === 'ObjectProperty' ? unwrap(property.value) : null;
        addExport(key, { local: value?.type === 'Identifier' ? value.name : key });
      }
    } else if (right.type === 'Identifier') {
      addExport('default', { local: right.name });
    }
    return;
  }
  if (isMember(left)) {
    const owner = unwrap(left.object);
    const isExports = (owner.type === 'Identifier' && owner.name === 'exports') || isModuleExports(owner);
    if (isExports) {
      const name = memberName(left);
      if (name) addExport(name, { local: name });
    }
  }
}

// ── Puntos de envío y llamadas ────────────────────────────────

// Librerías conocidas que envían al dataLayer o a gtag.
function librarySite(callNode, calleeName, calleeObjectText) {
  const args = callNode.arguments;
  switch (calleeName) {
    case 'sendGTMEvent': // @next/third-parties
      return { kind: 'push', dataLayer: 'dataLayer', payloadNode: args[0], library: '@next/third-parties' };
    case 'sendGAEvent': // @next/third-parties
      if (args[0] && unwrap(args[0]).type === 'StringLiteral' && unwrap(args[0]).value === 'event') return { kind: 'gtag', eventNode: args[1], payloadNode: args[2], library: '@next/third-parties' };
      return { kind: 'push', dataLayer: 'dataLayer', payloadNode: args[0], library: '@next/third-parties' };
    case 'dataLayer': // react-gtm-module: TagManager.dataLayer({ dataLayer: {...}, dataLayerName })
      if (calleeObjectText === 'TagManager') return { kind: 'push', dataLayer: 'dataLayer', payloadNode: args[0], payloadPath: ['dataLayer'], library: 'react-gtm-module' };
      return null;
    case 'trackEvent': // @gtm-support/vue-gtm: this.$gtm.trackEvent({...}) / useGtm().trackEvent({...})
      if (/\$?gtm\b|useGtm/i.test(calleeObjectText)) return { kind: 'push', dataLayer: 'dataLayer', payloadNode: args[0], library: 'vue-gtm' };
      return null;
    case 'pushTag': // angular-google-tag-manager
      if (/gtm|tagmanager/i.test(calleeObjectText)) return { kind: 'push', dataLayer: 'dataLayer', payloadNode: args[0], library: 'angular-google-tag-manager' };
      return null;
    case 'event': // react-ga4: ReactGA.event('name', {...})
      if (/^ReactGA(4)?$/.test(calleeObjectText) && args[0] && unwrap(args[0]).type !== 'ObjectExpression') return { kind: 'gtag', eventNode: args[0], payloadNode: args[1], library: 'react-ga4' };
      return null;
    default:
      return null;
  }
}

// Como dataLayerReference, pero con una función que decide qué nombres son dataLayers.
function findDataLayer(rawNode, isDataLayerName) {
  const node = unwrap(rawNode);
  if (node.type === 'Identifier') return isDataLayerName(node.name) ? node : null;
  if (isMember(node)) {
    const name = memberName(node);
    return name && isDataLayerName(name) ? node : null;
  }
  if (node.type === 'AssignmentExpression' || node.type === 'LogicalExpression') return findDataLayer(node.left, isDataLayerName);
  return null;
}

function indexCall(callNode, scope, owner, result, isDataLayerName) {
  const callee = unwrap(callNode.callee);
  const base = { owner, start: callNode.start, end: callNode.end };

  // 1. push al dataLayer
  if (isMember(callee) && memberName(callee) === 'push') {
    const reference = findDataLayer(callee.object, isDataLayerName);
    if (reference) {
      const name = dataLayerName(reference);
      for (const argument of callNode.arguments) {
        if (argument.type === 'SpreadElement') continue;
        result.sites.push({ ...base, kind: 'push', dataLayer: name, payload: symbolOf(argument, scope) });
      }
      return;
    }
  }

  // 2. gtag('event', name, params) y gtag('config', 'G-XXXX')
  if (isGtag(callNode)) {
    const command = callNode.arguments[0] && unwrap(callNode.arguments[0]);
    if (command?.type !== 'StringLiteral') return;
    if (command.value === 'config') {
      const id = callNode.arguments[1] && unwrap(callNode.arguments[1]);
      if (id?.type === 'StringLiteral' && !result.measurementIds.includes(id.value)) result.measurementIds.push(id.value);
      return;
    }
    if (command.value !== 'event' || !callNode.arguments[1]) return;
    result.sites.push({ ...base, kind: 'gtag', event: symbolOf(callNode.arguments[1], scope), payload: callNode.arguments[2] ? symbolOf(callNode.arguments[2], scope) : { t: 'obj', props: {}, spreads: [], partial: false } });
    return;
  }

  // 3. Librerías conocidas
  const calleeName = callee.type === 'Identifier' ? callee.name : isMember(callee) ? memberName(callee) : null;
  const objectText = isMember(callee) ? scope.text.slice(callee.object.start, callee.object.end) : '';
  const library = calleeName && librarySite(callNode, calleeName, objectText);
  if (library) {
    if (library.kind === 'push' && library.payloadNode) {
      let payload = symbolOf(library.payloadNode, scope);
      for (const key of library.payloadPath || []) payload = payload.t === 'obj' ? payload.props[key] || { t: 'dyn', type: null } : { t: 'dyn', type: null };
      result.sites.push({ ...base, kind: 'push', dataLayer: library.dataLayer, payload, library: library.library });
    } else if (library.kind === 'gtag' && library.eventNode) {
      result.sites.push({ ...base, kind: 'gtag', event: symbolOf(library.eventNode, scope), payload: library.payloadNode ? symbolOf(library.payloadNode, scope) : { t: 'obj', props: {}, spreads: [], partial: false }, library: library.library });
    }
    return;
  }

  // 4. Cualquier otra llamada: puede ser a una función que envía (se resuelve después, en el proyecto).
  const target = calleeDescriptor(callee, scope, result);
  if (!target) return;
  result.sites.push({ ...base, kind: 'call', callee: target, args: callNode.arguments.slice(0, MAX_ARGS).map((argument) => (argument.type === 'SpreadElement' ? { t: 'dyn', type: null } : symbolOf(argument, scope))) });
}

// A quién se llama: { local } (función del archivo), { imp } (importada) o { name } (solo por nombre).
function calleeDescriptor(callee, scope, result) {
  if (callee.type === 'Identifier') {
    const name = callee.name;
    if (IGNORED_ROOTS.has(name)) return null;
    if (scope.isShadowed(name)) return { name };
    if (result.imports[name]) return { imp: { ...result.imports[name], path: [], file: result.path }, name };
    return { local: name, name };
  }
  if (!isMember(callee)) return null;
  const method = memberName(callee);
  if (!method || IGNORED_METHODS.has(method)) return null;
  // Cadena a.b.c → raíz y ruta
  const path = [method];
  let root = unwrap(callee.object);
  while (isMember(root)) {
    const segment = memberName(root);
    if (!segment) return { name: method };
    path.unshift(segment);
    root = unwrap(root.object);
  }
  if (root.type === 'ThisExpression') return { name: method };
  if (root.type !== 'Identifier') return { name: method };
  if (IGNORED_ROOTS.has(root.name)) return null;
  if (result.imports[root.name] && !scope.isShadowed(root.name)) return { imp: { ...result.imports[root.name], path, file: result.path }, name: method };
  return { local: `${root.name}.${path.join('.')}`, name: method };
}

export { isParamDependent };
