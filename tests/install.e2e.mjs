import { expect } from '@playwright/test';
import { launchDesktop } from './electron.mjs';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'espresso-install-ui-'),
);
const profile = path.join(directory, 'profile');
const output = path.join(directory, 'restarted.json');
const env = {
  ...process.env,
  ESPRESSO_TEST_DATA: profile,
  XDG_DATA_HOME: path.join(directory, 'xdg'),
  LOCALAPPDATA: path.join(directory, 'local'),
  APPDATA: path.join(directory, 'roaming'),
};
const app = await launchDesktop({ env });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await expect(page.locator('.project-label')).toHaveText('New layout');
  await page
    .getByRole('button', { name: 'Task Drag onto canvas', exact: true })
    .click();
  await page
    .getByLabel('Task name', { exact: true })
    .fill('Keep my unsaved work');
  // Use the same install-location calculation as the shipped application.
  const compiled = await build({
    entryPoints: ['electron/install.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  });
  const { installLocations } = await import(
    `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
  );
  const locations = installLocations(
    process.platform,
    os.homedir(),
    path.join(directory, 'Desktop'),
    path.join(directory, 'Downloads'),
    env,
  );
  const executable = path.join(
    locations.root,
    'versions',
    '9.0.0-test',
    process.platform === 'win32' ? 'ESPresso.exe' : 'espresso-desktop',
  );
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, 'test executable; never launched');
  fs.writeFileSync(
    path.join(locations.root, 'installation.json'),
    JSON.stringify({ version: '9.0.0', executable, desktopShortcut: false }),
  );
  await app.evaluate(({ app, dialog }, output) => {
    const fs = process.getBuiltinModule('node:fs');
    globalThis.restartPrompts = 0;
    globalThis.savePrompts = 0;
    globalThis.cancelClose = true;
    dialog.showMessageBox = async (_window, options) => {
      if (options.message.includes('Restart to finish updating')) {
        globalThis.restartPrompts++;
        return { response: 0 };
      }
      if (options.title === 'Unsaved layout') {
        globalThis.savePrompts++;
        return { response: globalThis.cancelClose ? 2 : 1 };
      }
      throw new Error(`Unexpected dialog: ${options.message}`);
    };
    app.relaunch = (options) =>
      fs.writeFileSync(output, JSON.stringify(options));
  }, output);

  // macOS uses the native bundle conflict handler instead of this handoff.
  if (process.platform !== 'darwin') {
    await app.evaluate(({ app }, executable) => {
      app.emit('second-instance', {}, [], '', { executable, version: '9.0.0' });
    }, executable);
    await expect.poll(() => app.evaluate(() => globalThis.savePrompts)).toBe(1);
    await expect(page.getByLabel('Task name', { exact: true })).toHaveValue(
      'Keep my unsaved work',
    );
    assert.equal(fs.existsSync(output), false);

    await app.evaluate(({ app }, executable) => {
      globalThis.cancelClose = false;
      app.emit('second-instance', {}, [], '', { executable, version: '9.0.0' });
    }, executable);
    await expect.poll(() => fs.existsSync(output)).toBe(true);
    assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), {
      execPath: executable,
      args: [],
    });
  }
  console.log(JSON.stringify({ installRestartProtectsUnsavedLayout: true }));
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app.close().catch(() => {});
  fs.rmSync(directory, { recursive: true, force: true });
}
