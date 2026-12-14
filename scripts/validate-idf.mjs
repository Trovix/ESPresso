import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { nativeExecutable } from './native-paths.mjs';
const idfPath = process.env.IDF_PATH;
if (!idfPath || !fs.existsSync(path.join(idfPath, 'tools/idf.py')))
  throw new Error(
    'Activate ESP-IDF first (export.ps1 on Windows, export.sh on macOS/Linux), then run npm run test:idf.',
  );
const core = nativeExecutable();
const request = (value) => {
  const r = JSON.parse(
    execFileSync(core, [], {
      input: JSON.stringify(value),
      encoding: 'utf8',
      windowsHide: true,
    }),
  );
  if (!r.ok) throw Error(r.error);
  return r.result;
};
const example = request({
  op: 'load',
  path: path.resolve('examples/pressure-node.espresso.json'),
}).project;
const folder = path.resolve('build/idf-validation');
fs.mkdirSync(folder, { recursive: true });
const python = process.env.IDF_PYTHON_ENV_PATH
  ? path.join(
      process.env.IDF_PYTHON_ENV_PATH,
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
    )
  : process.platform === 'win32'
    ? 'python'
    : 'python3';
const idf = path.join(idfPath, 'tools/idf.py');
for (const target of [example.target, 'esp32p4']) {
  const project = { ...example, target };
  // Start from a fresh export for each target.
  const exportParent = fs.mkdtempSync(path.join(folder, `${target}-`));
  const exported = request({ op: 'export', project, path: exportParent });
  for (const args of [['set-target', target], ['build']]) {
    execFileSync(python, [idf, ...args], {
      cwd: exported.path,
      stdio: 'inherit',
      windowsHide: true,
    });
  }
  const binary = path.join(exported.path, 'build', `${project.name}.bin`);
  if (!fs.existsSync(binary))
    throw new Error(`Firmware was not produced for ${target}: ${binary}`);
  console.log(`ESPresso export built for ${target}: ${binary}`);
}
