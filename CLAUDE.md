# TagLupa Lint

Extensión de VS Code que valida los `dataLayer.push(...)` y `gtag('event', ...)` **en el código**, sin ejecutarlo, con las reglas de GA4 y ecommerce de TagLupa, y arma el **inventario de tageos** del proyecto (árbol en la barra lateral y mapa interactivo en grafo), siguiendo los helpers propios de cada equipo. Es gratis y sirve para conseguir usuarios para **TagLupa** (la extensión del navegador, en `D:\khevin\appsia\gtmvisual-extension`), que prueba los eventos en vivo.

- **Estado (2026-11-27):** versión 1.0.0 (primera pública; las 0.x fueron solo locales), lista para publicar. Pruebas unitarias y de integración en VS Code pasando.
- **Idioma:** código, comentarios, docs internos y commits en español. La **interfaz** está en inglés (por defecto) y español: el público es global.
- **Nombre en el Marketplace:** «TagLupa Lint — dataLayer & GA4 validator». No usar «Google», «Google Analytics» ni «GTM» como primera palabra del nombre (marcas registradas); en la descripción y las palabras clave sí.
- **Creador:** Khevin Georgis Marcelo Caro (nombre público). El correo personal no va en el repositorio.

## Comandos

```bash
npm test          # pruebas unitarias + build + pruebas dentro de un VS Code real
npm run build     # dist/extension.cjs (con @babel/parser), dist/graph.js + graph.css (Cytoscape), dist/graph3d.js (three.js) y snippets/ga4.json
npm run package   # build + taglupa-lint-<versión>.vsix
```

- Node ≥ 22.2.
- La prueba de integración (`test/vscode/run.mjs`) abre el VS Code instalado (o `VSCODE_PATH`) en otra ventana, con un perfil temporal y `--disable-extensions`. Si no lo encuentra, descarga uno.
- Para probar a mano: F5 en VS Code («Probar TagLupa Lint») abre `test/vscode/fixtures`.
- Para instalar el `.vsix` en tu VS Code: `code --install-extension taglupa-lint-<versión>.vsix`.

## Estructura

```
src/
  extension.js     API de VS Code: diagnósticos (con debounce), arreglos rápidos, autocompletado, snippets extra,
                   y el inventario (vista, comandos, exportación)
  parse.js         compartido: segmentos de JS, plantillas, Babel, recorrido del AST, posiciones, detección de push/gtag
  analyzer.js      el lint (sin VS Code): busca las llamadas, aplica las reglas, comentarios de desactivación, arreglos
  rules.js         las reglas (RULES: id → severidad) y checkCall()
  static-value.js  nodo del AST → «valor estático» (literal, objeto, array, undefined o dinámico con tipo deducido)
  messages.js      textos en/es de avisos y arreglos
  events.js        eventos recomendados de GA4 (autocompletado) y eventNamePrefix()
  indexer/
    symbolic.js    «símbolos» (lit, obj, arr, param, imp, dyn): valores guardables y sustituibles entre archivos
    file-index.js  índice de un archivo: funciones, imports/exports, constantes, push/gtag/librerías y llamadas
    project-index.js  une los archivos: módulos, alias, emisores (punto fijo), tageos, destinos (sin VS Code)
  workspace-scanner.js  lee el workspace (findFiles, watcher, documentos sin guardar) → ProjectIndex
  inventory-tree.js     vista de árbol (por evento / destino y función / archivo)
  graph-model.js   inventario → nodos y conexiones, columnas y posiciones por capas (sin DOM)
  graph-panel.js   pestaña Webview del mapa (CSP con nonce, mensajes ready/open/rendered/error)
  webview/         graph.js (Cytoscape, vistas Capas y Red), graph3d.js (vista 3D, bundle aparte) y graph.css
  export.js        CSV y JSON del inventario
scripts/
  build.mjs        esbuild → dist/extension.cjs, dist/graph.js, dist/graph.css
  snippets.mjs     genera snippets/ga4.json (no editar el JSON a mano)
test/              node --test (*.test.mjs), fixtures/project.mjs (proyecto de ejemplo) y test/vscode/ (integración)
```

## Cómo funciona

