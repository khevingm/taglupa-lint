// Genera snippets/ga4.json: un snippet «ga4-<evento>» por cada evento de ecommerce de GA4
// (con la limpieza { ecommerce: null } delante) más algunos de uso general.
import { writeFileSync } from 'node:fs';

const item = (indent) => [
  `${indent}{`,
  `${indent}  item_id: \${ITEM_ID},`,
  `${indent}  item_name: \${ITEM_NAME},`,
  `${indent}  price: \${PRICE},`,
  `${indent}  quantity: \${QUANTITY}`,
  `${indent}}`,
];

// Campos de ecommerce de cada evento, además de items.
const ECOMMERCE = {
  view_item_list: ['item_list_id: ${LIST_ID}', 'item_list_name: ${LIST_NAME}'],
  select_item: ['item_list_id: ${LIST_ID}', 'item_list_name: ${LIST_NAME}'],
  view_item: ['currency: ${CURRENCY}', 'value: ${VALUE}'],
  add_to_cart: ['currency: ${CURRENCY}', 'value: ${VALUE}'],
  remove_from_cart: ['currency: ${CURRENCY}', 'value: ${VALUE}'],
  view_cart: ['currency: ${CURRENCY}', 'value: ${VALUE}'],
  add_to_wishlist: ['currency: ${CURRENCY}', 'value: ${VALUE}'],
  begin_checkout: ['currency: ${CURRENCY}', 'value: ${VALUE}', 'coupon: ${COUPON}'],
  add_shipping_info: ['currency: ${CURRENCY}', 'value: ${VALUE}', 'shipping_tier: ${SHIPPING_TIER}'],
  add_payment_info: ['currency: ${CURRENCY}', 'value: ${VALUE}', 'payment_type: ${PAYMENT_TYPE}'],
  purchase: ['transaction_id: ${TRANSACTION_ID}', 'currency: ${CURRENCY}', 'value: ${VALUE}', 'tax: ${TAX}', 'shipping: ${SHIPPING}', 'coupon: ${COUPON}'],
  refund: ['transaction_id: ${TRANSACTION_ID}', 'currency: ${CURRENCY}', 'value: ${VALUE}'],
  view_promotion: ['promotion_id: ${PROMOTION_ID}', 'promotion_name: ${PROMOTION_NAME}', 'creative_name: ${CREATIVE_NAME}'],
  select_promotion: ['promotion_id: ${PROMOTION_ID}', 'promotion_name: ${PROMOTION_NAME}', 'creative_name: ${CREATIVE_NAME}'],
};
const DEFAULTS = {
  ITEM_ID: "'SKU_123'", ITEM_NAME: "'Product name'", PRICE: '10.00', QUANTITY: '1',
  LIST_ID: "'related_products'", LIST_NAME: "'Related products'", CURRENCY: "'USD'", VALUE: '10.00',
  COUPON: "''", SHIPPING_TIER: "'Ground'", PAYMENT_TYPE: "'Credit Card'", TRANSACTION_ID: 'orderId',
  TAX: '0', SHIPPING: '0', PROMOTION_ID: "'summer_sale'", PROMOTION_NAME: "'Summer sale'", CREATIVE_NAME: "'banner'",
};

// Numera los marcadores en orden de aparición: ${PRICE} → ${3:10.00}. Repetidos comparten número.
function numberPlaceholders(lines) {
  const numbers = new Map();
  return lines.map((line) => line.replace(/\$\{([A-Z_]+)\}/g, (match, name) => {
    if (!numbers.has(name)) numbers.set(name, numbers.size + 1);
    return `\${${numbers.get(name)}:${DEFAULTS[name]}}`;
  }));
}

const snippets = {};
for (const [event, fields] of Object.entries(ECOMMERCE)) {
  const lines = [
    'dataLayer.push({ ecommerce: null });',
    'dataLayer.push({',
    `  event: '${event}',`,
    '  ecommerce: {',
    ...fields.map((field) => `    ${field},`),
    '    items: [',
    ...item('      '),
    '    ]',
    '  }',
    '});',
    '$0',
  ];
  snippets[`GA4 ${event}`] = { prefix: [`ga4-${event}`, `dl-${event}`], description: `dataLayer.push: GA4 ${event} (TagLupa)`, body: numberPlaceholders(lines) };
}

snippets['GA4 custom event'] = {
  prefix: ['ga4-event', 'dl-event'],
  description: 'dataLayer.push: custom GA4 event (TagLupa)',
  body: ['dataLayer.push({', "  event: '${1:event_name}',", "  ${2:param_name}: ${3:'value'}", '});', '$0'],
};
snippets['GA4 clear ecommerce'] = {
  prefix: ['ga4-clear', 'dl-clear'],
  description: 'dataLayer.push({ ecommerce: null }) (TagLupa)',
  body: ['dataLayer.push({ ecommerce: null });', '$0'],
};
snippets['gtag event'] = {
  prefix: ['gtag-event'],
  description: "gtag('event', ...) (TagLupa)",
  body: ["gtag('event', '${1:event_name}', {", "  ${2:param_name}: ${3:'value'}", '});', '$0'],
};
snippets['dataLayer init'] = {
  prefix: ['dl-init'],
  description: 'window.dataLayer = window.dataLayer || [] (TagLupa)',
  body: ['window.dataLayer = window.dataLayer || [];', '$0'],
};

writeFileSync(new URL('../snippets/ga4.json', import.meta.url), JSON.stringify(snippets, null, 2) + '\n');
console.log(`snippets/ga4.json: ${Object.keys(snippets).length} snippets`);
