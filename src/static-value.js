// Convierte un nodo del AST en un «valor estático»: lo que se puede saber de él sin ejecutar el código.
//
//   { kind: 'object',    node, props: Map<clave, { keyNode, propNode, value }>, partial }
//   { kind: 'array',     node, elements: [valor], partial }
//   { kind: 'literal',   node, value }          string | number | boolean | null
//   { kind: 'undefined', node }
//   { kind: 'dynamic',   node, type }           type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'function' | null
//
// `partial` indica que hay propiedades o elementos que no se conocen (spread, claves calculadas):
// en ese caso no se puede afirmar que falte nada.

// Carácter con el que se tapan las etiquetas de plantilla ({{ }}, <?= ?>…) antes de analizar el JS.
// Es una letra válida en un identificador y conserva la longitud (y por tanto las posiciones).
export const TEMPLATE_MARK = 'ǂ';

const WRAPPERS =new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TypeCastExpression', 'ParenthesizedExpression']);
const NUMERIC_OPERATORS = new Set(['-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>']);
const BOOLEAN_OPERATORS = new Set(['==', '!=', '===', '!==', '<', '<=', '>', '>=', 'in', 'instanceof']);
// Métodos que siempre devuelven texto: `price.toFixed(2)` es el error más típico en `value`.
const STRING_METHODS = new Set(['toFixed', 'toPrecision', 'toString', 'toLocaleString', 'toUpperCase', 'toLowerCase', 'trim', 'trimStart', 'trimEnd', 'join', 'padStart', 'padEnd', 'replace', 'replaceAll', 'substring', 'charAt', 'toISOString']);
const ARRAY_METHODS = new Set(['map', 'filter', 'flatMap', 'concat', 'reverse', 'sort', 'toSorted', 'toReversed']);
const NUMBER_FUNCTIONS = new Set(['Number', 'parseFloat', 'parseInt']);

export function unwrap(node) {
  let current = node;
  while (current && WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

export function propertyKey(property) {
  if (property.computed) {
    const key = unwrap(property.key);
    if (key.type === 'StringLiteral') return key.value;
    if (key.type === 'NumericLiteral') return String(key.value);
    return null;
  }
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'StringLiteral') return property.key.value;
  if (property.key.type === 'NumericLiteral') return String(property.key.value);
  return null;
}

const dynamic = (node, type = null) => ({ kind: 'dynamic', node, type });

export function toStatic(rawNode) {
  const node = unwrap(rawNode);
  switch (node.type) {
    case 'ObjectExpression': {
      const props = new Map();
      let partial = false;
      for (const property of node.properties) {
        if (property.type === 'SpreadElement') {
          partial = true;
          continue;
        }
        const key = propertyKey(property);
        if (key === null) {
          partial = true;
          continue;
        }
        const value = property.type === 'ObjectMethod' ? dynamic(property, 'function') : toStatic(property.value);
        props.set(key, { keyNode: property.key, propNode: property, value });
      }
      return { kind: 'object', node, props, partial };
    }
    case 'ArrayExpression': {
      const elements = [];
      let partial = false;
      for (const element of node.elements) {
        if (!element) continue;
        if (element.type === 'SpreadElement') partial = true;
        else elements.push(toStatic(element));
      }
      return { kind: 'array', node, elements, partial };
    }
    case 'StringLiteral':
      // '{{ order.id }}' en una plantilla de Liquid o PHP: el valor lo pone el servidor.
      if (node.value.includes(TEMPLATE_MARK)) return dynamic(node, 'string');
      return { kind: 'literal', node, value: node.value };
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return { kind: 'literal', node, value: node.value };
    case 'NullLiteral':
      return { kind: 'literal', node, value: null };
    case 'TemplateLiteral':
      if (!node.expressions.length) {
        const value = node.quasis.map((quasi) => quasi.value.cooked).join('');
        return value.includes(TEMPLATE_MARK) ? dynamic(node, 'string') : { kind: 'literal', node, value };
      }
      return dynamic(node, 'string');
    case 'Identifier':
      if (node.name === 'undefined') return { kind: 'undefined', node };
      if (node.name === 'NaN' || node.name === 'Infinity') return dynamic(node, 'number');
      return dynamic(node);
    case 'UnaryExpression': {
      const argument = unwrap(node.argument);
      if ((node.operator === '-' || node.operator === '+') && argument.type === 'NumericLiteral') {
        return { kind: 'literal', node, value: node.operator === '-' ? -argument.value : argument.value };
      }
      if (node.operator === 'void') return { kind: 'undefined', node };
      if (node.operator === '!') return dynamic(node, 'boolean');
      if (node.operator === 'typeof') return dynamic(node, 'string');
      if (node.operator === '-' || node.operator === '+' || node.operator === '~') return dynamic(node, 'number');
      return dynamic(node);
    }
    case 'BinaryExpression': {
      if (NUMERIC_OPERATORS.has(node.operator)) return dynamic(node, 'number');
      if (BOOLEAN_OPERATORS.has(node.operator)) return dynamic(node, 'boolean');
      if (node.operator === '+') {
        const left = typeOf(toStatic(node.left));
        const right = typeOf(toStatic(node.right));
        if (left === 'string' || right === 'string') return dynamic(node, 'string');
        if (left === 'number' && right === 'number') return dynamic(node, 'number');
      }
      return dynamic(node);
    }
    case 'LogicalExpression':
    case 'ConditionalExpression': {
      const left = typeOf(toStatic(node.type === 'LogicalExpression' ? node.left : node.consequent));
      const right = typeOf(toStatic(node.type === 'LogicalExpression' ? node.right : node.alternate));
      return dynamic(node, left && left === right ? left : null);
    }
    case 'CallExpression':
    case 'OptionalCallExpression':
      return dynamic(node, callResultType(node));
    case 'NewExpression':
      return dynamic(node, 'object');
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return dynamic(node, 'function');
    default:
      return dynamic(node);
  }
}

function callResultType(node) {
  const callee = unwrap(node.callee);
  if (callee.type === 'Identifier') {
    if (NUMBER_FUNCTIONS.has(callee.name)) return 'number';
    if (callee.name === 'String') return 'string';
    if (callee.name === 'Boolean') return 'boolean';
    return null;
  }
  if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') && !callee.computed && callee.property.type === 'Identifier') {
    const method = callee.property.name;
    const owner = unwrap(callee.object);
    const ownerName = owner.type === 'Identifier' ? owner.name : null;
    if (ownerName === 'Math') return 'number';
    if (ownerName === 'Number' && (method === 'parseFloat' || method === 'parseInt')) return 'number';
    if (ownerName === 'JSON' && method === 'stringify') return 'string';
    if (ownerName === 'Array' && (method === 'from' || method === 'of')) return 'array';
    if (ownerName === 'Object' && (method === 'keys' || method === 'values' || method === 'entries')) return 'array';
    if (STRING_METHODS.has(method)) return 'string';
    if (ARRAY_METHODS.has(method)) return 'array';
  }
  return null;
}

// Tipo conocido del valor, o null si no se puede saber.
export function typeOf(staticValue) {
  switch (staticValue.kind) {
    case 'literal':
      return staticValue.value === null ? 'null' : typeof staticValue.value;
    case 'object':
      return 'object';
    case 'array':
      return 'array';
    case 'undefined':
      return 'undefined';
    default:
      return staticValue.type;
  }
}
