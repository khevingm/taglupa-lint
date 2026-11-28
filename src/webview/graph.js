// Script del panel del grafo (corre dentro del Webview, no en Node). Se empaqueta con Cytoscape en dist/graph.js.
// Todo el texto se inserta con textContent: nada de innerHTML con datos del proyecto.
import cytoscape from 'cytoscape';
import { NODE_TYPES, buildGraph, layeredPositions } from '../graph-model.js';

const vscode = acquireVsCodeApi();
const saved = vscode.getState() || {};
const state = {
  layout: saved.layout || 'layered',
  hiddenTypes: new Set(saved.hiddenTypes || []),
  onlyProblems: Boolean(saved.onlyProblems),
  selected: null,
};
let cy = null;
let view3d = null; // vista 3D (dist/graph3d.js, se carga al elegir «3D»)
let loading3d = null;
let pendingFocus = null;
// El nonce del script permite cargar dist/graph3d.js con la misma CSP.
const scriptNonce = document.currentScript?.nonce || '';
let graph = null;
let inventory = null;
let strings = {};
let tagsById = new Map();
let emittersById = new Map();
let relative = {};

const element = (id) => document.getElementById(id);
const persist = () => vscode.setState({ layout: state.layout, hiddenTypes: [...state.hiddenTypes], onlyProblems: state.onlyProblems });
const format = (template, params) => String(template || '').replace(/\{(\w+)\}/g, (match, name) => (params[name] !== undefined ? params[name] : match));

function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ── Colores del tema de VS Code ───────────────────────────────

