// «Símbolos»: lo que se sabe de un valor del código, en una forma que se puede guardar (JSON)
// y combinar entre archivos.
//
//   { t: 'lit', v }                               literal: string, número, booleano o null
//   { t: 'obj', props: { clave: símbolo }, spreads: [símbolo], partial }
//   { t: 'arr', items: [símbolo], partial }
//   { t: 'param', index, path }                   parámetro N de la función dueña (y ruta dentro de él)
//   { t: 'imp', source, imported, path, file }    valor importado de otro módulo (se resuelve en el proyecto)
//   { t: 'undef' }
//   { t: 'dyn', type, text }                      desconocido; type si se puede deducir, text = el código
//
// Todos pueden llevar s / e (posición en el archivo donde se escribió).
import { TEMPLATE_MARK, propertyKey, toStatic, typeOf, unwrap } from '../static-value.js';
import { isFunction, isMember, memberName } from '../parse.js';

const MAX_DEPTH = 6;
const MAX_PROPS = 60;
const MAX_ITEMS = 20;
const MAX_TEXT = 60;

export class Scope {
  constructor({ kind, parent = null, text, path, imports }) {
    this.kind = kind; // 'module' | 'owner' (función con nombre) | 'inner' (callback anónimo)
    this.parent = parent;
    this.text = text;
    this.path = path;
    this.imports = imports;
    this.consts = new Map(); // nombre → nodo inicial
    this.shadow = new Set(); // nombres locales de valor desconocido (let, var, desestructuración…)
    this.params = new Map(); // nombre → { index, path } (solo en funciones con nombre)
    this.owner = null;
  }

  nearestOwner() {
    for (let scope = this; scope; scope = scope.parent) if (scope.kind === 'owner') return scope;
    return null;
  }

  // ¿El nombre es una variable local (no una función ni un import)?
  isShadowed(name) {
    for (let scope = this; scope; scope = scope.parent) {
      if (scope.consts.has(name)) return !isFunction(unwrap(scope.consts.get(name)) || {});
      if (scope.shadow.has(name) || scope.params.has(name)) return true;
    }
    return false;
  }

  resolveIdentifier(name, guard = new Set(), depth = 0) {
    const owner = this.nearestOwner();
    for (let scope = this; scope; scope = scope.parent) {
      if (scope.shadow.has(name)) return dynamic(null, name);
      if (scope.params.has(name)) {
        if (scope !== owner) return dynamic(null, name);
        const param = scope.params.get(name);
        return { t: 'param', index: param.index, path: [...param.path] };
      }
      if (scope.consts.has(name)) {
        const key = `${scope.kind}:${name}:${scope.consts.get(name).start}`;
        if (guard.has(key)) return dynamic(null, name);
        guard.add(key);
        const init = unwrap(scope.consts.get(name));
        if (isFunction(init)) return dynamic('function', name);
        return symbolOf(init, scope, depth, guard);
      }
      if (scope.kind === 'module' && scope.imports[name]) {
        return { t: 'imp', ...scope.imports[name], path: [], file: scope.path };
      }
    }
    return dynamic(null, name);
  }
}

const dynamic = (type, text) => ({ t: 'dyn', type, text: text && text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1) + '…' : text });
const at = (symbol, node) => (node && typeof node.start === 'number' ? { ...symbol, s: node.start, e: node.end } : symbol);