- **Segmentos:** JS/TS/JSX/TSX se analizan enteros. En HTML, Vue, Svelte, PHP, Blade, Liquid, Handlebars y Twig solo el contenido de `<script>` (se saltan `type` que no sean JS, como `application/ld+json`); en Astro, también el frontmatter. `lang="ts"` activa TypeScript.
- **Posiciones:** cada segmento se parsea con espacios delante para que los offsets sean los del documento entero.
- **Plantillas:** en los lenguajes de plantilla, `{{ x }}`, `<?= x ?>` y `{!! x !!}` se tapan con `ǂ` (`TEMPLATE_MARK`, misma longitud) y pasan a ser valores desconocidos; `{% %}`, `<?php ?>` y los bloques de Handlebars pasan a espacios. Un string con `ǂ` (p. ej. `'{{ order.id }}'`) es un string dinámico, no un valor fijo.
- **Valores estáticos:** solo se avisa de lo que se puede demostrar. Un objeto con spread o claves calculadas es `partial`: no se dice que «falta» nada. El tipo de un valor dinámico se deduce cuando es seguro (`toFixed()` → string, `Number()` → number…).
- **Limpieza de ecommerce:** `ecommerce-not-cleared` mira el argumento anterior del mismo `push` y la sentencia anterior del mismo bloque. Si la llamada no es una sentencia propia (un `return`, una flecha), no se avisa.
- **Errores de sintaxis:** Babel usa `errorRecovery`. Si aun así no puede, `parseFailed` y la extensión mantiene los avisos anteriores.
- **Desactivar:** `// taglupa-lint-disable-next-line [reglas]`, `/* taglupa-lint-disable [reglas] */` (todo el archivo) o el ajuste `taglupaLint.disabledRules`. Dentro de JSX no se ofrece el arreglo «desactivar en esta línea» (el comentario se vería como texto).
- **Idioma:** `vscode.env.language` (`es*` → español). Los textos del manifiesto van en `package.nls.json` y `package.nls.es.json`.
- **Snippets:** `contributes.snippets` solo declara lenguajes que trae VS Code; para Vue, Svelte, Astro, Blade, Liquid y Twig se ofrecen desde `extension.js` (si se declaran y falta su extensión, VS Code muestra avisos).
- **Enlace a TagLupa:** el código de cada aviso (en el panel Problemas) enlaza a `taglupa.com` con `utm_source=vscode`, y existe el comando «TagLupa: Probar el dataLayer en vivo…».

## Inventario de tageos (0.2.0)

- **Tageo:** el punto del código donde queda fijado el nombre del evento. `sendToData('login', …)` en `Login.jsx` es un tageo; el `push` dentro de `sendToData` no.
- **Emisor:** función con nombre cuyo envío depende de sus parámetros (`event: name`). Se encuentran por punto fijo: un emisor puede llamar a otro (`track` → `sendToData`). Un emisor **al que nadie llama** deja de serlo y su envío cuenta como tageo con nombre dinámico (p. ej. un componente `Login({ eventName })` usado como `<Login/>`).
- **Función con evento fijo** (`trackLogin(method)` que hace `sendToData('login', …)`): el tageo está dentro y se guardan sus llamadas en `owner.calledFrom`.
- **Funciones con nombre:** declaraciones, `const f = () =>`, `useCallback`/`debounce`… (`FUNCTION_WRAPPERS`), métodos de objeto (`analytics.track`), de clase (`Tracker.track`), `export default`, `exports.x =`. Las funciones anónimas (callbacks) pertenecen a la función con nombre que las contiene, y sus parámetros son desconocidos.
- **Resolución de llamadas:** función local → import (relativo, alias de `tsconfig`/`jsconfig`, `@/` y `~/` → `src/`, re-exports, `export *`) → **por nombre** si hay un único emisor con ese nombre (`inferred: true`, líneas discontinuas en el grafo). `push` nunca se enlaza por nombre.
- **Archivos que se parsean:** los que mencionan `dataLayer`/`gtag`/librerías y, por rondas, los que mencionan el nombre de un emisor o de su archivo. Los demás solo se parsean si hace falta resolver una constante importada.
- **Destinos:** `dataLayer:<nombre>` (con contenedores GTM del snippet o de `gtm.js?id=…&l=…`) y `gtag` (con los `G-…` de `gtag('config')`). Cualquier nombre que contenga «datalayer» cuenta como dataLayer.
- **Librerías:** `sendGTMEvent`/`sendGAEvent` (@next/third-parties), `TagManager.dataLayer` (react-gtm-module), `$gtm.trackEvent` (vue-gtm), `pushTag` (angular-google-tag-manager), `ReactGA.event` (react-ga4). Se añaden en `librarySite()` de `file-index.js`.
- **Avisos en el inventario:** solo en tageos directos (push/gtag/librería), contando los hallazgos del lint dentro de la llamada. Los tageos vía helper aún no se validan con las reglas.
- **Accesos al mapa** (el icono de la cabecera de la vista solo se ve al pasar el mouse): primera fila del árbol «Abrir el mapa de tageos», barra de estado (`taglupaLint.statusBar`), aviso único tras el primer escaneo con tageos (`globalState` `taglupaLint.firstScanAnnounced`) y CodeLens sobre cada emisor (`taglupaLint.codeLens`) que abre el mapa con ese nodo seleccionado (`openGraph(focusId)` → mensaje `focus` al Webview).
- **Escaneo:** empieza al abrir la vista o, en segundo plano, 4 s después de activar la extensión (`AUTO_SCAN_DELAY_MS`); excluye `node_modules`, `dist`, `build`, minificados… (`DEFAULT_EXCLUDE`) y `taglupaLint.inventory.exclude`; máximo `taglupaLint.inventory.maxFiles`. Se actualiza con el watcher y con los cambios sin guardar (600 ms).
- **Rendimiento medido:** el repo de TagLupa (43 archivos) se indexa en ~200 ms.
- **Mapa:** columnas archivo → función con evento fijo → evento → emisores (por profundidad en la cadena) → destino. Al seleccionar un nodo se iluminan los elementos que **comparten tageos** con él (no todo lo conectado). Vista «Red» con `cose` y zoom mínimo 0.75.
- **Vista 3D:** `3d-force-graph` (three.js/WebGL) en `dist/graph3d.js` (~1,5 MB), que `graph.js` carga **solo al elegir «3D»** con un `<script>` con el mismo nonce (la URL va en `body[data-graph3d]`). Comparte selección, búsqueda, filtros y panel de detalle con las vistas 2D (Cytoscape sigue cargado y oculto: es la fuente de los filtros). Doble clic se detecta a mano (350 ms). Etiquetas con `three-spritetext`; con más de 160 nodos solo en eventos, emisores y destinos. Encuadre automático la primera vez que se estabiliza. El tooltip de 3d-force-graph usa HTML: el texto se escapa siempre.
- **Diseño del mapa:** fondo con degradado del color de acento + cuadrícula de puntos (`#grid`, `syncGrid()` la mueve con el viewport) + viñeta en temas oscuros; nodos con icono SVG por tipo (data URI) y halo (`underlay-*`) al pasar el mouse; conexiones con degradado origen → destino; las iluminadas «fluyen» (`animateFlow` anima `line-dash-offset`). Entrada animada por columnas (`intro()`), transiciones al cambiar de vista y encuadre de la selección a la izquierda del panel (`frameVisible`). Todo respeta `prefers-reduced-motion`. Zoom con la sensibilidad normal (no tocar `wheelSensitivity`: con 0.25 era lento); `textureOnViewport` con más de 800 elementos.
- **3D en temas oscuros:** bloom (`UnrealBloomPass`, umbral 0.38) + `OutputPass` + estrellas + entrada de cámara. La escena necesita `scene.background` opaco: con el lienzo transparente y bloom, el fondo sale gris.
- **Pruebas del mapa:** el panel envía `rendered` (nodos/conexiones) o `error`; la prueba de integración lo lee con el comando oculto `taglupaLint._graphState` y cambia de vista con `taglupaLint._graphSetLayout` (también prueba la 3D). `taglupaLint._inventory` devuelve el inventario.