// Lista completa de fuentes del tema (no solo la primera: si no está instalada, p. ej. «Segoe WPC»,
// el lienzo caería en una fuente con serifa). Cytoscape solo acepta letras, números, «-», espacios y
// comillas dobles en font-family: las fuentes con otros caracteres se descartan.
function fontStack(family) {
  const fonts = family
    .split(',')
    .map((font) => font.trim().replace(/'/g, '"'))
    .filter((font) => /^[\w\- "]+$/.test(font));
  if (!fonts.some((font) => /^(sans-serif|system-ui)$/.test(font))) fonts.push('sans-serif');
  return fonts.join(', ');
}

function themeColors() {
  const style = getComputedStyle(document.body);
  const read = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  return {
    file: read('--vscode-charts-blue', '#3794ff'),
    function: read('--vscode-charts-purple', '#b180d7'),
    event: read('--vscode-charts-orange', '#d18616'),
    emitter: read('--vscode-charts-green', '#89d185'),
    destination: read('--vscode-charts-yellow', '#cca700'),
    foreground: read('--vscode-editor-foreground', '#cccccc'),
    background: read('--vscode-editor-background', '#1e1e1e'),
    line: read('--vscode-editorLineNumber-foreground', '#858585'),
    error: read('--vscode-errorForeground', '#f14c4c'),
    warning: read('--vscode-editorWarning-foreground', '#cca700'),
    focus: read('--vscode-focusBorder', '#007fd4'),
    font: fontStack(read('--vscode-font-family', 'sans-serif')),
    dim: read('--vscode-disabledForeground', '#5a5a5a'),
  };
}

// Iconos de cada tipo de nodo (SVG en data URI; la CSP del panel permite img-src data:).
const ICON_PATHS = {
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  function: '<path d="M9 20c-2 0-3-1-3-3v-2.5c0-1-.8-2-2-2.5 1.2-.5 2-1.5 2-2.5V7c0-2 1-3 3-3"/><path d="M15 4c2 0 3 1 3 3v2.5c0 1 .8 2 2 2.5-1.2.5-2 1.5-2 2.5V17c0 2-1 3-3 3"/>',
  event: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  emitter: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  destination: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
};
const iconCache = new Map();
function icon(type, color) {
  const key = `${type}:${color}`;
  if (!iconCache.has(key)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[type] || ''}</svg>`;
    iconCache.set(key, `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
  }
  return iconCache.get(key);
}

function stylesheet(colors) {
  const typeColor = (node) => colors[node.data('type')] || colors.foreground;
  const endColor = (edge, end) => colors[edge[end]().data('type')] || colors.line;
  return [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        width: (node) => Math.max(84, node.data('label').length * 7 + 48),
        height: 32,
        label: 'data(label)',
        'font-family': colors.font,
        'font-size': 12,
        'font-weight': 500,
        color: colors.foreground,
        'text-valign': 'center',
        'text-halign': 'center',
        'text-margin-x': 9,
        'background-color': typeColor,
        'background-opacity': 0.13,
        'background-image': (node) => icon(node.data('type'), typeColor(node)),
        'background-width': 14,
        'background-height': 14,
        'background-position-x': 13,
        'background-position-y': '50%',
        'background-clip': 'none',
        'background-fit': 'none',
        'border-width': 1.5,
        'border-color': typeColor,
        'border-opacity': 0.85,
        // Halo (brillo) al pasar el mouse o seleccionar.
        'underlay-color': typeColor,
        'underlay-padding': 0,
        'underlay-opacity': 0,
        'underlay-shape': 'round-rectangle',
        'transition-property': 'opacity, underlay-opacity, underlay-padding, border-width',
        'transition-duration': 180,
        'transition-timing-function': 'ease-out',
      },
    },
    { selector: 'node[type = "event"]', style: { 'font-weight': 600 } },
    { selector: 'node[type = "destination"]', style: { height: 38, 'font-weight': 600, 'background-opacity': 0.24, 'border-width': 2 } },
    { selector: 'node[type = "file"]', style: { 'background-opacity': 0.07 } },
    { selector: 'node[?dynamic]', style: { 'border-style': 'dashed' } },
    { selector: 'node[problem = "warning"]', style: { 'border-color': colors.warning, 'border-width': 2.5, 'border-opacity': 1 } },
    { selector: 'node[problem = "error"]', style: { 'border-color': colors.error, 'border-width': 2.5, 'border-opacity': 1 } },
    { selector: 'node.hover', style: { 'underlay-opacity': 0.22, 'underlay-padding': 6 } },
    { selector: 'node:selected', style: { 'underlay-opacity': 0.35, 'underlay-padding': 9, 'underlay-color': colors.focus, 'border-color': colors.focus, 'border-width': 2 } },
    {
      selector: 'edge',
      style: {
        width: (edge) => Math.min(5, 1.2 + Math.log2(edge.data('count')) * 0.8),
        // Degradado del color del origen al del destino.
        'line-fill': 'linear-gradient',
        'line-gradient-stop-colors': (edge) => `${endColor(edge, 'source')} ${endColor(edge, 'target')}`,
        'line-gradient-stop-positions': '0% 100%',
        'target-arrow-color': (edge) => endColor(edge, 'target'),
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.75,
        'curve-style': 'bezier',
        opacity: 0.5,
        'transition-property': 'opacity, width',
        'transition-duration': 180,
      },
    },
    { selector: 'edge[?inferred]', style: { 'line-style': 'dashed', 'line-dash-pattern': [3, 4] } },
    { selector: 'edge.hover', style: { opacity: 0.9 } },
    { selector: '.faded', style: { opacity: 0.08 } },
    // Las conexiones iluminadas «fluyen» (el desplazamiento del trazo se anima en animateFlow).
    { selector: 'edge.highlighted', style: { opacity: 1, 'line-style': 'dashed', 'line-dash-pattern': [8, 5], width: (edge) => Math.min(6, 2 + Math.log2(edge.data('count')) * 0.8) } },
  ];
}

// ── Construcción ──────────────────────────────────────────────

function render(message) {
  inventory = message.inventory;
  strings = message.strings || {};
  relative = message.relative || {};
  tagsById = new Map(inventory.tags.map((tag) => [tag.id, tag]));
  emittersById = new Map(inventory.emitters.map((emitter) => [emitter.id, emitter]));
  graph = buildGraph(inventory, (path) => relative[path] || path, strings);
  setupToolbar();

  element('empty').hidden = graph.nodes.length > 0;
  element('empty').textContent = strings['graph.empty'] || '';
  const files = new Set(inventory.tags.map((tag) => tag.file));
  element('stats').textContent = format(strings.scanned, { tags: inventory.tags.length, files: files.size });

  const positions = layeredPositions(graph);
  const elements = [
    ...graph.nodes.map((node) => ({
      group: 'nodes',
      data: { ...node, problem: node.errors ? 'error' : node.warnings ? 'warning' : 'ok' },
      position: positions[node.id],
    })),
    ...graph.edges.map((edge) => ({ group: 'edges', data: edge })),
  ];

  const previousViewport = cy ? { zoom: cy.zoom(), pan: cy.pan() } : null;
  if (cy) cy.destroy();
  const large = elements.length > 800;
  cy = cytoscape({
    container: element('graph'),
    elements,
    style: stylesheet(themeColors()),
    layout: { name: 'preset' },
    // Zoom con la sensibilidad normal de la rueda (antes 0.25: lento). En mapas grandes, mientras se
    // mueve la vista se dibuja una imagen en caché: zoom fluido.
    minZoom: 0.05,
    maxZoom: 4,
    textureOnViewport: large,
    hideEdgesOnViewport: elements.length > 3000,
    motionBlur: !large,
  });
  bindGraphEvents();
  applyLayout(previousViewport ? 'keep' : 'intro');
  if (previousViewport && state.layout === 'layered') cy.viewport(previousViewport);
  syncGrid();
  applyFilters();
  if (state.selected && cy.getElementById(state.selected).nonempty()) select(cy.getElementById(state.selected));
  if (pendingFocus) {
    focusNode(pendingFocus);
    pendingFocus = null;
  }
  if (state.layout === '3d') show3d(true);
  else vscode.postMessage({ type: 'rendered', mode: '2d', nodes: cy.nodes().length, edges: cy.edges().length });
}

// mode: 'intro' (primera vez: entrada animada), 'keep' (actualización: sin mover la vista) o
// undefined (cambio de vista: transición animada).
function applyLayout(mode) {
  element('layout-layered').classList.toggle('active', state.layout === 'layered');
  element('layout-network').classList.toggle('active', state.layout === 'network');
  element('layout-3d').classList.toggle('active', state.layout === '3d');
  element('rotate').hidden = state.layout !== '3d';
  element('graph').hidden = state.layout === '3d';
  element('grid').hidden = state.layout === '3d';
  element('graph3d').hidden = state.layout !== '3d';
  if (state.layout === '3d') {
    show3d(false);
    return;
  }
  dispose3d();
  const animate = mode === undefined && !reducedMotion();
  if (state.layout === 'layered') {
    const positions = layeredPositions(graph);
    if (animate) {
      cy.edges().style({ 'curve-style': 'bezier' });
      const layout = cy.layout({ name: 'preset', positions: (node) => positions[node.id()], animate: true, animationDuration: 550, animationEasing: 'ease-in-out-cubic', fit: true, padding: 48 });
      layout.one('layoutstop', layeredCurves);
      layout.run();
    } else {
      cy.nodes().positions((node) => positions[node.id()]);
      layeredCurves();
      if (mode !== 'keep') cy.fit(undefined, 48);
    }
  } else {
    cy.edges().style({ 'curve-style': 'bezier' });
    // Red libre: los nodos conectados se atraen y el resto se repele (agrupa por afinidad).
    const layout = cy.layout({ name: 'cose', animate: animate ? 'end' : false, animationDuration: 650, animationEasing: 'ease-in-out-cubic', randomize: true, nodeDimensionsIncludeLabels: true, nodeRepulsion: () => 90000, nodeOverlap: 80, idealEdgeLength: () => 60, edgeElasticity: () => 200, gravity: 3, numIter: 3000, padding: 48, fit: true, componentSpacing: 80 });
    // Con pocos nodos muy separados, «ajustar» deja las etiquetas ilegibles: zoom mínimo.
    layout.one('layoutstop', () => {
      if (cy.zoom() < 0.5) cy.animate({ zoom: { level: 0.5, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } }, duration: animate ? 250 : 0 });
    });
    layout.run();
  }
  if (mode === 'intro') intro();
}