export function symbolOf(rawNode, scope, depth = 0, guard = new Set()) {
  const node = unwrap(rawNode);
  const text = (from) => scope.text.slice(from.start, from.end);
  if (depth > MAX_DEPTH) return at(dynamic(null, text(node)), node);

  switch (node.type) {
    case 'ObjectExpression': {
      const symbol = { t: 'obj', props: {}, spreads: [], partial: false };
      for (const property of node.properties) {
        if (Object.keys(symbol.props).length >= MAX_PROPS) {
          symbol.partial = true;
          break;
        }
        if (property.type === 'SpreadElement') {
          symbol.spreads.push(symbolOf(property.argument, scope, depth + 1, guard));
          continue;
        }
        const key = propertyKey(property);
        if (key === null) {
          symbol.partial = true;
          continue;
        }
        symbol.props[key] = property.type === 'ObjectMethod' ? dynamic('function', key) : at(symbolOf(property.value, scope, depth + 1, guard), property.value);
      }
      return at(symbol, node);
    }
    case 'ArrayExpression': {
      const symbol = { t: 'arr', items: [], partial: false };
      for (const element of node.elements) {
        if (!element) continue;
        if (element.type === 'SpreadElement' || symbol.items.length >= MAX_ITEMS) symbol.partial = true;
        else symbol.items.push(symbolOf(element, scope, depth + 1, guard));
      }
      return at(symbol, node);
    }
    case 'StringLiteral':
      return at(node.value.includes(TEMPLATE_MARK) ? dynamic('string', text(node)) : { t: 'lit', v: node.value }, node);
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return at({ t: 'lit', v: node.value }, node);
    case 'NullLiteral':
      return at({ t: 'lit', v: null }, node);
    case 'TemplateLiteral':
      if (!node.expressions.length) {
        const value = node.quasis.map((quasi) => quasi.value.cooked).join('');
        return at(value.includes(TEMPLATE_MARK) ? dynamic('string', text(node)) : { t: 'lit', v: value }, node);
      }
      return at(dynamic('string', text(node)), node);
    case 'Identifier':
      if (node.name === 'undefined') return at({ t: 'undef' }, node);
      return at(scope.resolveIdentifier(node.name, guard, depth + 1), node);
    case 'MemberExpression':
    case 'OptionalMemberExpression': {
      const key = memberName(node);
      if (key === null) return at(dynamic(null, text(node)), node);
      const base = symbolOf(node.object, scope, depth + 1, guard);
      const value = getPath(base, [key]);
      return at(value.t === 'dyn' ? dynamic(value.type, text(node)) : value, node);
    }
    case 'CallExpression': {
      // Object.assign({ event: name }, data) → { event: name, ...data }
      const callee = unwrap(node.callee);
      const isAssign = isMember(callee) && callee.object.type === 'Identifier' && callee.object.name === 'Object' && memberName(callee) === 'assign';
      const [first, ...rest] = node.arguments;
      if (isAssign && first && unwrap(first).type === 'ObjectExpression' && !rest.some((argument) => argument.type === 'SpreadElement')) {
        const base = symbolOf(first, scope, depth + 1, guard);
        for (const argument of rest) {
          const value = symbolOf(argument, scope, depth + 1, guard);
          if (value.t === 'obj') Object.assign(base.props, value.props);
          else base.spreads.push(value);
        }
        return at(base, node);
      }
      return at(dynamic(typeOf(toStatic(node)), text(node)), node);
    }
    default: {
      const staticValue = toStatic(node);
      if (staticValue.kind === 'undefined') return at({ t: 'undef' }, node);
      return at(dynamic(typeOf(staticValue), text(node)), node);
    }
  }
}

// Valor de una ruta dentro de un símbolo: getPath({ event: 'x' }, ['event']) → 'x'.
export function getPath(symbol, path) {
  let current = symbol;
  for (const key of path) {
    if (!current) return dynamic(null, null);
    if (current.t === 'obj') {
      if (Object.prototype.hasOwnProperty.call(current.props, key)) {
        current = current.props[key];
        continue;
      }
      // { event: name, ...data } → .foo puede venir de data
      const spread = current.spreads.length === 1 ? current.spreads[0] : null;
      if (spread && (spread.t === 'param' || spread.t === 'imp')) {
        current = { ...spread, path: [...spread.path, key] };
        continue;
      }
      if (current.partial || current.spreads.length) return dynamic(null, null);
      return { t: 'undef' };
    }
    if (current.t === 'param' || current.t === 'imp') {
      current = { ...current, path: [...current.path, key] };
      continue;
    }
    if (current.t === 'arr' && /^\d+$/.test(key)) {
      current = current.items[Number(key)] || (current.partial ? dynamic(null, null) : { t: 'undef' });
      continue;
    }
    return dynamic(null, null);
  }
  return current;
}

