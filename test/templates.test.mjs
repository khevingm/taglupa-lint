// JS dentro de <script> en HTML, Vue, Svelte, Astro y plantillas de servidor (PHP, Liquid, Blade…).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, maskTemplateTags } from '../src/analyzer.js';

const rules = (code, languageId) => analyze(code, languageId).findings.map((finding) => finding.rule);

test('HTML: analiza los <script> y conserva las posiciones', () => {
  const code = `<!doctype html>
<p>Hola</p>
<script type="application/ld+json">{ "event": "add_to_cart" }</script>
<script>
  dataLayer.push({ event: 'add_to_cart', value: 1 });
</script>`;
  const [finding] = analyze(code, 'html').findings;
  assert.equal(finding.rule, 'ecommerce-missing');
  assert.equal(code.slice(finding.start, finding.end), "'add_to_cart'");
});

test('Vue y Svelte con lang="ts"', () => {
  const vue = `<template><button @click="buy">Buy</button></template>
<script setup lang="ts">
const buy = (price: number): void => {
  dataLayer.push({ event: 'add_to_cart', ecommerce: { currency: 'USD', value: price.toFixed(2), items: [{ item_id: 'A' }] } });
};
</script>`;
  assert.ok(rules(vue, 'vue').includes('value-not-number'));
  const svelte = "<script lang=\"ts\">\n  let total: number = 1;\n  gtag('event', 'add_to_cart', { value: total });\n</script>\n<button>Buy</button>";
  assert.deepEqual(rules(svelte, 'svelte'), ['items-missing', 'value-without-currency']);
});

test('Astro: frontmatter', () => {
  const astro = "---\nconst id: string = 'x';\ngtag('event', 'login', { method: undefined });\n---\n<h1>Hi</h1>";
  assert.deepEqual(rules(astro, 'astro'), ['undefined-value']);
});

test('Liquid: los valores de plantilla son desconocidos, no fijos', () => {
  const code = `<script>
  dataLayer.push({ ecommerce: null });
  dataLayer.push({
    event: 'purchase',
    ecommerce: {
      transaction_id: '{{ order.name }}',
      value: {{ checkout.total_price | money_without_currency }},
      currency: '{{ shop.currency }}',
      items: [
        {% for line in checkout.line_items %}
        { item_id: '{{ line.sku }}', price: {{ line.final_price }} },
        {% endfor %}
      ]
    }
  });
</script>`;
  assert.deepEqual(rules(code, 'liquid'), []);
});

test('Liquid: un total entre comillas es un string', () => {
  const code = "<script>gtag('event', 'add_to_cart', { currency: 'USD', value: '{{ total }}', items: [{ item_id: 'A' }] });</script>";
  assert.deepEqual(rules(code, 'liquid'), ['value-not-number']);
});

test('PHP y Blade', () => {
  const php = `<script>
<?php if ($order): ?>
gtag('event', 'purchase', { transaction_id: '<?= $order->id ?>', currency: 'PEN', value: <?php echo $order->total; ?>, items: [{ item_id: 'A' }] });
<?php endif; ?>
</script>`;
  assert.deepEqual(rules(php, 'php'), []);
  const blade = "<script>{{-- comentario --}}\ngtag('event', 'purchase', { transaction_id: '{{ $order->id }}', currency: 'pen', value: {!! $total !!}, items: [{ item_id: 'A' }] });</script>";
  assert.deepEqual(rules(blade, 'blade'), ['currency-format']);
});

test('maskTemplateTags conserva la longitud', () => {
  const code = "value: {{ total }}, {% if x %}\n<?= $id ?>";
  const masked = maskTemplateTags(code);
  assert.equal(masked.length, code.length);
  assert.equal(masked.split('\n').length, 2);
  assert.match(masked, /^value: ǂ+, +\nǂ+$/);
});
