// Reglas de GA4 y ecommerce para un dataLayer.push(...) o un gtag('event', ...) leídos del código.
// Son las mismas comprobaciones que hace TagLupa en vivo (src/viewer/classify.js de la extensión),
// adaptadas a lo que se puede saber sin ejecutar el código.
import { typeOf } from './static-value.js';

export const ECOM_EVENTS = new Set([
  'view_item_list', 'select_item', 'view_item', 'add_to_cart', 'remove_from_cart', 'view_cart',
  'begin_checkout', 'add_shipping_info', 'add_payment_info', 'purchase', 'refund',
  'view_promotion', 'select_promotion', 'add_to_wishlist',
]);
// Eventos en los que se compara value con la suma de price × quantity.
const VALUE_CHECK = new Set(['purchase', 'begin_checkout', 'add_to_cart', 'remove_from_cart', 'view_cart', 'add_payment_info', 'add_shipping_info']);
// Eventos de ecommerce que no necesitan items.
const ITEMS_OPTIONAL = new Set(['refund']);
// Formato de ecommerce de Universal Analytics: { ecommerce: { detail: { products: [...] } } }
const UA_ECOM_ACTIONS = ['impressions', 'click', 'detail', 'add', 'remove', 'checkout', 'checkout_option', 'purchase', 'refund', 'promoView', 'promoClick'];

const GA4_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const RESERVED_PREFIX = /^(firebase_|google_|ga_)/i;
const NUMERIC_TEXT = /^\s*-?\d+(\.\d+)?\s*$/;

export const RULES = {
  'event-not-string': 'error',
  'event-name-format': 'info',
  'event-name-length': 'info',
  'event-name-reserved': 'warning',
  'undefined-value': 'warning',
  'required-param': 'error',
  'ecommerce-missing': 'error',
  'ecommerce-not-cleared': 'info',
  'ua-ecommerce': 'warning',
  'items-missing': 'error',
  'items-empty': 'error',
  'value-not-number': 'error',
  'value-without-currency': 'error',
  'currency-format': 'warning',
  'transaction-id-missing': 'error',
  'transaction-id-hardcoded': 'warning',
  'purchase-value-missing': 'warning',
  'item-not-object': 'error',
  'item-missing-id': 'error',
  'item-price-not-number': 'warning',
  'item-quantity-invalid': 'warning',
  'value-total-mismatch': 'info',
};

const getProp = (staticValue, key) => (staticValue?.kind === 'object' ? staticValue.props.get(key) : undefined);
const canBeMissing = (staticValue) => staticValue?.kind === 'object' && !staticValue.partial;

function describeType(staticValue) {
  if (staticValue.kind === 'literal' && typeof staticValue.value === 'string') {
    const text = staticValue.value.length > 30 ? staticValue.value.slice(0, 29) + '…' : staticValue.value;
    return `string "${text}"`;
  }
  return typeOf(staticValue) || 'unknown';
}

const describeValue = (staticValue) => (staticValue.kind === 'literal' ? JSON.stringify(staticValue.value) : describeType(staticValue));

// «Add To Cart» → «add_to_cart». Devuelve null si no se puede convertir en un nombre válido.
export function toEventName(name) {
  const converted = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return GA4_NAME.test(converted) && converted.length <= 40 ? converted : null;
}

// Busca una ruta con puntos («ecommerce.transaction_id») y dice si falta con seguridad.
function resolvePath(staticValue, path) {
  let current = staticValue;
  for (const key of path.split('.')) {
    if (current?.kind !== 'object') return { unknown: true };
    const property = current.props.get(key);
    if (!property) return current.partial ? { unknown: true } : { missing: true };
    current = property.value;
  }
  return current.kind === 'undefined' ? { missing: true } : { found: current };
}

/**
 * @param call  { kind: 'push' | 'gtag', payload, eventName, eventValue, reportNode, ... }
 * @param ctx   { report(rule, node, messageId, params, fixes), fixes, settings }
 */
