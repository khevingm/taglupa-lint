import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectIndex, aliasesFromConfig, parseJsonc } from '../src/indexer/project-index.js';
import { PROJECT } from './fixtures/project.mjs';

function buildProject(files = PROJECT, options = {}) {
  const index = new ProjectIndex({ roots: ['/app'], ...options });
  for (const [path, text] of Object.entries(files)) index.setFile(path, text);
  return index.build();
}

const byEvent = (inventory, event) => inventory.tags.filter((tag) => tag.event === event);
const chainNames = (tag) => tag.chain.map((key) => key.split('#').at(-1));

test('encuentra todos los tageos del proyecto', () => {
  const inventory = buildProject();
  const events = inventory.tags.map((tag) => tag.event ?? (tag.data ? '(data)' : `(dyn:${tag.expression})`)).sort();
  assert.deepEqual(events, [
    '(data)', '(dyn:eventName)', 'begin_checkout', 'form_start', 'login', 'page_view', 'purchase', 'select_promotion', 'shop_checkout', 'sign_up',
  ]);
  assert.ok(!inventory.tags.some((tag) => tag.file === '/app/src/unrelated.js'));
});

test('cada tageo dice de qué función viene y dónde está', () => {
  const inventory = buildProject();
  const [purchase] = byEvent(inventory, 'purchase');
  assert.equal(purchase.file, '/app/src/pages/Checkout.jsx');
  assert.equal(purchase.line, 7);
  assert.deepEqual(chainNames(purchase), ['sendEcommerce']);
  assert.equal(purchase.destination, 'dataLayer:dataLayer');
  assert.ok(purchase.keys.includes('ecommerce.transaction_id'));

  // Constante de un enum de TypeScript importada con alias.
  assert.deepEqual(chainNames(byEvent(inventory, 'begin_checkout')[0]), ['sendEcommerce']);

  // Export default con otro nombre al importarlo, a otro dataLayer.
  const [shop] = byEvent(inventory, 'shop_checkout');
  assert.deepEqual(chainNames(shop), ['trackShop']);
  assert.equal(shop.destination, 'dataLayer:dataLayerShop');
  assert.ok(shop.keys.includes('step'));
});

test('helpers que llaman a otros helpers (hook → sendToData)', () => {
  const inventory = buildProject();
  const [formStart] = byEvent(inventory, 'form_start');
  assert.equal(formStart.file, '/app/src/pages/Login.jsx');
  assert.deepEqual(chainNames(formStart), ['track', 'sendToData']);
  // `track` sale de desestructurar el hook: se enlaza por el nombre.
  assert.equal(formStart.inferred, true);
  assert.ok(formStart.keys.includes('event_data.section'));
});

test('una función con el evento fijo: el tageo está dentro y se sabe desde dónde se llama', () => {
  const inventory = buildProject();
  const [login] = byEvent(inventory, 'login');
  assert.equal(login.file, '/app/src/utils/tracking.js');
  assert.deepEqual(chainNames(login), ['sendToData']);
  assert.equal(login.owner.name, 'trackLogin');
  assert.deepEqual(login.owner.exported, ['trackLogin']);
  assert.deepEqual(login.owner.calledFrom.map((call) => `${call.file}:${call.line}`), ['/app/src/pages/Login.jsx:6']);
});

test('nombres dinámicos, datos sin evento, gtag y librerías', () => {
  const inventory = buildProject();
  const dynamic = inventory.tags.find((tag) => tag.dynamic);
  assert.equal(dynamic.expression, 'eventName');
  assert.equal(dynamic.file, '/app/src/pages/Login.jsx');

  const data = inventory.tags.find((tag) => tag.data);
  assert.deepEqual(data.keys, ['user_id']);

  const [signUp] = byEvent(inventory, 'sign_up');
  assert.equal(signUp.destination, 'gtag');
  assert.deepEqual(signUp.chain, []);

  const [promo] = byEvent(inventory, 'select_promotion');
  assert.deepEqual(promo.chain, ['lib:@next/third-parties']);
});

test('emisores y destinos', () => {
  const inventory = buildProject();
  const emitters = Object.fromEntries(inventory.emitters.map((emitter) => [emitter.name, emitter]));
  assert.deepEqual(Object.keys(emitters).sort(), ['@next/third-parties', 'sendEcommerce', 'sendToData', 'track', 'trackShop'].sort());
  assert.deepEqual(emitters.sendToData.exported, ['sendToData']);
  assert.deepEqual(emitters.sendToData.next, ['dataLayer:dataLayer']);
  assert.equal(emitters.track.next[0], '/app/src/hooks/useTracking.js#sendToData'.replace('hooks/useTracking', 'utils/tracking'));
  assert.equal(emitters.trackShop.file, '/app/src/shop/analytics.ts');

  const destinations = Object.fromEntries(inventory.destinations.map((destination) => [destination.id, destination]));
  assert.deepEqual(destinations['dataLayer:dataLayer'].containers, ['GTM-ABC123']);
  assert.deepEqual(destinations['dataLayer:dataLayerShop'].containers, ['GTM-XYZ789']);
  assert.deepEqual(destinations.gtag.measurementIds, ['G-TEST123']);
});

test('los avisos del lint se asocian a los tageos directos', () => {
  const inventory = buildProject({ '/app/a.js': "dataLayer.push({ event: 'add_to_cart', value: '1' });" });
  assert.deepEqual(inventory.tags[0].problems, { errors: 1, warnings: 0 });
});

test('alias de tsconfig y CommonJS', () => {
  const config = parseJsonc(`{
    // comentario
    "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["./lib/*"], }, },
  }`);
  const aliases = aliasesFromConfig(config, '/repo');
  assert.deepEqual(aliases[0], { prefix: '@lib/', exact: false, targets: ['/repo/lib/'] });
  const inventory = buildProject({
    '/repo/lib/track.js': 'function send(name, params) { gtag("event", name, params); }\nmodule.exports = { send };',
    '/repo/app.js': "const { send } = require('@lib/track');\nsend('share', { method: 'x' });",
  }, { aliases, roots: ['/repo'] });
  assert.equal(inventory.tags.length, 1);
  assert.equal(inventory.tags[0].event, 'share');
  assert.equal(inventory.tags[0].inferred, false);
});

test('HTML con funciones globales entre scripts', () => {
  const inventory = buildProject({
    '/site/js/track.js': 'function track(name, data) { window.dataLayer.push(Object.assign({ event: name }, data)); }\nfunction send(name) { window.dataLayer.push({ event: name }); }',
    '/site/index.html': '<button onclick="x()"></button><script>send("newsletter_signup");</script>',
  });
  const newsletter = inventory.tags.find((tag) => tag.event === 'newsletter_signup');
  assert.equal(newsletter.file, '/site/index.html');
  assert.deepEqual(chainNames(newsletter), ['send']);
  assert.equal(newsletter.inferred, true);
  // track() no se llama desde ningún sitio: su push cuenta como tageo con nombre dinámico.
  const unused = inventory.tags.find((tag) => tag.dynamic);
  assert.deepEqual([unused.file, unused.expression], ['/site/js/track.js', 'name']);
  assert.equal(inventory.tags.length, 2);
});

test('recursión y llamadas a sí mismo no cuelgan el índice', () => {
  const inventory = buildProject({
    '/r/a.js': 'export function a(name) { if (name) b(name); dataLayer.push({ event: name }); }\nexport function b(name) { a(name); }\na("loop_event");',
  });
  assert.ok(byEvent(inventory, 'loop_event').length >= 1);
});
