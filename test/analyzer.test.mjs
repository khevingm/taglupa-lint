import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/analyzer.js';

const rules = (code, languageId = 'javascript', settings) => analyze(code, languageId, settings).findings.map((finding) => finding.rule);
const findingFor = (code, rule, languageId = 'javascript') => analyze(code, languageId).findings.find((finding) => finding.rule === rule);
const textOf = (code, finding) => code.slice(finding.start, finding.end);

// Aplica las ediciones de un arreglo (de atrás hacia delante para no mover las posiciones).
function applyFix(code, fix) {
  return [...fix.edits].sort((first, second) => second.start - first.start).reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), code);
}

const GOOD_PURCHASE = `
dataLayer.push({ ecommerce: null });
dataLayer.push({
  event: 'purchase',
  ecommerce: {
    transaction_id: order.id,
    value: 25,
    currency: 'USD',
    items: [
      { item_id: 'A', item_name: 'Shirt', price: 10, quantity: 2 },
      { item_id: 'B', price: 5 }
    ]
  }
});`;

test('un purchase correcto no tiene avisos', () => {
  assert.deepEqual(rules(GOOD_PURCHASE), []);
});

test('detecta los errores típicos de un purchase', () => {
  const code = `
dataLayer.push({
  event: 'purchase',
  ecommerce: {
    value: '120.50',
    items: [{ price: total.toFixed(2), quantity: '2' }]
  }
});`;
  assert.deepEqual(rules(code).sort(), [
    'ecommerce-not-cleared', 'item-missing-id', 'item-price-not-number', 'item-quantity-invalid',
    'transaction-id-missing', 'value-not-number', 'value-without-currency',
  ]);
});

test('value: string numérico → arreglo a número; toFixed → Number(...)', () => {
  const code = "dataLayer.push({ event: 'view_item', ecommerce: { currency: 'USD', value: '9.90', items: [{ item_id: 'A', price: p.toFixed(2) }] } });";
  const value = findingFor(code, 'value-not-number');
  assert.equal(textOf(code, value), "'9.90'");
  assert.match(applyFix(code, value.fixes[0]), /value: 9\.9,/);
  const price = findingFor(code, 'item-price-not-number');
  assert.match(applyFix(code, price.fixes[0]), /price: Number\(p\.toFixed\(2\)\)/);
});

test('añadir currency respeta las comillas y el formato multilínea', () => {
  const code = `gtag("event", "add_to_cart", {
  value: 10,
  items: [{ item_id: "A" }]
});`;
  const finding = findingFor(code, 'value-without-currency');
  assert.equal(applyFix(code, finding.fixes[0]), `gtag("event", "add_to_cart", {
  value: 10,
  currency: "USD",
  items: [{ item_id: "A" }]
});`);
  const sameLine = "gtag('event', 'add_to_cart', { value: 10, items: [{ item_id: 'A' }] });";
  assert.match(applyFix(sameLine, findingFor(sameLine, 'value-without-currency').fixes[0]), /value: 10, currency: 'USD', items/);
});

test('la moneda del arreglo sale de la configuración', () => {
  const code = "gtag('event', 'add_to_cart', { value: 10, items: [{ item_id: 'A' }] });";
  const finding = analyze(code, 'javascript', { defaultCurrency: 'PEN' }).findings.find((candidate) => candidate.rule === 'value-without-currency');
  assert.match(applyFix(code, finding.fixes[0]), /currency: 'PEN'/);
});

test('currency en minúsculas → arreglo a mayúsculas', () => {
  const code = "gtag('event', 'view_item', { currency: 'pen', value: 1, items: [{ item_id: 'A' }] });";
  const finding = findingFor(code, 'currency-format');
  assert.match(applyFix(code, finding.fixes[0]), /currency: 'PEN'/);
});

test('inserta { ecommerce: null } con la misma sangría', () => {
  const code = `function track() {
  window.dataLayer.push({ event: 'view_item', ecommerce: { currency: 'USD', value: 1, items: [{ item_id: 'A' }] } });
}`;
  const finding = findingFor(code, 'ecommerce-not-cleared');
  assert.equal(applyFix(code, finding.fixes[0]), `function track() {
  window.dataLayer.push({ ecommerce: null });
  window.dataLayer.push({ event: 'view_item', ecommerce: { currency: 'USD', value: 1, items: [{ item_id: 'A' }] } });
}`);
});

test('la limpieza en el mismo push o en la sentencia anterior cuenta', () => {
  const sameCall = "dataLayer.push({ ecommerce: null }, { event: 'view_item', ecommerce: { currency: 'USD', value: 1, items: [{ item_id: 'A' }] } });";
  assert.deepEqual(rules(sameCall), []);
  // Dentro de un return no se sabe qué se envió antes: no se avisa.
  const inReturn = "const send = () => dataLayer.push({ event: 'view_item', ecommerce: { currency: 'USD', value: 1, items: [{ item_id: 'A' }] } });";
  assert.deepEqual(rules(inReturn), []);
});

test('evento de ecommerce sin objeto ecommerce, salvo con spread', () => {
  assert.deepEqual(rules("dataLayer.push({ event: 'add_to_cart', value: 1 });"), ['ecommerce-missing']);
  assert.deepEqual(rules("dataLayer.push({ event: 'add_to_cart', ...payload });"), []);
});

test('items vacío o ausente', () => {
  const ecommerce = "{ currency: 'USD', value: 1 }";
  assert.ok(rules(`dataLayer.push({ ecommerce: null }); dataLayer.push({ event: 'add_to_cart', ecommerce: ${ecommerce} });`).includes('items-missing'));
  assert.ok(rules("gtag('event', 'view_item_list', { items: [] });").includes('items-empty'));
  assert.ok(!rules("gtag('event', 'refund', { transaction_id: id });").includes('items-missing'));
});