## Convenciones

- Las reglas se mantienen alineadas con `src/viewer/classify.js` de TagLupa. Si cambia una regla allí, revisar aquí, y viceversa.
- Cada regla nueva necesita: entrada en `RULES`, texto en `messages.js` (en y es; hay un test que lo exige), fila en la tabla del README y pruebas.
- Nombres descriptivos: nada de variables de una letra.
- Antes de publicar, subir `version` en `package.json` y añadir la entrada en `CHANGELOG.md`.

## Pendiente

- Publisher del Marketplace: `khevingm` (ID de la extensión: `khevingm.taglupa-lint`; no cambiarlo o se pierden las instalaciones). Se sube el `.vsix` desde marketplace.visualstudio.com/manage (no hay token de `vsce`). Publicar también en **Open VSX** (Cursor, Windsurf, VSCodium) con `ovsx`.
- Repositorio en GitHub (privado) y campo `repository` en `package.json` (ahora se empaqueta con `--allow-missing-repository`).
- Página de documentación de cada regla en `taglupa.com` (p. ej. `/lint/<regla>`) y apuntar ahí el enlace del código del aviso.
- Capturas del mapa en `images/screenshots/` (hechas con un arnés que carga `dist/graph.js` en Edge headless). El README las enlaza con rutas relativas: para el Marketplace hace falta `repository` público o `vsce package --baseImagesUrl <url pública>`.
- Validar con las reglas los tageos que pasan por helpers (el payload sustituido ya está en el índice).
- Llamadas desde plantillas de Vue/Svelte/Angular (`@click="track('x')"`): ahora no se ven.
- Plan de medición (`taglupa.plan.json`): eventos y parámetros esperados por evento, comparado con el inventario (planificados sin implementar, implementados sin planificar, tipos).
- Exportar el mapa como informe HTML (para agencias; candidato a función Pro con la licencia de TagLupa).
- Usar en el lint los nombres de dataLayer detectados en el proyecto (ahora solo `taglupaLint.dataLayerNames`).