// Sustituye los parámetros por los argumentos de una llamada.
export function substitute(symbol, args) {
  switch (symbol.t) {
    case 'param': {
      const argument = args[symbol.index] || { t: 'undef' };
      return getPath(argument, symbol.path);
    }
    case 'obj': {
      const props = {};
      for (const [key, value] of Object.entries(symbol.props)) props[key] = substitute(value, args);
      const result = { ...symbol, props, spreads: [] };
      for (const spread of symbol.spreads) {
        const value = substitute(spread, args);
        if (value.t === 'obj') {
          // Las claves escritas explícitamente ganan (no se guarda el orden).
          for (const [key, propValue] of Object.entries(value.props)) if (!(key in props)) props[key] = propValue;
          result.spreads.push(...value.spreads);
          if (value.partial) result.partial = true;
        } else if (value.t === 'param' || value.t === 'imp') {
          result.spreads.push(value);
        } else if (value.t !== 'undef' && !(value.t === 'lit' && value.v === null)) {
          result.partial = true;
        }
      }
      return result;
    }
    case 'arr':
      return { ...symbol, items: symbol.items.map((item) => substitute(item, args)) };
    default:
      return symbol;
  }
}

export function isParamDependent(symbol) {
  if (!symbol) return false;
  switch (symbol.t) {
    case 'param':
      return true;
    case 'obj':
      return Object.values(symbol.props).some(isParamDependent) || symbol.spreads.some(isParamDependent);
    case 'arr':
      return symbol.items.some(isParamDependent);
    default:
      return false;
  }
}

// Declaraciones de un cuerpo de función o del programa, sin entrar en funciones anidadas.
export function collectDeclarations(statements) {
  const consts = new Map();
  const others = new Set();
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (isFunction(node) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
    if (node.type === 'VariableDeclaration') {
      for (const declarator of node.declarations) {
        if (node.kind === 'const' && declarator.id.type === 'Identifier' && declarator.init) {
          if (!consts.has(declarator.id.name)) consts.set(declarator.id.name, declarator.init);
        } else {
          for (const name of namesOf(declarator.id)) others.add(name);
        }
      }
      return;
    }
    for (const key of ['body', 'consequent', 'alternate', 'block', 'handler', 'finalizer', 'cases', 'declaration', 'init']) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  };
  statements.forEach(visit);
  return { consts, others };
}

function namesOf(pattern) {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name];
    case 'AssignmentPattern':
      return namesOf(pattern.left);
    case 'RestElement':
      return namesOf(pattern.argument);
    case 'ObjectPattern':
      return pattern.properties.flatMap((property) => namesOf(property.type === 'RestElement' ? property : property.value));
    case 'ArrayPattern':
      return pattern.elements.flatMap(namesOf);
    default:
      return [];
  }
}

// enum Events { Purchase = 'purchase', Login } → nodo con forma de objeto, para tratarlo como una constante.
export function enumObject(declaration) {
  let next = 0;
  const members = declaration.body?.members || declaration.members || [];
  const properties = members.map((member) => {
    const name = member.id.type === 'Identifier' ? member.id.name : member.id.value;
    const initializer = member.initializer && unwrap(member.initializer);
    let value;
    if (initializer?.type === 'StringLiteral') value = { type: 'StringLiteral', value: initializer.value, start: initializer.start, end: initializer.end };
    else if (initializer?.type === 'NumericLiteral') {
      next = initializer.value + 1;
      value = { type: 'NumericLiteral', value: initializer.value, start: initializer.start, end: initializer.end };
    } else if (!initializer) value = { type: 'NumericLiteral', value: next++, start: member.start, end: member.end };
    else value = { type: 'Identifier', name: '__enum_unknown__', start: member.start, end: member.end };
    return { type: 'ObjectProperty', computed: false, key: { type: 'Identifier', name }, value };
  });
  return { type: 'ObjectExpression', properties, start: declaration.start, end: declaration.end };
}

export { isMember };
