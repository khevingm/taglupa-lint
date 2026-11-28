// Inventario → grafo (nodos y conexiones). Lo usa el panel del grafo; no depende de VS Code ni del DOM.
//
// Columnas (vista por capas):  archivo → función con evento fijo → evento → emisores… → destino
//   Login.jsx → trackLogin() → login → sendToData → dataLayer (GTM-ABC123)
//   Checkout.jsx → purchase → sendEcommerce → dataLayer (GTM-ABC123)

export const NODE_TYPES = ['file', 'function', 'event', 'emitter', 'destination'];

const basename = (path) => path.split('/').at(-1);

export function eventNodeId(tag) {
  if (tag.event) return `event:${tag.event}`;
  if (tag.data) return 'event:(data)';
  return `event:(dynamic):${tag.expression || '?'}`;
}

export function destinationLabel(destination) {
  const ids = destination.containers || destination.measurementIds || [];
  return ids.length ? `${destination.name} (${ids.join(', ')})` : destination.name;
}

/**
 * @param inventory  resultado de ProjectIndex.build()
 * @param relative   ruta absoluta → ruta relativa al workspace (para las etiquetas)
 * @param strings    textos de la interfaz (uiStrings)
 */
export function buildGraph(inventory, relative = (path) => path, strings = {}) {
  const nodes = new Map();
  const edges = new Map();
  const emitters = new Map(inventory.emitters.map((emitter) => [emitter.id, emitter]));
  const destinations = new Map(inventory.destinations.map((destination) => [destination.id, destination]));

  const addNode = (id, node) => {
    const existing = nodes.get(id);
    if (existing) return existing;
    const created = { id, tags: [], errors: 0, warnings: 0, ...node };
    nodes.set(id, created);
    return created;
  };
  const addEdge = (source, target, tag) => {
    const id = `${source}→${target}`;
    const edge = edges.get(id) || { id, source, target, count: 0, inferred: false, tags: [] };
    edge.count++;
    edge.tags.push(tag.id);
    if (tag.inferred) edge.inferred = true;
    edges.set(id, edge);
  };
  const touch = (node, tag) => {
    if (!node.tags.includes(tag.id)) {
      node.tags.push(tag.id);
      node.errors += tag.problems?.errors || 0;
      node.warnings += tag.problems?.warnings || 0;
    }
  };

  // Posición de cada emisor dentro de los recorridos, para ordenarlos en columnas.
  const depth = new Map();
  for (const tag of inventory.tags) tag.chain.forEach((key, index) => depth.set(key, Math.max(depth.get(key) ?? 0, index)));
  const maxDepth = Math.max(0, ...depth.values());

  for (const tag of inventory.tags) {
    const eventId = eventNodeId(tag);
    const event = addNode(eventId, {
      type: 'event',
      label: tag.event || (tag.data ? strings.data || '(data)' : `ƒ ${tag.expression || '?'}`),
      dynamic: tag.dynamic,
      data: tag.data,
      column: 2,
      file: tag.file,
      start: tag.start,
    });
    touch(event, tag);

    // Origen: el archivo del tageo, o las llamadas a la función con evento fijo que lo contiene.
    const callers = tag.owner?.calledFrom || [];
    if (tag.owner && callers.length) {
      const ownerId = `function:${tag.file}#${tag.owner.name}`;
      const owner = addNode(ownerId, { type: 'function', label: `${tag.owner.name}()`, file: tag.file, start: tag.start, exported: tag.owner.exported, column: 1 });
      touch(owner, tag);
      addEdge(ownerId, eventId, tag);
      for (const call of callers) {
        const fileId = `file:${call.file}`;
        touch(addNode(fileId, { type: 'file', label: basename(call.file), path: relative(call.file), file: call.file, start: 0, column: 0 }), tag);
        addEdge(fileId, ownerId, { ...tag, inferred: call.inferred });
      }
    } else {
      const fileId = `file:${tag.file}`;
      touch(addNode(fileId, { type: 'file', label: basename(tag.file), path: relative(tag.file), file: tag.file, start: 0, column: 0 }), tag);
      addEdge(fileId, eventId, tag);
    }

    // Recorrido: evento → emisor → emisor… → destino
    let previous = eventId;
    for (const key of tag.chain) {
      const emitter = emitters.get(key);
      const id = `emitter:${key}`;
      const node = addNode(id, {
        type: 'emitter',
        label: emitter?.kind === 'library' ? emitter.name : `${emitter?.name || key.split('#').at(-1)}()`,
        library: emitter?.kind === 'library',
        file: emitter?.file || null,
        start: emitter?.start || 0,
        path: emitter?.file ? relative(emitter.file) : null,
        exported: emitter?.exported || [],
        column: 3 + (depth.get(key) ?? 0),
      });
      touch(node, tag);
      addEdge(previous, id, tag);
      previous = id;
    }
    const destination = destinations.get(tag.destination) || { id: tag.destination, name: tag.destination.replace(/^dataLayer:/, '') };
    const destinationId = `destination:${tag.destination}`;
    touch(addNode(destinationId, { type: 'destination', label: destinationLabel(destination), column: 4 + maxDepth }), tag);
    addEdge(previous, destinationId, tag);
  }

  return { nodes: [...nodes.values()], edges: [...edges.values()], columns: 5 + maxDepth };
}

// Posiciones de la vista por capas: una columna por tipo y, dentro de cada una, orden por el
// promedio de posición de los vecinos (reduce los cruces de líneas).
export function layeredPositions(graph, { columnWidth = 250, rowHeight = 44 } = {}) {
  const columns = Array.from({ length: graph.columns }, () => []);
  for (const node of graph.nodes) columns[node.column].push(node);
  const neighbors = new Map(graph.nodes.map((node) => [node.id, []]));
  for (const edge of graph.edges) {
    neighbors.get(edge.source)?.push(edge.target);
    neighbors.get(edge.target)?.push(edge.source);
  }
  const order = new Map();
  columns.forEach((column) => {
    column.sort((first, second) => first.label.localeCompare(second.label));
    column.forEach((node, index) => order.set(node.id, index));
  });
  const sweep = (column) => {
    const score = (node) => {
      const ranks = neighbors.get(node.id).map((id) => order.get(id)).filter((rank) => rank !== undefined);
      return ranks.length ? ranks.reduce((sum, rank) => sum + rank, 0) / ranks.length : order.get(node.id);
    };
    column.sort((first, second) => score(first) - score(second));
    column.forEach((node, index) => order.set(node.id, index));
  };
  for (let pass = 0; pass < 4; pass++) {
    for (const column of pass % 2 ? [...columns].reverse() : columns) sweep(column);
  }
  const tallest = Math.max(1, ...columns.map((column) => column.length));
  const positions = {};
  columns.forEach((column, columnIndex) => {
    const offset = ((tallest - column.length) * rowHeight) / 2;
    column.forEach((node, index) => {
      positions[node.id] = { x: columnIndex * columnWidth, y: offset + index * rowHeight };
    });
  });
  return positions;
}
