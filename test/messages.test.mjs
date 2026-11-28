import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { languageFor, messageIds, translate } from '../src/messages.js';
import { RULES } from '../src/rules.js';
import { eventNamePrefix } from '../src/events.js';

test('inglés y español tienen los mismos textos', () => {
  assert.deepEqual(messageIds('es').sort(), messageIds('en').sort());
  for (const language of ['en', 'es']) {
    for (const rule of Object.keys(RULES)) assert.ok(messageIds(language).includes(rule), `${language}: falta ${rule}`);
  }
});

test('los textos usan los mismos parámetros en los dos idiomas', () => {
  const params = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const id of messageIds('en')) assert.deepEqual(params(translate(id, {}, 'es')), params(translate(id, {}, 'en')), id);
});

test('idioma según la configuración de VS Code', () => {
  assert.equal(languageFor('es'), 'es');
  assert.equal(languageFor('es-419'), 'es');
  assert.equal(languageFor('en-US'), 'en');
  assert.equal(languageFor('pt-br'), 'en');
  assert.equal(translate('items-missing', { name: 'purchase' }, 'es'), 'Falta el array "items": GA4 no registrará los productos de "purchase".');
});

test('package.nls de los dos idiomas tienen las mismas claves y todas se usan', () => {
  const english = JSON.parse(readFileSync(new URL('../package.nls.json', import.meta.url)));
  const spanish = JSON.parse(readFileSync(new URL('../package.nls.es.json', import.meta.url)));
  assert.deepEqual(Object.keys(spanish).sort(), Object.keys(english).sort());
  const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  for (const key of Object.keys(english)) assert.ok(manifest.includes(`%${key}%`), key);
});

test('autocompletado: detecta dónde va un nombre de evento', () => {
  assert.equal(eventNamePrefix("  event: 'add_"), 'add_');
  assert.equal(eventNamePrefix('dataLayer.push({ event: "'), '');
  assert.equal(eventNamePrefix("gtag('event', 'pur"), 'pur');
  assert.equal(eventNamePrefix("  name: 'add_"), null);
  assert.equal(eventNamePrefix("event: 'done', x: '"), null);
});
