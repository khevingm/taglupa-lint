import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectIndex } from '../src/indexer/project-index.js';
import { buildGraph, layeredPositions } from '../src/graph-model.js';
import { inventoryCsv, inventoryJson, inventoryRows } from '../src/export.js';
import { PROJECT } from './fixtures/project.mjs';

function inventory() {
  const index = new ProjectIndex({ roots: ['/app'] });
  for (const [path, text] of Object.entries(PROJECT)) index.setFile(path, text);
  return index.build();
}
const relative = (path) => path.replace('/app/', '');

test('grafo: archivo → función → evento → emisor → destino', () => {
  const graph = buildGraph(inventory(), relative);
  const has = (source, target) => graph.edges.some((edge) => edge.source === source && edge.target === target);
  assert.ok(has('file:/app/src/pages/Login.jsx', 'function:/app/src/utils/tracking.js#trackLogin'));
  assert.ok(has('function:/app/src/utils/tracking.js#trackLogin', 'event:login'));
  assert.ok(has('event:login', 'emitter:/app/src/utils/tracking.js#sendToData'));
  assert.ok(has('emitter:/app/src/utils/tracking.js#sendToData', 'destination:dataLayer:dataLayer'));
  // Cadena de emisores: form_start → track() → sendToData()
  assert.ok(has('event:form_start', 'emitter:/app/src/hooks/useTracking.js#track'));
  assert.ok(has('emitter:/app/src/hooks/useTracking.js#track', 'emitter:/app/src/utils/tracking.js#sendToData'));
  // Las conexiones enlazadas solo por el nombre se marcan.
  assert.equal(graph.edges.find((edge) => edge.target === 'emitter:/app/src/hooks/useTracking.js#track').inferred, true);

  const destination = graph.nodes.find((node) => node.id === 'destination:dataLayer:dataLayer');
  assert.equal(destination.label, 'dataLayer (GTM-ABC123)');
  const file = graph.nodes.find((node) => node.id === 'file:/app/src/pages/Checkout.jsx');
  assert.equal(file.path, 'src/pages/Checkout.jsx');
  assert.equal(file.tags.length, 3);
});

test('grafo: columnas y posiciones sin solaparse', () => {
  const graph = buildGraph(inventory(), relative);
  const column = (id) => graph.nodes.find((node) => node.id === id).column;
  assert.equal(column('file:/app/src/pages/Login.jsx'), 0);
  assert.equal(column('event:login'), 2);
  // track() va antes que sendToData() en el recorrido.
  assert.ok(column('emitter:/app/src/hooks/useTracking.js#track') < column('emitter:/app/src/utils/tracking.js#sendToData'));
  assert.equal(column('destination:gtag'), graph.columns - 1);

  const positions = layeredPositions(graph);
  const seen = new Set();
  for (const node of graph.nodes) {
    const key = `${positions[node.id].x},${positions[node.id].y}`;
    assert.ok(!seen.has(key), `dos nodos en ${key}`);
    seen.add(key);
  }
});

test('exportación CSV y JSON', () => {
  const data = inventory();
  const rows = inventoryRows(data, relative);
  const purchase = rows.find((row) => row.event === 'purchase');
  assert.equal(purchase.file, 'src/pages/Checkout.jsx');
  assert.equal(purchase.entry_function, 'sendEcommerce');
  assert.equal(purchase.path, 'sendEcommerce > dataLayer (GTM-ABC123)');
  const login = rows.find((row) => row.event === 'login');
  assert.equal(login.called_from, 'src/pages/Login.jsx:6');

  const csv = inventoryCsv(data, relative);
  assert.match(csv, /^event,dynamic_expression,file,line,/);
  assert.equal(csv.trim().split('\r\n').length, rows.length + 1);
  // Celdas con separadores van entre comillas.
  assert.match(inventoryCsv(data, relative, ';'), /"ecommerce\.currency \| ecommerce\.value \| ecommerce\.items"|ecommerce\.currency \| ecommerce\.value/);

  const json = JSON.parse(inventoryJson(data, relative));
  assert.equal(json.tags.length, data.tags.length);
  assert.ok(json.tags.every((tag) => !tag.file.startsWith('/app/')));
  assert.ok(json.emitters.some((emitter) => emitter.id === 'src/utils/tracking.js#sendToData'));
});