// Curvas horizontales (como un diagrama de flujo): se leen mejor que líneas rectas o en ángulo.
function layeredCurves() {
  cy.batch(() => cy.edges().style({ 'curve-style': 'unbundled-bezier', 'control-point-distances': (edge) => curveOffset(edge), 'control-point-weights': [0.5], 'edge-distances': 'node-position' }));
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Entrada: los nodos aparecen por columnas (de izquierda a derecha) y la vista se acerca suavemente.
function intro() {
  if (reducedMotion() || cy.elements().length > 1500) return;
  const target = { zoom: cy.zoom(), pan: { ...cy.pan() } };
  cy.batch(() => {
    cy.elements().style('opacity', 0);
    cy.zoom({ level: target.zoom * 0.88, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  });
  cy.animate({ zoom: target.zoom, pan: target.pan }, { duration: 900, easing: 'ease-out-cubic' });
  const columns = Math.max(1, graph.columns);
  cy.nodes().forEach((node, index) => {
    const delay = (state.layout === 'layered' ? node.data('column') * 110 : (index % 12) * 35) + (index % 7) * 14;
    node.delay(delay).animate({ style: { opacity: 1 } }, { duration: 420, easing: 'ease-out-cubic', complete: () => node.removeStyle('opacity') });
  });
  cy.edges().forEach((edge) => {
    const delay = (state.layout === 'layered' ? edge.target().data('column') * 110 : 300) + 120;
    edge.delay(Math.min(delay, columns * 110 + 200)).animate({ style: { opacity: 0.5 } }, { duration: 500, easing: 'ease-out-cubic', complete: () => edge.removeStyle('opacity') });
  });
}

// Desplazamiento del trazo de las conexiones iluminadas: efecto de flujo hacia el destino.
let dashOffset = 0;
function animateFlow() {
  if (cy && !document.hidden && state.layout !== '3d' && !reducedMotion()) {
    const edges = cy.edges('.highlighted');
    if (edges.nonempty()) {
      dashOffset = (dashOffset - 0.6) % 1300;
      edges.style('line-dash-offset', dashOffset);
    }
  }
  requestAnimationFrame(animateFlow);
}
requestAnimationFrame(animateFlow);

// Cuadrícula de puntos del fondo: se mueve y escala con el mapa.
function syncGrid() {
  const grid = element('grid');
  if (!cy || !grid) return;
  const size = 26 * cy.zoom();
  const pan = cy.pan();
  grid.style.backgroundSize = `${size}px ${size}px`;
  grid.style.backgroundPosition = `${pan.x}px ${pan.y}px`;
  grid.style.opacity = String(Math.max(0, Math.min(1, (cy.zoom() - 0.25) * 2)));
}

// Desplazamiento de la curva: cero si la línea es horizontal; pequeño y alternado si sube o baja,
// para que las líneas que salen del mismo nodo no se monten.
function curveOffset(edge) {
  const source = edge.source().position();
  const target = edge.target().position();
  const dy = target.y - source.y;
  if (Math.abs(dy) < 1) return 0;
  return Math.max(-40, Math.min(40, dy * 0.15)) * (target.x >= source.x ? 1 : -1);
}

function bindGraphEvents() {
  cy.on('tap', 'node', (event) => select(event.target, { frame: true }));
  cy.on('tap', (event) => {
    if (event.target === cy) clearSelection();
  });
  cy.on('dbltap', 'node', (event) => openNode(event.target.data()));
  cy.on('mouseover', 'node', (event) => {
    cy.container().style.cursor = 'pointer';
    event.target.addClass('hover');
    event.target.connectedEdges().addClass('hover');
  });
  cy.on('mouseout', 'node', (event) => {
    cy.container().style.cursor = '';
    event.target.removeClass('hover');
    event.target.connectedEdges().removeClass('hover');
  });
  cy.on('viewport', syncGrid);
}

// ── Selección y detalle ───────────────────────────────────────

// Ilumina lo que comparte tageos con el nodo: es más preciso que «todo lo conectado».
function select(node, options = {}) {
  state.selected = node.id();
  const tags = new Set(node.data('tags'));
  cy.batch(() => {
    cy.elements().addClass('faded').removeClass('highlighted');
    const edges = cy.edges().filter((edge) => edge.data('tags').some((id) => tags.has(id)));
    edges.removeClass('faded').addClass('highlighted');
    edges.connectedNodes().removeClass('faded');
    node.removeClass('faded');
  });
  if (options.frame && state.layout !== '3d') frameVisible(cy.elements().not('.faded'));
  if (view3d) {
    const edges = graph.edges.filter((edge) => edge.tags.some((id) => tags.has(id)));
    view3d.highlight([node.id(), ...edges.flatMap((edge) => [edge.source, edge.target])], edges.map((edge) => edge.id));
  }
  showDetails(node.data());
}

function focusNode(id) {
  const node = cy.getElementById(id);
  if (node.empty()) return;
  select(node);
  if (state.layout === '3d') view3d?.focusNode(id);
  else cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), 1), duration: 300 });
}