export function checkCall(call, ctx) {
  const { report, fixes, settings } = ctx;
  const { payload, eventName: name } = call;

  if (call.eventValue) {
    const eventType = typeOf(call.eventValue);
    if (eventType && eventType !== 'string') report('event-not-string', call.eventValue.node, 'event-not-string', { type: describeType(call.eventValue) });
  }

  if (payload) reportUndefined(payload, '', 0, ctx);

  if (name !== null && !/^gtm\./.test(name)) {
    const nameNode = call.eventValue.node;
    if (!GA4_NAME.test(name)) {
      const renamed = toEventName(name);
      report('event-name-format', nameNode, 'event-name-format', { name }, renamed ? [fixes.replaceString(nameNode, renamed, 'fix.rename-event', { name: renamed })] : []);
    } else if (name.length > 40) {
      report('event-name-length', nameNode, 'event-name-length', { length: name.length });
    }
    if (RESERVED_PREFIX.test(name)) report('event-name-reserved', nameNode, 'event-name-reserved', {});
  }

  const requiredParams = name !== null ? settings.requiredParams[name] : null;
  if (Array.isArray(requiredParams) && payload) {
    for (const param of requiredParams) {
      if (resolvePath(payload, param).missing) report('required-param', call.reportNode, 'required-param', { param });
    }
  }

  const isEcomEvent = name !== null && ECOM_EVENTS.has(name);
  let ecommerce = null;
  if (call.kind === 'push') {
    const property = getProp(payload, 'ecommerce');
    if (!property) {
      if (isEcomEvent && canBeMissing(payload)) report('ecommerce-missing', call.reportNode, 'ecommerce-missing', { name });
      return;
    }
    ecommerce = property.value;
  } else {
    if (!isEcomEvent && !getProp(payload, 'items')) return;
    ecommerce = payload;
  }
  if (ecommerce?.kind !== 'object') return;

  // Formato de Universal Analytics: se avisa y no se valida como GA4.
  if (!ecommerce.props.has('items')) {
    for (const action of UA_ECOM_ACTIONS) {
      const property = ecommerce.props.get(action);
      if (!property) continue;
      const isUniversal = action === 'impressions' ? property.value.kind === 'array' : getProp(property.value, 'products') || getProp(property.value, 'actionField');
      if (isUniversal) {
        report('ua-ecommerce', property.keyNode, 'ua-ecommerce', { action });
        return;
      }
    }
  }

  const prefix = call.kind === 'push' ? 'ecommerce.' : '';
  const ecomName = name ?? '?';

  if (call.kind === 'push' && call.clearCheck && !call.clearCheck.cleared) {
    report('ecommerce-not-cleared', call.reportNode, 'ecommerce-not-cleared', {}, [fixes.insertClear(call)]);
  }

  // items
  const itemsProperty = ecommerce.props.get('items');
  const needsItems = isEcomEvent && !ITEMS_OPTIONAL.has(name);
  if (!itemsProperty) {
    if (needsItems && !ecommerce.partial) report('items-missing', call.reportNode, 'items-missing', { name: ecomName });
  } else if (itemsProperty.value.kind === 'array' && !itemsProperty.value.elements.length && !itemsProperty.value.partial && needsItems) {
    report('items-empty', itemsProperty.value.node, 'items-empty', {});
  }

  // value y currency
  const valueProperty = ecommerce.props.get('value');
  const currencyProperty = ecommerce.props.get('currency');
  if (valueProperty && valueProperty.value.kind !== 'undefined') {
    checkNumber(valueProperty.value, 'value-not-number', { path: prefix + 'value' }, ctx);
    if (!currencyProperty && !ecommerce.partial) {
      report('value-without-currency', valueProperty.keyNode, 'value-without-currency', {}, [fixes.addCurrency(valueProperty.propNode, ecommerce.node)]);
    }
  }
  if (currencyProperty) {
    const currency = currencyProperty.value;
    const currencyType = typeOf(currency);
    const isInvalidLiteral = currency.kind === 'literal' && !(typeof currency.value === 'string' && /^[A-Z]{3}$/.test(currency.value));
    if (isInvalidLiteral || (currencyType && currencyType !== 'string' && currency.kind !== 'undefined')) {
      const upper = typeof currency.value === 'string' && /^[a-zA-Z]{3}$/.test(currency.value.trim()) ? currency.value.trim().toUpperCase() : null;
      report('currency-format', currency.node, 'currency-format', { value: describeValue(currency) }, upper ? [fixes.replaceString(currency.node, upper, 'fix.uppercase-currency', { currency: upper })] : []);
    }
  }

  // transaction_id
  if (name === 'purchase' || name === 'refund') {
    const transaction = resolvePath(ecommerce, 'transaction_id');
    const isEmpty = transaction.found?.kind === 'literal' && (transaction.found.value === '' || transaction.found.value === null);
    if (transaction.missing || isEmpty) {
      report('transaction-id-missing', transaction.found ? transaction.found.node : call.reportNode, 'transaction-id-missing', {});
    } else if (name === 'purchase' && transaction.found?.kind === 'literal') {
      report('transaction-id-hardcoded', transaction.found.node, 'transaction-id-hardcoded', { value: JSON.stringify(transaction.found.value) });
    }
  }
  if (name === 'purchase' && !valueProperty && !ecommerce.partial) {
    report('purchase-value-missing', call.reportNode, 'purchase-value-missing', {});
  }

  // Cada item
  if (itemsProperty?.value.kind !== 'array') return;
  let total = 0;
  let totalIsReliable = !itemsProperty.value.partial && itemsProperty.value.elements.length > 0;
  for (const item of itemsProperty.value.elements) {
    if (item.kind !== 'object') {
      const itemType = typeOf(item);
      if (itemType && itemType !== 'object') report('item-not-object', item.node, 'item-not-object', {});
      totalIsReliable = false;
      continue;
    }
    if (!item.partial && !item.props.has('item_id') && !item.props.has('item_name')) {
      report('item-missing-id', item.node, 'item-missing-id', {});
    }
    const price = item.props.get('price')?.value;
    const quantity = item.props.get('quantity')?.value;
    if (price && price.kind !== 'undefined') checkNumber(price, 'item-price-not-number', {}, ctx);
    if (quantity && quantity.kind !== 'undefined') checkQuantity(quantity, ctx);

    const priceIsKnown = price?.kind === 'literal' && typeof price.value === 'number';
    const quantityIsKnown = !quantity || (quantity.kind === 'literal' && typeof quantity.value === 'number');
    if (priceIsKnown && quantityIsKnown) total += price.value * (quantity ? quantity.value : 1);
    else totalIsReliable = false;
  }
  const value = valueProperty?.value;
  if (totalIsReliable && value?.kind === 'literal' && typeof value.value === 'number' && VALUE_CHECK.has(name) && Math.abs(total - value.value) > 0.01) {
    report('value-total-mismatch', value.node, 'value-total-mismatch', { value: value.value, total: Math.round(total * 100) / 100 });
  }
}

