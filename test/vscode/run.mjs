// Prueba la extensión dentro de un VS Code real (el instalado, o uno descargado si no se encuentra),
// con un perfil temporal y sin otras extensiones.
import { runTests, downloadAndUnzipVSCode } from '@vscode/test-electron';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const installed = [
  process.env.VSCODE_PATH,
  join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
  '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
  '/usr/share/code/code',
].find((path) => path && existsSync(path));

const profile = mkdtempSync(join(tmpdir(), 'taglupa-lint-'));
try {
  await runTests({
    vscodeExecutablePath: installed || (await downloadAndUnzipVSCode('stable')),
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, 'test', 'vscode', 'suite.cjs'),
    launchArgs: [join(root, 'test', 'vscode', 'fixtures'), '--disable-extensions', '--user-data-dir', join(profile, 'data'), '--extensions-dir', join(profile, 'ext'), '--locale', 'es'],
  });
} catch (error) {
  console.error('Fallaron las pruebas en VS Code:', error.message || error);
  process.exitCode = 1;
} finally {
  // VS Code puede tardar en soltar sus logs: si no se puede borrar, se queda en la carpeta temporal.
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {}
}