// Encuadra los elementos en la zona libre a la izquierda del panel de detalle.
function frameVisible(elements) {
  if (elements.empty()) return;
  const panelWidth = Math.min(370, window.innerWidth * 0.45) + 28;
  const width = Math.max(200, cy.width() - panelWidth);
  const box = elements.boundingBox();
  const padding = 60;
  const zoom = Math.min(1.6, Math.max(cy.minZoom(), Math.min((width - padding * 2) / Math.max(1, box.w), (cy.height() - padding * 2) / Math.max(1, box.h))));
  const pan = { x: width / 2 - (box.x1 + box.w / 2) * zoom, y: cy.height() / 2 - (box.y1 + box.h / 2) * zoom };
  if (reducedMotion()) cy.viewport({ zoom, pan });
  else cy.animate({ zoom, pan }, { duration: 450, easing: 'ease-in-out-cubic' });
}

function selectById(id) {
  const node = cy.getElementById(id);
  if (node.nonempty()) select(node);
}

function clearSelection() {
  state.selected = null;
  cy.elements().unselect().removeClass('faded highlighted');
  view3d?.highlight(null);
  element('details').hidden = true;
  applySearch();
}

const TYPE_LABEL = { file: 'graph.file', function: 'graph.function', event: 'graph.event', emitter: 'graph.emitter', destination: 'graph.destination' };

