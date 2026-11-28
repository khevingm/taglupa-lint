// Vista 3D del mapa de tageos (three.js vía 3d-force-graph). Se empaqueta aparte en dist/graph3d.js y
// graph.js la carga solo cuando el usuario elige «3D». Expone window.TagLupa3d.create().
//
// Arrastrar: girar · rueda: zoom · clic derecho: desplazar · clic: seleccionar · doble clic: abrir el código.
import ForceGraph3D from '3d-force-graph';
import SpriteText from 'three-spritetext';
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, Points, PointsMaterial, Vector2 } from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const DOUBLE_CLICK_MS = 350;
const STAR_COUNT = 1400;
const MAX_LABELS = 160;

/**
 * @param container  elemento donde se dibuja
 * @param graph      { nodes, edges } de buildGraph()
 * @param options    { colors, onSelect(node), onOpen(node), onBackground(), onReady() }
 */
function create(container, graph, options) {
  const { colors } = options;
  // En temas oscuros: resplandor (bloom) y estrellas. En los claros se verían sucios.
  const dark = document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nodes = graph.nodes.map((node) => ({ ...node }));
  const links = graph.edges.map((edge) => ({ ...edge }));
  // Con muchos nodos, las etiquetas fijas solo para eventos, emisores y destinos.
  const labelTypes = nodes.length > MAX_LABELS ? new Set(['event', 'emitter', 'destination']) : null;
  let lit = null; // { nodes: Set, links: Set } elementos iluminados (selección o búsqueda)
  let visibleNode = () => true;
  let visibleLink = () => true;
  let lastClick = { id: null, time: 0 };
  let framed = false;

  const baseColor = (node) => {
    if (node.errors) return colors.error;
    if (node.warnings) return colors.warning;
    return colors[node.type] || colors.foreground;
  };
  const isLit = (node) => !lit || lit.nodes.has(node.id);
  const linkIsLit = (link) => !lit || lit.links.has(link.id);
  const endpointId = (end) => (typeof end === 'object' ? end.id : end);

  const instance = ForceGraph3D({ controlType: 'orbit' })(container)
    .width(container.clientWidth)
    .height(container.clientHeight)
    .backgroundColor(dark ? deepen(colors.background) : colors.background)
    .showNavInfo(false)
    .graphData({ nodes, links })
    .nodeId('id')
    .nodeRelSize(5)
    .nodeVal((node) => (node.type === 'destination' ? 8 : 1.5 + Math.sqrt(node.tags.length) * 1.5))
    .nodeResolution(20)
    .nodeOpacity(0.95)
    .nodeColor((node) => (isLit(node) ? baseColor(node) : colors.dim))
    .nodeLabel((node) => escapeHtml(`${node.label}${node.path ? `  ·  ${node.path}` : ''}  ·  ${node.tags.length}`))
    .nodeVisibility((node) => visibleNode(node))
    .nodeThreeObjectExtend(true)
    .nodeThreeObject((node) => {
      if (labelTypes && !labelTypes.has(node.type)) return null;
      const sprite = new SpriteText(node.label, 5, colors.foreground);
      sprite.material.opacity = 0.85;
      sprite.fontFace = colors.font;
      sprite.backgroundColor = false;
      sprite.position.y = -(Math.cbrt(node.type === 'destination' ? 8 : 1.5 + Math.sqrt(node.tags.length) * 1.5) * 5 + 5);
      node.sprite = sprite;
      return sprite;
    })
    .linkSource('source')
    .linkTarget('target')
    .linkVisibility((link) => visibleLink(link))
    .linkColor((link) => (linkIsLit(link) ? (lit ? colors.focus : colors.line) : colors.dim))
    .linkOpacity(0.7)
    .linkWidth((link) => (lit && linkIsLit(link) ? 1.3 : 0.6 + Math.min(1.2, Math.log2(link.count) * 0.35)))
    .linkDirectionalArrowLength(3.5)
    .linkDirectionalArrowRelPos(1)
    .linkDirectionalArrowColor((link) => (linkIsLit(link) ? (lit ? colors.focus : colors.line) : colors.dim))
    // Partículas que viajan hacia el dataLayer: muestran el sentido del envío.
    .linkDirectionalParticles((link) => (linkIsLit(link) ? Math.min(4, 1 + Math.floor(Math.log2(link.count + 1))) : 0))
    .linkDirectionalParticleSpeed(0.005)
    .linkDirectionalParticleWidth(1.8)
    .linkDirectionalParticleColor((link) => {
      const target = nodes.find((node) => node.id === endpointId(link.target));
      return target ? baseColor(target) : colors.line;
    })
    .onNodeHover((node) => {
      container.style.cursor = node ? 'pointer' : '';
    })
    .onNodeClick((node) => {
      const now = Date.now();
      if (lastClick.id === node.id && now - lastClick.time < DOUBLE_CLICK_MS) {
        lastClick = { id: null, time: 0 };
        options.onOpen(node);
        return;
      }
      lastClick = { id: node.id, time: now };
      options.onSelect(node);
      focus(node);
    })
    .onBackgroundClick(() => options.onBackground())
    .d3VelocityDecay(0.35)
    .warmupTicks(60)
    .cooldownTicks(150)
    .onEngineStop(() => {
      // Primer encuadre cuando el grafo terminó de acomodarse (después, el usuario manda).
      if (!framed) {
        framed = true;
        // Entrada: la cámara llega desde lejos hasta encuadrar el grafo.
        instance.zoomToFit(reducedMotion ? 0 : 1600, 30);
      }
      options.onReady?.();
    });

  // Más separación entre nodos que el valor por defecto: se leen mejor las etiquetas.
  instance.d3Force('charge').strength(-120);
  instance.d3Force('link').distance(45);

  // Empieza lejos para la entrada animada.
  instance.cameraPosition({ x: 0, y: 0, z: 1800 });

  if (dark) {
    // Fondo opaco en la propia escena: con el bloom, el color de borrado del lienzo (transparente)
    // se mezcla mal con la página y el fondo sale gris.
    instance.scene().background = new Color(deepen(colors.background));
    // Umbral alto: brillan las esferas y las partículas, no el fondo.
    const bloom = new UnrealBloomPass(new Vector2(container.clientWidth, container.clientHeight), 1.1, 0.6, 0.38);
    instance.postProcessingComposer().addPass(bloom);
    // Sin esta pasada final, los colores salen sin convertir a sRGB y el fondo se ve gris.
    instance.postProcessingComposer().addPass(new OutputPass());
    instance.scene().add(createStars(colors.foreground));
  }

  const controls = instance.controls();
  controls.autoRotateSpeed = 0.7;
  controls.enableDamping = true;

  const resizeObserver = new ResizeObserver(() => instance.width(container.clientWidth).height(container.clientHeight));
  resizeObserver.observe(container);

  function refresh() {
    // Volver a asignar las funciones obliga a 3d-force-graph a recalcular colores y visibilidad.
    instance
      .nodeColor(instance.nodeColor())
      .linkColor(instance.linkColor())
      .linkWidth(instance.linkWidth())
      .linkDirectionalArrowColor(instance.linkDirectionalArrowColor())
      .linkDirectionalParticles(instance.linkDirectionalParticles())
      .nodeVisibility(instance.nodeVisibility())
      .linkVisibility(instance.linkVisibility());
    for (const node of nodes) {
      if (node.sprite) node.sprite.color = isLit(node) ? colors.foreground : colors.dim;
    }
  }

  function focus(node) {
    if (typeof node.x !== 'number') return;
    const distance = 260;
    const ratio = 1 + distance / Math.max(1, Math.hypot(node.x, node.y, node.z));
    instance.cameraPosition({ x: node.x * ratio, y: node.y * ratio, z: node.z * ratio }, node, 900);
  }

  return {
    // Ilumina los nodos y conexiones indicados (null = todos normales).
    highlight(nodeIds, linkIds) {
      lit = nodeIds ? { nodes: new Set(nodeIds), links: new Set(linkIds || []) } : null;
      refresh();
    },
    setVisibility(nodeFilter, linkFilter) {
      visibleNode = nodeFilter;
      visibleLink = linkFilter;
      refresh();
    },
    focusNode(id) {
      const node = nodes.find((candidate) => candidate.id === id);
      if (node) focus(node);
    },
    fit() {
      instance.zoomToFit(600, 40);
    },
    setAutoRotate(enabled) {
      controls.autoRotate = enabled;
    },
    setColors(next) {
      Object.assign(colors, next);
      instance.backgroundColor(dark ? deepen(colors.background) : colors.background);
      if (dark) instance.scene().background = new Color(deepen(colors.background));
      refresh();
    },
    dispose() {
      resizeObserver.disconnect();
      instance._destructor();
      container.replaceChildren();
    },
  };
}

// Fondo del espacio 3D: el color del editor, más oscuro (da profundidad y resalta el brillo).
function deepen(color) {
  return `#${new Color(color).lerp(new Color('#000000'), 0.45).getHexString()}`;
}

// Fondo de estrellas: puntos al azar en una cáscara esférica lejana, con distintos brillos.
function createStars(color) {
  const positions = new Float32Array(STAR_COUNT * 3);
  const shades = new Float32Array(STAR_COUNT * 3);
  const base = new Color(color);
  for (let index = 0; index < STAR_COUNT; index++) {
    const radius = 1400 + Math.random() * 1800;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    positions.set([radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi)], index * 3);
    const brightness = 0.25 + Math.random() * 0.75;
    shades.set([base.r * brightness, base.g * brightness, base.b * brightness], index * 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(shades, 3));
  const material = new PointsMaterial({ size: 3, sizeAttenuation: true, vertexColors: true, transparent: true, opacity: 0.8, depthWrite: false, blending: AdditiveBlending });
  return new Points(geometry, material);
}

// El texto del tooltip lo inserta 3d-force-graph como HTML: se escapa siempre.
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

window.TagLupa3d = { create };
