// Índice del proyecto: une los índices de cada archivo, resuelve imports y funciones que envían
// («emisores») y produce el inventario de tageos. No depende de VS Code: recibe los textos.
import { posix } from 'node:path';
import { analyze } from '../analyzer.js';
import { LANGUAGE_BY_EXTENSION, languageForPath, lineOf, lineStarts } from '../parse.js';
import { indexFile } from './file-index.js';
import { getPath, isParamDependent, substitute } from './symbolic.js';

const EXTENSIONS = Object.keys(LANGUAGE_BY_EXTENSION).map((extension) => `.${extension}`);
// Un archivo es candidato si menciona algo de esto (o el nombre de un emisor ya encontrado).
const BASE_PATTERN = /dataLayer|gtag\s*\(|sendGTMEvent|sendGAEvent|TagManager|trackEvent|pushTag|ReactGA|googletagmanager/i;
const MAX_ROUNDS = 8;
const MAX_TEMPLATES = 8;
// Nombres demasiado genéricos para enlazar una llamada solo por el nombre.
const NO_NAME_FALLBACK = new Set(['push', 'call', 'apply', 'default']);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const simpleName = (name) => name.split('.').at(-1);

export class ProjectIndex {
  constructor(options = {}) {
    this.files = new Map(); // ruta → { text, languageId, index, lint, starts }
    this.setOptions(options);
  }

  setOptions({ dataLayerNames = ['dataLayer'], aliases = [], roots = [] } = {}) {
    this.dataLayerNames = dataLayerNames;
    this.aliases = aliases;
    this.roots = roots;
    for (const file of this.files.values()) {
      file.index = null;
      file.lint = null;
    }
  }

  setFile(path, text, languageId = languageForPath(path)) {
    if (!languageId) return;
    this.files.set(path, { text, languageId, index: null, lint: null, starts: null });
  }

  removeFile(path) {
    this.files.delete(path);
  }

  get size() {
    return this.files.size;
  }

  // ── Archivos y módulos ──────────────────────────────────────

  indexOf(path) {
    const file = this.files.get(path);
    if (!file) return null;
    if (!file.index) file.index = indexFile(file.text, file.languageId, path, { dataLayerNames: this.dataLayerNames });
    return file.index;
  }

  lineOf(path, offset) {
    const file = this.files.get(path);
    if (!file.starts) file.starts = lineStarts(file.text);
    return lineOf(file.starts, offset) + 1;
  }

  tryFile(base) {
    if (this.files.has(base)) return base;
    for (const extension of EXTENSIONS) if (this.files.has(base + extension)) return base + extension;
    for (const extension of EXTENSIONS) if (this.files.has(`${base}/index${extension}`)) return `${base}/index${extension}`;
    return null;
  }

  resolveModule(fromPath, source) {
    if (!source) return null;
    if (source.startsWith('.')) return this.tryFile(posix.normalize(posix.join(posix.dirname(fromPath), source)));
    for (const alias of this.aliases) {
      const matches = alias.exact ? source === alias.prefix : source.startsWith(alias.prefix);
      if (!matches) continue;
      const rest = alias.exact ? '' : source.slice(alias.prefix.length);
      for (const target of alias.targets) {
        const found = this.tryFile(posix.normalize(posix.join(target, rest)));
        if (found) return found;
      }
    }
    // Alias habituales sin configurar: @/x y ~/x → src/x
    const conventional = /^[@~#]\/(.*)$/.exec(source);
    if (conventional) {
      for (const root of this.roots) {
        const found = this.tryFile(posix.join(root, 'src', conventional[1])) || this.tryFile(posix.join(root, conventional[1]));
        if (found) return found;
      }
    }
    return null;
  }

  // Sigue export { a as b } from '...', export * from '...' hasta la declaración local.
  resolveExport(path, name, depth = 0) {
    if (!path || depth > 8) return null;
    const index = this.indexOf(path);
    if (!index) return null;
    const entry = index.exports[name];
    if (entry?.local) return { file: path, local: entry.local };
    if (entry?.source) {
      const target = this.resolveModule(path, entry.source);
      if (entry.imported === '*') return target ? { file: target, namespace: true } : null;
      return this.resolveExport(target, entry.imported, depth + 1);
    }
    for (const source of index.exportAll) {
      const found = this.resolveExport(this.resolveModule(path, source), name, depth + 1);
      if (found) return found;
    }
    // Un script sin exports (HTML, archivos globales): sus funciones valen por el nombre.
    if (!Object.keys(index.exports).length && name !== 'default' && index.functions[name]) return { file: path, local: name };
    return null;
  }

  // Valor de un import: { t: 'imp', ... } → la constante exportada en el otro archivo.
  resolveValue(symbol, depth = 0) {
    if (!symbol || symbol.t !== 'imp' || depth > 6) return symbol;
    const target = this.resolveModule(symbol.file, symbol.source);
    if (!target) return { t: 'dyn', type: null, text: symbol.text };
    const [exportName, rest] = symbol.imported === '*' ? [symbol.path[0], symbol.path.slice(1)] : [symbol.imported, symbol.path];
    const found = this.resolveExport(target, exportName);
    if (!found?.local) return { t: 'dyn', type: null };
    const constant = this.indexOf(found.file).constants[found.local];
    if (!constant) return { t: 'dyn', type: null };
    return this.resolveValue(getPath(constant, rest), depth + 1);
  }

  // ── Construcción del inventario ─────────────────────────────

  build() {
    const indexed = this.collectRelevantFiles();
    const state = { wrappers: new Map(), byName: new Map() };

    // 1. Emisores: funciones cuyo nombre de evento depende de sus parámetros. Se repite hasta que
    //    no aparecen nuevos, porque un emisor puede llamar a otro (sendEcommerce → sendToData).
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let changed = false;
      this.rebuildNames(state);
      for (const path of indexed) {
        for (const site of this.indexOf(path).sites) {
          if (!site.owner) continue;
          const key = `${path}#${site.owner}`;
          for (const template of this.siteTemplates(site, path, state)) {
            if (!isParamDependent(template.event)) continue;
            const list = state.wrappers.get(key) || [];
            const signature = JSON.stringify([template.destination, template.event, template.chain]);
            if (list.length >= MAX_TEMPLATES || list.some((existing) => existing.signature === signature)) continue;
            list.push({ ...template, signature });
            state.wrappers.set(key, list);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    this.rebuildNames(state);

    // Un emisor al que nadie llama (p. ej. un componente que recibe el evento por props: <Login eventName=…/>)
    // no es un emisor: su envío cuenta como tageo con nombre dinámico.
    const callers = new Map();
    for (const path of indexed) {
      for (const site of this.indexOf(path).sites) {
        if (site.kind !== 'call') continue;
        const target = this.resolveCallee(site, path, state);
        if (target && state.wrappers.has(target.key) && target.key !== `${path}#${site.owner}`) callers.set(target.key, (callers.get(target.key) || 0) + 1);
      }
    }
    for (const key of [...state.wrappers.keys()]) if (!callers.has(key)) state.wrappers.delete(key);
    this.rebuildNames(state);
    const uncalled = (path, owner) => !owner || !state.wrappers.has(`${path}#${owner}`);

    // 2. Tageos: donde el nombre del evento queda fijado (o es dinámico sin depender de parámetros).
    const tags = [];
    const destinations = new Map();
    const containers = [];
    const measurementIds = new Set();
    for (const path of indexed) {
      const index = this.indexOf(path);
      for (const container of index.containers) if (!containers.some((known) => known.id === container.id)) containers.push(container);
      for (const id of index.measurementIds) measurementIds.add(id);
      for (const site of index.sites) {
        for (const template of this.siteTemplates(site, path, state)) {
          if (isParamDependent(template.event) && !uncalled(path, site.owner)) continue;
          if (isClear(template.payload)) continue;
          const tag = this.createTag(template, site, path, tags.length);
          tags.push(tag);
          const destination = destinations.get(tag.destination) || { id: tag.destination, ...template.destination, tags: 0 };
          destination.tags++;
          destinations.set(tag.destination, destination);
        }
      }
    }

    // 3. Quién llama a las funciones que contienen tageos fijos (p. ej. trackLogin('google')).
    const owners = new Map();
    for (const tag of tags) if (tag.owner) owners.set(`${tag.file}#${tag.owner.name}`, tag.owner);
    for (const path of indexed) {
      for (const site of this.indexOf(path).sites) {
        if (site.kind !== 'call') continue;
        const target = this.resolveCallee(site, path, state, owners);
        if (target && owners.has(target.key)) {
          const owner = owners.get(target.key);
          owner.calledFrom.push({ file: path, start: site.start, end: site.end, line: this.lineOf(path, site.start), inferred: target.inferred });
        }
      }
    }

    for (const container of containers) {
      const id = `dataLayer:${container.dataLayer}`;
      const destination = destinations.get(id) || { id, kind: 'dataLayer', name: container.dataLayer, tags: 0 };
      destination.containers = [...(destination.containers || []), container.id];
      destinations.set(id, destination);
    }
    if (measurementIds.size) {
      const destination = destinations.get('gtag') || { id: 'gtag', kind: 'gtag', name: 'gtag', tags: 0 };
      destination.measurementIds = [...measurementIds];
      destinations.set('gtag', destination);
    }

    return {
      generatedAt: new Date().toISOString(),
      scannedFiles: this.files.size,
      indexedFiles: indexed.length,
      tags,
      emitters: this.describeEmitters(state, tags),
      destinations: [...destinations.values()],
    };
  }

  // Archivos que vale la pena parsear: los que mencionan el dataLayer o gtag, y luego los que
  // mencionan a algún emisor (por su nombre o el nombre de su archivo).
  collectRelevantFiles() {
    const indexed = new Set();
    let pattern = BASE_PATTERN;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let added = false;
      for (const [path, file] of this.files) {
        if (indexed.has(path) || !pattern.test(file.text)) continue;
        indexed.add(path);
        added = true;
      }
      if (!added) break;
      const words = new Set();
      for (const path of indexed) {
        const index = this.indexOf(path);
        const senders = new Set(index.sites.filter((site) => site.owner && site.kind !== 'call').map((site) => site.owner));
        for (const site of index.sites) if (site.owner && site.kind === 'call' && words.has(site.callee.name)) senders.add(site.owner);
        if (!senders.size) continue;
        for (const owner of senders) words.add(simpleName(owner));
        for (const [exported, entry] of Object.entries(index.exports)) if (entry.local && senders.has(entry.local)) words.add(exported);
        const base = posix.basename(path).replace(/\.[^.]+$/, '');
        words.add(base === 'index' ? posix.basename(posix.dirname(path)) : base);
      }
      words.delete('default');
      const list = [...words].filter((word) => word.length > 2).map(escapeRegExp);
      pattern = list.length ? new RegExp(`${BASE_PATTERN.source}|\\b(?:${list.join('|')})\\b`, 'i') : BASE_PATTERN;
    }
    return [...indexed].sort();
  }

  rebuildNames(state) {
    state.byName = new Map();
    for (const key of state.wrappers.keys()) {
      const name = simpleName(key.slice(key.indexOf('#') + 1));
      state.byName.set(name, [...(state.byName.get(name) || []), key]);
    }
  }

  // A qué función llama una llamada. inferred = enlazada solo por el nombre.
  resolveCallee(site, path, state, extraTargets = null) {
    const { callee } = site;
    const functionKey = (file, name) => (this.indexOf(file)?.functions[name] ? `${file}#${name}` : null);
    if (callee.local) {
      const key = functionKey(path, callee.local);
      if (key) return { key, inferred: false };
    }
    if (callee.imp) {
      const target = this.resolveModule(callee.imp.file, callee.imp.source);
      if (target) {
        const [exportName, rest] = callee.imp.imported === '*' ? [callee.imp.path[0], callee.imp.path.slice(1)] : [callee.imp.imported, callee.imp.path];
        const found = exportName && this.resolveExport(target, exportName);
        if (found?.local) {
          const key = functionKey(found.file, [found.local, ...rest].join('.'));
          if (key) return { key, inferred: false };
        }
        if (found?.namespace && rest.length) {
          const inner = this.resolveExport(found.file, rest[0]);
          const key = inner?.local && functionKey(inner.file, [inner.local, ...rest.slice(1)].join('.'));
          if (key) return { key, inferred: false };
        }
      }
    }
    // Último recurso: un emisor (o una función con tageos) con ese nombre.
    if (NO_NAME_FALLBACK.has(callee.name)) return null;
    const candidates = [...(state.byName.get(callee.name) || [])];
    if (extraTargets) for (const key of extraTargets.keys()) if (simpleName(key.slice(key.indexOf('#') + 1)) === callee.name) candidates.push(key);
    const unique = [...new Set(candidates)];
    const sameFile = unique.filter((key) => key.startsWith(`${path}#`));
    if (sameFile.length === 1) return { key: sameFile[0], inferred: !callee.local };
    if (unique.length === 1) return { key: unique[0], inferred: true };
    return null;
  }

  // Lo que envía un punto del código: [{ destination, payload, event, chain, library }]
  siteTemplates(site, path, state) {
    if (site.kind === 'push') {
      let event = getPath(site.payload, ['event']);
      // dataLayer.push(step) con step desconocido: el nombre es «step.event».
      if (event.t === 'dyn' && !event.text && site.payload.t === 'dyn' && site.payload.text) event = { ...event, text: `${site.payload.text}.event` };
      return [{ destination: { kind: 'dataLayer', name: site.dataLayer }, payload: site.payload, event, chain: site.library ? [`lib:${site.library}`] : [], library: site.library || null }];
    }
    if (site.kind === 'gtag') {
      return [{ destination: { kind: 'gtag', name: 'gtag' }, payload: site.payload, event: site.event, chain: site.library ? [`lib:${site.library}`] : [], library: site.library || null }];
    }
    const target = this.resolveCallee(site, path, state);
    const templates = target && state.wrappers.get(target.key);
    if (!templates) return [];
    const ownKey = site.owner ? `${path}#${site.owner}` : null;
    return templates
      .filter((template) => template.chain[0] !== ownKey && target.key !== ownKey && !template.chain.includes(ownKey))
      .map((template) => ({
        destination: template.destination,
        payload: substitute(template.payload, site.args),
        event: substitute(template.event, site.args),
        chain: [target.key, ...template.chain],
        library: template.library,
        inferred: target.inferred || template.inferred || false,
      }));
  }

  createTag(template, site, path, number) {
    const value = this.resolveValue(template.event);
    const event = value?.t === 'lit' && typeof value.v === 'string' ? value.v : null;
    const isData = !value || value.t === 'undef';
    const index = this.indexOf(path);
    const exportedAs = site.owner ? Object.entries(index.exports).filter(([, entry]) => entry.local === site.owner).map(([name]) => name) : [];
    const destinationId = template.destination.kind === 'gtag' ? 'gtag' : `dataLayer:${template.destination.name}`;
    return {
      id: `tag:${number}`,
      event,
      dynamic: !event && !isData,
      data: isData,
      expression: event || isData ? null : expressionText(template.event, value, this.files.get(path).text),
      file: path,
      start: site.start,
      end: site.end,
      line: this.lineOf(path, site.start),
      destination: destinationId,
      chain: template.chain,
      library: template.library,
      inferred: Boolean(template.inferred),
      owner: site.owner ? { name: site.owner, exported: exportedAs, calledFrom: [] } : null,
      keys: payloadKeys(template.payload),
      problems: template.chain.length === 0 || template.library ? this.problemsIn(path, site.start, site.end) : null,
    };
  }

  // Avisos del lint dentro del tageo (solo para push / gtag directos, que el lint ya entiende).
  problemsIn(path, start, end) {
    const file = this.files.get(path);
    if (!file.lint) file.lint = analyze(file.text, file.languageId, { dataLayerNames: this.dataLayerNames }).findings;
    const inside = file.lint.filter((finding) => finding.start >= start && finding.end <= end);
    return { errors: inside.filter((finding) => finding.severity === 'error').length, warnings: inside.filter((finding) => finding.severity === 'warning').length };
  }

  describeEmitters(state, tags) {
    const emitters = new Map();
    const usage = new Map();
    for (const tag of tags) for (const key of tag.chain) usage.set(key, (usage.get(key) || 0) + 1);
    for (const [key, templates] of state.wrappers) {
      const separator = key.indexOf('#');
      const file = key.slice(0, separator);
      const name = key.slice(separator + 1);
      const index = this.indexOf(file);
      emitters.set(key, {
        id: key,
        kind: 'function',
        name,
        file,
        start: index.functions[name]?.start ?? 0,
        line: this.lineOf(file, index.functions[name]?.start ?? 0),
        exported: Object.entries(index.exports).filter(([, entry]) => entry.local === name).map(([exported]) => exported),
        next: [...new Set(templates.map((template) => template.chain[0] || (template.destination.kind === 'gtag' ? 'gtag' : `dataLayer:${template.destination.name}`)))],
        tags: usage.get(key) || 0,
      });
    }
    for (const tag of tags) {
      for (const key of tag.chain) {
        if (!key.startsWith('lib:') || emitters.has(key)) continue;
        emitters.set(key, { id: key, kind: 'library', name: key.slice(4), file: null, next: [tag.destination], tags: usage.get(key) || 0 });
      }
    }
    return [...emitters.values()];
  }
}

// Código del nombre de evento dinámico, para mostrarlo: «eventName», «`step_${n}`»…
function expressionText(symbol, value, text) {
  const written = symbol?.text || value?.text;
  if (written) return written;
  if (typeof symbol?.s === 'number') return text.slice(symbol.s, symbol.e).slice(0, 60);
  return null;
}

function isClear(payload) {
  if (payload?.t !== 'obj') return false;
  const keys = Object.keys(payload.props);
  return keys.length === 1 && keys[0] === 'ecommerce' && payload.props.ecommerce.t === 'lit' && payload.props.ecommerce.v === null && !payload.spreads.length;
}

// Claves que lleva el tageo, hasta dos niveles: event_data.method, ecommerce.items…
function payloadKeys(payload) {
  if (payload?.t !== 'obj') return payload?.t === 'param' || payload?.t === 'dyn' ? ['…'] : [];
  const keys = [];
  for (const [key, value] of Object.entries(payload.props)) {
    if (key === 'event') continue;
    if (value.t === 'obj' && Object.keys(value.props).length) {
      for (const inner of Object.keys(value.props)) keys.push(`${key}.${inner}`);
      if (value.spreads.length || value.partial) keys.push(`${key}.…`);
    } else {
      keys.push(key);
    }
  }
  if (payload.spreads.length || payload.partial) keys.push('…');
  return keys;
}

// tsconfig.json / jsconfig.json → alias: { "@/*": ["./src/*"] } → { prefix: '@/', targets: ['<dir>/src/'] }
export function aliasesFromConfig(config, directory) {
  const options = config?.compilerOptions || {};
  const baseUrl = posix.join(directory, options.baseUrl || '.');
  const aliases = [];
  for (const [pattern, targets] of Object.entries(options.paths || {})) {
    const exact = !pattern.endsWith('*');
    aliases.push({
      prefix: exact ? pattern : pattern.slice(0, -1),
      exact,
      targets: (Array.isArray(targets) ? targets : [targets]).map((target) => posix.join(baseUrl, exact ? target : target.replace(/\*$/, ''))),
    });
  }
  // Prefijos más largos primero: @/components/* antes que @/*
  aliases.sort((first, second) => second.prefix.length - first.prefix.length);
  if (options.baseUrl) aliases.push({ prefix: '', exact: false, targets: [baseUrl] });
  return aliases;
}

// JSON con comentarios y comas finales (tsconfig).
export function parseJsonc(text) {
  const withoutComments = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match, string) => string || '');
  return JSON.parse(withoutComments.replace(/,(\s*[}\]])/g, '$1'));
}