function showDetails(data) {
  const panel = element('details');
  panel.replaceChildren();
  panel.hidden = false;

  const close = create('button', 'close', '×');
  close.type = 'button';
  close.title = 'Esc';
  close.addEventListener('click', clearSelection);
  panel.append(close);

  panel.append(create('div', `kind kind-${data.type}`, strings[data.library ? 'graph.library' : TYPE_LABEL[data.type]] || data.type));
  panel.append(create('h2', null, data.label));
  if (data.path) {
    const path = create('a', 'path', data.path);
    path.href = '#';
    path.addEventListener('click', (event) => {
      event.preventDefault();
      openNode(data);
    });
    panel.append(path);
  }
  if (data.exported?.length) panel.append(create('div', 'badge', `export ${data.exported.join(', ')}`));
  const problems = [];
  if (data.errors) problems.push(format(strings.errors, { count: data.errors }));
  if (data.warnings) problems.push(format(strings.warnings, { count: data.warnings }));
  if (problems.length) panel.append(create('div', data.errors ? 'problems error' : 'problems warning', problems.join(' · ')));

  panel.append(create('h3', null, `${strings['graph.tags'] || 'Tags'} (${data.tags.length})`));
  const list = create('ul', 'tags');
  for (const tagId of data.tags) {
    const tag = tagsById.get(tagId);
    if (!tag) continue;
    const item = create('li');
    const link = create('a', 'tag-link');
    link.href = '#';
    link.append(create('span', 'tag-event', tag.event || (tag.data ? strings.data : `ƒ ${tag.expression || '?'}`)));
    link.append(create('span', 'tag-location', `${relative[tag.file] || tag.file}:${tag.line}`));
    link.addEventListener('click', (event) => {
      event.preventDefault();
      vscode.postMessage({ type: 'open', file: tag.file, start: tag.start });
    });
    item.append(link);
    const chain = tag.chain.map((key) => {
      const emitter = emittersById.get(key);
      return emitter?.kind === 'library' ? emitter.name : `${emitter?.name || key.split('#').at(-1)}()`;
    });
    const via = [];
    if (tag.owner) via.push(format(strings.inside, { name: tag.owner.name }));
    if (chain.length) via.push(format(strings.via, { chain: chain.join(' → ') }));
    if (via.length) item.append(create('div', 'tag-via', via.join(' · ')));
    if (tag.keys.length) item.append(create('div', 'tag-keys', tag.keys.join(', ')));
    if (tag.inferred) item.append(create('div', 'tag-inferred', strings.inferred));
    list.append(item);
  }
  panel.append(list);
}

