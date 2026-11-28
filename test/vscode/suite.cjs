// Se ejecuta dentro de VS Code (extensionTestsPath). Sin framework: lanza un error si algo falla.
const vscode = require('vscode');
const path = require('path');
const assert = require('assert');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, label, timeout = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Tiempo agotado esperando: ${label}`);
}

exports.run = async function run() {
  const fixture = path.join(__dirname, 'fixtures', 'checkout.js');
  const document = await vscode.workspace.openTextDocument(fixture);
  const editor = await vscode.window.showTextDocument(document);

  // 1. Diagnósticos (en español: VS Code se abre con --locale es).
  const diagnostics = await waitFor(() => {
    const list = vscode.languages.getDiagnostics(document.uri).filter((diagnostic) => diagnostic.source === 'TagLupa');
    return list.length ? list : null;
  }, 'diagnósticos');
  const codes = diagnostics.map((diagnostic) => diagnostic.code.value).sort();
  assert.deepStrictEqual(codes, ['ecommerce-not-cleared', 'value-not-number', 'value-without-currency']);
  const valueDiagnostic = diagnostics.find((diagnostic) => diagnostic.code.value === 'value-not-number');
  assert.match(valueDiagnostic.message, vscode.env.language.startsWith('es') ? /debe ser numérico/ : /must be a number/);
  console.log('  ✓ diagnósticos:', codes.join(', '));

  // 2. Arreglo rápido: convertir '120.50' en número.
  // Justo al abrir, VS Code puede cancelar la consulta mientras termina de cargar: se reintenta.
  const actions = await waitFor(async () => {
    try {
      return await vscode.commands.executeCommand('vscode.executeCodeActionProvider', document.uri, valueDiagnostic.range, vscode.CodeActionKind.QuickFix.value);
    } catch (error) {
      if (error?.name === 'Canceled' || /Canceled/.test(error?.message)) return null;
      throw error;
    }
  }, 'arreglos rápidos');
  const toNumber = actions.find((action) => /^(Convertir a número|Convert to number)$/.test(action.title));
  assert.ok(toNumber, 'falta el arreglo «Convertir a número»: ' + actions.map((action) => action.title).join(' | '));
  await vscode.workspace.applyEdit(toNumber.edit);
  assert.match(document.getText(), /value: 120\.5,/);
  console.log('  ✓ arreglo rápido:', toNumber.title);

  // 3. Tras editar, el aviso desaparece.
  await waitFor(() => !vscode.languages.getDiagnostics(document.uri).some((diagnostic) => diagnostic.code?.value === 'value-not-number'), 'que desaparezca value-not-number');
  console.log('  ✓ el aviso se actualiza al editar');

  // 4. Autocompletado del nombre del evento.
  await editor.edit((builder) => builder.insert(new vscode.Position(document.lineCount, 0), "\ndataLayer.push({ event: 'add_"));
  const line = document.lineCount - 1;
  const completions = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', document.uri, new vscode.Position(line, document.lineAt(line).text.length));
  const labels = completions.items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
  assert.ok(labels.includes('add_to_cart'), 'falta add_to_cart en el autocompletado');
  console.log('  ✓ autocompletado: add_to_cart');

  // 5. Snippets registrados.
  await editor.edit((builder) => builder.insert(new vscode.Position(document.lineCount, 0), '\nga4'));
  const snippetLine = document.lineCount - 1;
  const snippetCompletions = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', document.uri, new vscode.Position(snippetLine, 3));
  assert.ok(snippetCompletions.items.some((item) => (item.label.label || item.label) === 'ga4-purchase'), 'falta el snippet ga4-purchase');
  console.log('  ✓ snippet ga4-purchase');

  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

  // 6. Inventario del proyecto: los tageos de fixtures/src vía sendToData.
  const inventory = await vscode.commands.executeCommand('taglupaLint._inventory');
  const events = inventory.tags.map((tag) => tag.event).filter(Boolean).sort();
  assert.ok(events.includes('login') && events.includes('sign_up') && events.includes('purchase'), 'faltan eventos en el inventario: ' + events.join(', '));
  const login = inventory.tags.find((tag) => tag.event === 'login');
  assert.ok(login.chain[0].endsWith('#sendToData'), 'login debería venir de sendToData');
  console.log('  ✓ inventario:', events.join(', '));

  // 6b. CodeLens sobre la función emisora: «2 tageos usan sendToData() · ver en el mapa».
  const trackingUri = vscode.Uri.file(path.join(__dirname, 'fixtures', 'src', 'utils', 'tracking.js'));
  await vscode.workspace.openTextDocument(trackingUri);
  const lenses = await waitFor(async () => {
    const list = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', trackingUri);
    return list?.find((lens) => lens.command?.command === 'taglupaLint.openGraph') || null;
  }, 'el CodeLens de sendToData');
  assert.match(lenses.command.title, /sendToData\(\)/);
  assert.ok(lenses.command.arguments[0].endsWith('#sendToData'));
  console.log('  ✓ CodeLens:', lenses.command.title.replace(/\$\([^)]*\)\s*/, ''));

  // 7. Mapa de tageos: el panel se abre (desde el CodeLens, con el emisor seleccionado) y Cytoscape dibuja.
  await vscode.commands.executeCommand(lenses.command.command, ...lenses.command.arguments);
  const graphState = await waitFor(async () => {
    const current = await vscode.commands.executeCommand('taglupaLint._graphState');
    if (current?.error) throw new Error('Error en el panel del grafo: ' + current.error);
    return current?.rendered ? current : null;
  }, 'que se dibuje el grafo', 20000);
  assert.ok(graphState.rendered.nodes >= 6, 'pocos nodos en el grafo: ' + graphState.rendered.nodes);
  console.log('  ✓ mapa de tageos:', graphState.rendered.nodes, 'nodos,', graphState.rendered.edges, 'conexiones');

  // 8. Vista 3D (WebGL): carga dist/graph3d.js con la CSP del panel y dibuja.
  await vscode.commands.executeCommand('taglupaLint._graphSetLayout', '3d');
  const state3d = await waitFor(async () => {
    const current = await vscode.commands.executeCommand('taglupaLint._graphState');
    if (current?.error) throw new Error('Error en la vista 3D: ' + current.error);
    return current?.rendered?.mode === '3d' ? current : null;
  }, 'que se dibuje la vista 3D', 30000);
  assert.equal(state3d.rendered.nodes, graphState.rendered.nodes);
  console.log('  ✓ vista 3D:', state3d.rendered.nodes, 'nodos');
  await vscode.commands.executeCommand('taglupaLint._graphSetLayout', 'layered');
};