// value y price: deben ser números.
function checkNumber(staticValue, rule, params, ctx) {
  const valueType = typeOf(staticValue);
  if (!valueType || valueType === 'number') return;
  const fixList = [];
  if (staticValue.kind === 'literal' && typeof staticValue.value === 'string' && NUMERIC_TEXT.test(staticValue.value)) {
    fixList.push(ctx.fixes.replaceNode(staticValue.node, String(Number(staticValue.value)), 'fix.to-number'));
  } else if (staticValue.kind === 'dynamic' && valueType === 'string') {
    fixList.push(ctx.fixes.wrapNumber(staticValue.node));
  }
  ctx.report(rule, staticValue.node, rule, { ...params, type: describeType(staticValue) }, fixList);
}

function checkQuantity(staticValue, ctx) {
  const valueType = typeOf(staticValue);
  if (!valueType) return;
  if (staticValue.kind === 'dynamic' && valueType === 'number') return;
  if (staticValue.kind === 'literal' && Number.isInteger(staticValue.value) && staticValue.value > 0) return;
  const fixList = [];
  if (staticValue.kind === 'literal' && typeof staticValue.value === 'string' && /^\s*[1-9]\d*\s*$/.test(staticValue.value)) {
    fixList.push(ctx.fixes.replaceNode(staticValue.node, String(Number(staticValue.value)), 'fix.to-number'));
  }
  ctx.report('item-quantity-invalid', staticValue.node, 'item-quantity-invalid', { value: describeValue(staticValue) }, fixList);
}

function reportUndefined(staticValue, path, depth, ctx) {
  if (depth > 6) return;
  if (staticValue.kind === 'undefined') {
    ctx.report('undefined-value', staticValue.node, 'undefined-value', { path: path || '(root)' });
  } else if (staticValue.kind === 'object') {
    for (const [key, property] of staticValue.props) reportUndefined(property.value, path ? `${path}.${key}` : key, depth + 1, ctx);
  } else if (staticValue.kind === 'array') {
    staticValue.elements.forEach((element, index) => reportUndefined(element, `${path}[${index}]`, depth + 1, ctx));
  }
}