function openNode(data) {
  if (data.type === 'event' || data.type === 'destination') {
    const tag = tagsById.get(data.tags[0]);
    if (tag) vscode.postMessage({ type: 'open', file: tag.file, start: tag.start });
    return;
  }
  if (data.file) vscode.postMessage({ type: 'open', file: data.file, start: data.start || 0 });
}

// ── Barra de herramientas, búsqueda y filtros ─────────────────

let toolbarReady = false;

function setupToolbar() {
  element('search').placeholder = strings['graph.search'] || '';
  element('layout-layered').textContent = strings['graph.layered'] || 'Layers';
  element('layout-network').textContent = strings['graph.network'] || 'Network';
  element('fit').textContent = strings['graph.fit'] || 'Fit';
  element('layout-3d').textContent = '3D';
  element('rotate').textContent = strings['graph.rotate'] || 'Rotate';
  element('rotate').classList.toggle('active', Boolean(state.rotate));
  element('only-problems-label').textContent = strings['graph.onlyProblems'] || '';
  element('hint').textContent = strings['graph.hint'] || '';
  element('only-problems').checked = state.onlyProblems;

  const filters = element('filters');
  filters.replaceChildren();
  const labels = { file: 'graph.files', function: 'graph.functions', event: 'graph.events', emitter: 'graph.emitters', destination: 'graph.destinations' };
  for (const type of NODE_TYPES) {
    const label = create('label', `chip chip-${type}`);
    const input = create('input');
    input.type = 'checkbox';
    input.checked = !state.hiddenTypes.has(type);
    input.addEventListener('change', () => {
      if (input.checked) state.hiddenTypes.delete(type);
      else state.hiddenTypes.add(type);
      persist();
      applyFilters();
    });
    label.append(input, create('span', 'dot'), create('span', null, strings[labels[type]] || type));
    filters.append(label);
  }

  if (toolbarReady) return;
  toolbarReady = true;
  element('layout-layered').addEventListener('click', () => {
    state.layout = 'layered';
    persist();
    applyLayout();
  });
  element('layout-network').addEventListener('click', () => {
    state.layout = 'network';
    persist();
    applyLayout();
  });
  element('fit').addEventListener('click', () => (state.layout === '3d' ? view3d?.fit() : cy.fit(cy.elements(':visible'), 40)));
  element('layout-3d').addEventListener('click', () => {
    state.layout = '3d';
    persist();
    applyLayout();
  });
  element('rotate').addEventListener('click', () => {
    state.rotate = !state.rotate;
    element('rotate').classList.toggle('active', state.rotate);
    view3d?.setAutoRotate(state.rotate);
  });
  element('only-problems').addEventListener('change', (event) => {
    state.onlyProblems = event.target.checked;
    persist();
    applyFilters();
  });
  element('search').addEventListener('input', applySearch);
  element('search').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const matches = cy.nodes('.match');
      if (matches.nonempty()) cy.animate({ fit: { eles: matches, padding: 60 }, duration: 250 });
    }
    if (event.key === 'Escape') {
      event.target.value = '';
      applySearch();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.activeElement !== element('search')) clearSelection();
  });
  // Cambio de tema claro/oscuro: VS Code cambia las clases del <body>.
  new MutationObserver(() => {
    if (cy) cy.style(stylesheet(themeColors()));
    view3d?.setColors(themeColors());
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

function applyFilters() {
  const problemTags = new Set(inventory.tags.filter((tag) => tag.problems?.errors || tag.problems?.warnings).map((tag) => tag.id));
  cy.batch(() => {
    cy.nodes().forEach((node) => {
      const hiddenByType = state.hiddenTypes.has(node.data('type'));
      const hiddenByProblems = state.onlyProblems && !node.data('tags').some((id) => problemTags.has(id));
      node.style('display', hiddenByType || hiddenByProblems ? 'none' : 'element');
    });
    cy.edges().forEach((edge) => {
      const hiddenByProblems = state.onlyProblems && !edge.data('tags').some((id) => problemTags.has(id));
      edge.style('display', hiddenByProblems ? 'none' : 'element');
    });
  });
  sync3dVisibility();
  applySearch();
}

function applySearch() {
  const query = element('search').value.trim().toLowerCase();
  cy.batch(() => {
    cy.nodes().removeClass('match');
    if (!query) {
      if (!state.selected) cy.elements().removeClass('faded');
      return;
    }
    const matches = cy.nodes().filter((node) => `${node.data('label')} ${node.data('path') || ''}`.toLowerCase().includes(query));
    matches.addClass('match');
    cy.elements().addClass('faded');
    matches.removeClass('faded');
    matches.connectedEdges().removeClass('faded');
  });
  if (view3d && !state.selected) {
    if (!query) view3d.highlight(null);
    else {
      const ids = cy.nodes('.match').map((node) => node.id());
      const edges = cy.nodes('.match').connectedEdges();
      view3d.highlight([...ids, ...edges.connectedNodes().map((node) => node.id())], edges.map((edge) => edge.id()));
      if (ids.length === 1) view3d.focusNode(ids[0]);
    }
  }
}

// ── Vista 3D ──────────────────────────────────────────────────

function load3d() {
  if (window.TagLupa3d) return Promise.resolve();
  if (!loading3d) {
    loading3d = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = document.body.dataset.graph3d;
      script.nonce = scriptNonce;
      script.onload = resolve;
      script.onerror = () => reject(new Error('No se pudo cargar graph3d.js'));
      document.head.append(script);
    });
  }
  return loading3d;
}