test('transaction_id fijo en un purchase', () => {
  const code = "gtag('event', 'purchase', { transaction_id: 'T_12345', currency: 'USD', value: 1, items: [{ item_id: 'A', price: 1 }] });";
  assert.deepEqual(rules(code), ['transaction-id-hardcoded']);
});

test('value distinto de la suma de price × quantity', () => {
  const code = "gtag('event', 'purchase', { transaction_id: id, currency: 'USD', value: 30, items: [{ item_id: 'A', price: 10, quantity: 2 }] });";
  assert.deepEqual(rules(code), ['value-total-mismatch']);
});

test('nombres de evento: formato, longitud y prefijos reservados', () => {
  const format = findingFor("dataLayer.push({ event: 'Add To Cart' });", 'event-name-format');
  assert.equal(applyFix("dataLayer.push({ event: 'Add To Cart' });", format.fixes[0]), "dataLayer.push({ event: 'add_to_cart' });");
  assert.deepEqual(rules("dataLayer.push({ event: 'formSubmitSuccess' });"), []);
  assert.deepEqual(rules(`dataLayer.push({ event: '${'a'.repeat(41)}' });`), ['event-name-length']);
  assert.deepEqual(rules("dataLayer.push({ event: 'ga_custom' });"), ['event-name-reserved']);
  assert.deepEqual(rules("dataLayer.push({ event: 'gtm.click' });"), []);
  assert.deepEqual(rules('dataLayer.push({ event: 42 });'), ['event-not-string']);
});

test('valores undefined', () => {
  const finding = findingFor("dataLayer.push({ event: 'login', user: { id: undefined } });", 'undefined-value');
  assert.deepEqual(finding.params, { path: 'user.id' });
});

test('formato de Universal Analytics', () => {
  const code = "dataLayer.push({ event: 'productDetail', ecommerce: { detail: { products: [{ id: 'A' }] } } });";
  assert.deepEqual(rules(code), ['ua-ecommerce']);
});

test('parámetros obligatorios de la configuración', () => {
  const settings = { requiredParams: { login: ['method'], purchase: ['ecommerce.transaction_id'] } };
  assert.deepEqual(rules("dataLayer.push({ event: 'login' });", 'javascript', settings), ['required-param']);
  assert.deepEqual(rules("dataLayer.push({ event: 'login', method: 'google' });", 'javascript', settings), []);
});

test('reconoce las variantes de dataLayer y nombres propios', () => {
  const event = "{ event: 'add_to_cart', value: 1 }";
  for (const call of ['window.dataLayer.push', "window['dataLayer'].push", '(window.dataLayer = window.dataLayer || []).push', 'dataLayer?.push']) {
    assert.deepEqual(rules(`${call}(${event});`), ['ecommerce-missing'], call);
  }
  assert.deepEqual(rules(`shopLayer.push(${event});`), []);
  assert.deepEqual(rules(`shopLayer.push(${event});`, 'javascript', { dataLayerNames: ['shopLayer'] }), ['ecommerce-missing']);
  assert.deepEqual(rules(`items.push(${event});`), []);
});

test('comentarios de desactivación', () => {
  const code = "// taglupa-lint-disable-next-line ecommerce-missing\ndataLayer.push({ event: 'add_to_cart', value: 1 });";
  assert.deepEqual(rules(code), []);
  assert.deepEqual(rules("/* taglupa-lint-disable */\ndataLayer.push({ event: 'add_to_cart' });"), []);
  assert.deepEqual(rules("dataLayer.push({ event: 'add_to_cart' });", 'javascript', { disabledRules: ['ecommerce-missing'] }), []);
  // El arreglo «desactivar en esta línea» genera ese comentario.
  const original = "  dataLayer.push({ event: 'add_to_cart' });";
  const finding = findingFor(original, 'ecommerce-missing');
  const disabled = applyFix(original, finding.fixes.at(-1));
  assert.equal(disabled, "  // taglupa-lint-disable-next-line ecommerce-missing\n  dataLayer.push({ event: 'add_to_cart' });");
  assert.deepEqual(rules(disabled), []);
});

test('TypeScript y JSX', () => {
  const typescript = "const total: number = 1;\ndataLayer.push({ event: 'add_to_cart', ecommerce: { currency: 'USD', value: price.toFixed(2) as unknown as number, items: [] as Item[] } });";
  assert.ok(rules(typescript, 'typescript').includes('value-not-number'));
  const jsx = "export const Buy = () => <button onClick={() => dataLayer.push({ event: 'add_to_cart', value: 1 })}>Buy</button>;";
  const finding = findingFor(jsx, 'ecommerce-missing', 'javascriptreact');
  assert.ok(finding);
  // Dentro de JSX no se ofrece el comentario de desactivación (se vería como texto).
  assert.equal(finding.fixes.length, 0);
});

test('un archivo con errores de sintaxis no rompe el análisis', () => {
  const result = analyze('dataLayer.push({ event: ', 'javascript');
  assert.equal(result.parseFailed, true);
  assert.deepEqual(result.findings, []);
});

test('devuelve los eventos encontrados', () => {
  const { events } = analyze(GOOD_PURCHASE + "\ngtag('event', 'login', { method: 'google' });", 'javascript');
  assert.deepEqual(events.map((event) => `${event.kind}:${event.name}`), ['push:purchase', 'gtag:login']);
});
