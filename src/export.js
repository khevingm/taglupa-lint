// Exportación del inventario a CSV (una fila por tageo) y JSON. Sin VS Code: se prueba con node --test.
import { destinationLabel } from './graph-model.js';

const COLUMNS = ['event', 'dynamic_expression', 'file', 'line', 'entry_function', 'path', 'destination', 'inside_function', 'called_from', 'parameters', 'errors', 'warnings', 'linked_by_name'];

const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function inventoryRows(inventory, relative = (path) => path) {
  const emitters = new Map(inventory.emitters.map((emitter) => [emitter.id, emitter]));
  const destinations = new Map(inventory.destinations.map((destination) => [destination.id, destination]));
  const emitterName = (key) => emitters.get(key)?.name || key.split('#').at(-1);
  return inventory.tags.map((tag) => ({
    event: tag.event ?? (tag.data ? '(data)' : '(dynamic)'),
    dynamic_expression: tag.expression || '',
    file: relative(tag.file),
    line: tag.line,
    entry_function: tag.chain.length ? emitterName(tag.chain[0]) : '',
    path: [...tag.chain.map(emitterName), destinationLabel(destinations.get(tag.destination) || { name: tag.destination })].join(' > '),
    destination: destinationLabel(destinations.get(tag.destination) || { name: tag.destination }),
    inside_function: tag.owner?.name || '',
    called_from: (tag.owner?.calledFrom || []).map((call) => `${relative(call.file)}:${call.line}`).join(' | '),
    parameters: tag.keys.join(' | '),
    errors: tag.problems?.errors ?? '',
    warnings: tag.problems?.warnings ?? '',
    linked_by_name: tag.inferred ? 'yes' : '',
  }));
}

export function inventoryCsv(inventory, relative, delimiter = ',') {
  const rows = inventoryRows(inventory, relative);
  return [COLUMNS.join(delimiter), ...rows.map((row) => COLUMNS.map((column) => csvCell(row[column])).join(delimiter))].join('\r\n') + '\r\n';
}

export function inventoryJson(inventory, relative = (path) => path) {
  const rewrite = (path) => (path ? relative(path) : path);
  return JSON.stringify({
    generatedAt: inventory.generatedAt,
    tags: inventory.tags.map((tag) => ({
      ...tag,
      file: rewrite(tag.file),
      owner: tag.owner ? { ...tag.owner, calledFrom: tag.owner.calledFrom.map((call) => ({ ...call, file: rewrite(call.file) })) } : null,
      chain: tag.chain.map((key) => key.replace(/^(.*)#/, (match, file) => `${rewrite(file)}#`)),
    })),
    emitters: inventory.emitters.map((emitter) => ({ ...emitter, id: emitter.id.replace(/^(.*)#/, (match, file) => `${rewrite(file)}#`), file: rewrite(emitter.file), next: emitter.next.map((key) => key.replace(/^(.*)#/, (match, file) => `${rewrite(file)}#`)) })),
    destinations: inventory.destinations,
  }, null, 2) + '\n';
}