async function show3d(rebuild) {
  try {
    await load3d();
  } catch (error) {
    vscode.postMessage({ type: 'error', message: error.message });
    return;
  }
  if (state.layout !== '3d') return;
  if (view3d && !rebuild) return;
  dispose3d();
  view3d = window.TagLupa3d.create(element('graph3d'), graph, {
    colors: themeColors(),
    onSelect: (node) => selectById(node.id),
    onOpen: (node) => openNode(node),
    onBackground: () => clearSelection(),
    onReady: () => vscode.postMessage({ type: 'rendered', mode: '3d', nodes: graph.nodes.length, edges: graph.edges.length }),
  });
  view3d.setAutoRotate(Boolean(state.rotate));
  sync3dVisibility();
  if (state.selected) selectById(state.selected);
  else applySearch();
}

function dispose3d() {
  view3d?.dispose();
  view3d = null;
}

// Los mismos filtros que en 2D (tipos ocultos y «solo con problemas»).
function sync3dVisibility() {
  if (!view3d) return;
  const hidden = new Set(cy.nodes().filter((node) => node.style('display') === 'none').map((node) => node.id()));
  const hiddenEdges = new Set(cy.edges().filter((edge) => edge.style('display') === 'none').map((edge) => edge.id()));
  const endpoint = (end) => (typeof end === 'object' ? end.id : end);
  view3d.setVisibility(
    (node) => !hidden.has(node.id),
    (link) => !hiddenEdges.has(link.id) && !hidden.has(endpoint(link.source)) && !hidden.has(endpoint(link.target)),
  );
}

window.addEventListener('error', (event) => vscode.postMessage({ type: 'error', message: String(event.message) }));
window.addEventListener('message', (event) => {
  if (event.data?.type === 'inventory') render(event.data);
  // Seleccionar y centrar un nodo (CodeLens «ver en el mapa»). Si aún no hay grafo, se guarda.
  if (event.data?.type === 'focus' && event.data.id) {
    if (cy) focusNode(event.data.id);
    else pendingFocus = event.data.id;
  }
  // Cambio de vista desde la extensión (lo usan las pruebas de integración).
  if (event.data?.type === 'setLayout' && ['layered', 'network', '3d'].includes(event.data.layout) && cy) {
    state.layout = event.data.layout;
    persist();
    applyLayout();
  }
});
vscode.postMessage({ type: 'ready' });
