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
  const { installCopy, installLocations } = await import(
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
  if (process.platform === 'win32') {
    const shortcut = path.join(directory, 'ESPresso.lnk');
    const target = await app.evaluate(
      ({ shell }, { shortcut, executable }) => {
        if (
          !shell.writeShortcutLink(shortcut, 'create', {
            target: executable,
            cwd: process.getBuiltinModule('node:path').dirname(executable),
            description: 'ESPresso',
            icon: executable,
            iconIndex: 0,
          })
        )
          throw new Error('Native Windows shortcut creation failed.');
        return shell.readShortcutLink(shortcut).target;
      },
      { shortcut, executable },
    );
    assert.equal(
      fs.realpathSync.native(target),
      fs.realpathSync.native(executable),
    );
  }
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
  if (process.platform === 'linux' && process.env.ESPRESSO_E2E_BINARY) {
    await app.close().catch(() => {});
    const originalBinary = process.env.ESPRESSO_E2E_BINARY;
    const managed = {
      ...locations,
      root: path.join(directory, 'managed'),
      applications: path.join(directory, 'launchers'),
    };
    const installed = await installCopy({
      platform: 'linux',
      version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
      source: path.dirname(originalBinary),
      locations: managed,
      desktopShortcut: false,
    });
    const migratedProfile = path.join(directory, 'migrated-profile');
    const libraries = path.join(migratedProfile, 'Libraries');
    fs.mkdirSync(libraries, { recursive: true });
    fs.writeFileSync(
      path.join(libraries, '.initialized'),
      'Legacy library catalog',
    );
    const custom = JSON.parse(
      fs.readFileSync(
        'defaults/libraries/msm-can.espresso-library.json',
        'utf8',
      ),
    );
    custom.id = 'my-library';
    custom.name = 'My_library';
    fs.writeFileSync(
      path.join(libraries, 'custom.json'),
      JSON.stringify(custom),
    );
    process.env.ESPRESSO_E2E_BINARY = installed.executable;
    let copied;
    try {
      copied = await launchDesktop({
        env: { ...env, ESPRESSO_TEST_DATA: migratedProfile },
      });
      const installedPage = await copied.firstWindow();
      await expect(installedPage.locator('.project-label')).toHaveText(
        'New layout',
      );
      await installedPage
        .locator('.tabs')
        .getByRole('button', { name: 'Libraries', exact: true })
        .click();
      await expect(
        installedPage.getByRole('button', {
          name: 'Remove library MSM_SPI',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        installedPage.getByRole('button', {
          name: 'Remove library My_library',
          exact: true,
        }),
      ).toBeVisible();
      assert.equal(
        fs.existsSync(path.join(libraries, 'msm-can.espresso-library.json')),
        false,
      );
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(libraries, 'custom.json'), 'utf8'))
          .name,
        'My_library',
      );
    } finally {
      process.env.ESPRESSO_E2E_BINARY = originalBinary;
      await copied?.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await copied?.close().catch(() => {});
    }
  }
  console.log(JSON.stringify({ installRestartProtectsUnsavedLayout: true }));
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app.close().catch(() => {});
  fs.rmSync(directory, { recursive: true, force: true });
}
