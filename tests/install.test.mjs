import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['electron/install.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const install = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
);

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'espresso-install-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const locations = {
    root: path.join(root, 'Applications', 'ESPresso'),
    applications: path.join(root, 'launchers'),
    desktop: path.join(root, 'Desktop'),
    downloads: path.join(root, 'Downloads'),
  };
  await fs.mkdir(locations.downloads);
  const source = path.join(locations.downloads, 'ESPresso.exe');
  await fs.writeFile(source, 'portable release one');
  return { root, locations, source };
}
import { writeFileSync } from 'node:fs';
const shortcutWriter = (filename, executable) => {
  writeFileSync(filename, JSON.stringify({ target: executable }));
  return true;
};
const installedOptions = (f, version = '2.1.0', desktopShortcut = true) => ({
  platform: 'win32',
  version,
  source: f.source,
  locations: f.locations,
  desktopShortcut,
  writeShortcut: shortcutWriter,
});

test('first install creates launchers and a standalone copy, leaving user data untouched', async (t) => {
  const f = await fixture(t);
  const userFiles = path.join(
    f.root,
    'Documents',
    'ESPresso',
    'Libraries',
    'custom.json',
  );
  await fs.mkdir(path.dirname(userFiles), { recursive: true });
  await fs.writeFile(userFiles, 'my custom library');
  const result = await install.installCopy(installedOptions(f));
  assert.equal(
    await fs.readFile(result.executable, 'utf8'),
    'portable release one',
  );
  assert.equal(await fs.readFile(userFiles, 'utf8'), 'my custom library');
  assert.equal(await fs.readFile(f.source, 'utf8'), 'portable release one');
  for (const dir of [f.locations.applications, f.locations.desktop]) {
    const link = JSON.parse(
      await fs.readFile(path.join(dir, 'ESPresso.lnk'), 'utf8'),
    );
    assert.equal(link.target, result.executable);
  }
  assert.deepEqual(await install.readInstalled(f.locations), result);
});

test('an update leaves running files intact and replaces existing shortcuts', async (t) => {
  const f = await fixture(t);
  const old = await install.installCopy(installedOptions(f));
  await fs.writeFile(f.source, 'portable release two');
  const next = await install.installCopy(installedOptions(f, '2.2.0', false));
  assert.notEqual(next.executable, old.executable);
  assert.equal(
    await fs.readFile(old.executable, 'utf8'),
    'portable release one',
  );
  assert.equal(
    await fs.readFile(next.executable, 'utf8'),
    'portable release two',
  );
  assert.equal(
    JSON.parse(
      await fs.readFile(path.join(f.locations.desktop, 'ESPresso.lnk'), 'utf8'),
    ).target,
    next.executable,
  );
});

test('a shortcut failure restores the previous installation and launchers', async (t) => {
  const f = await fixture(t);
  const old = await install.installCopy(installedOptions(f));
  let written = 0;
  await assert.rejects(
    install.installCopy({
      ...installedOptions(f, '2.2.0'),
      writeShortcut: (filename, executable) =>
        ++written === 2 ? false : shortcutWriter(filename, executable),
    }),
    /shortcut/,
  );
  assert.deepEqual(await install.readInstalled(f.locations), old);
  assert.equal(
    (await fs.readdir(path.join(f.locations.root, 'versions'))).length,
    1,
  );
  for (const dir of [f.locations.desktop, f.locations.applications])
    assert.equal(
      JSON.parse(await fs.readFile(path.join(dir, 'ESPresso.lnk'), 'utf8'))
        .target,
      old.executable,
    );
});

test('desktop shortcuts are optional and receipt paths cannot escape the installation', async (t) => {
  const f = await fixture(t);
  await install.installCopy(installedOptions(f, '2.1.0', false));
  await assert.rejects(fs.stat(f.locations.desktop), { code: 'ENOENT' });
  await fs.writeFile(
    path.join(f.locations.root, 'installation.json'),
    JSON.stringify({
      version: '2.1.0',
      executable: f.source,
      desktopShortcut: false,
    }),
  );
  assert.equal(await install.readInstalled(f.locations), null);
  await assert.rejects(
    install.installCopy(installedOptions(f, '../outside')),
    /stable/,
  );
});

test('installation detection and cleanup recognise alternate paths to the same executable', async (t) => {
  const f = await fixture(t);
  const current = await install.installCopy(installedOptions(f));
  const alias = path.join(f.root, 'application-alias');
  await fs.symlink(
    f.locations.root,
    alias,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const executable = path.join(
    alias,
    path.relative(f.locations.root, current.executable),
  );
  assert.equal(await install.samePath(current.executable, executable), true);
  assert.ok(await install.markRunning(f.locations, executable));
  await install.pruneInstalled(f.locations, executable, () => false);
  assert.ok(await fs.stat(current.executable));
});

test('cleanup removes only owned inactive versions after the installed copy boots', async (t) => {
  const f = await fixture(t);
  const old = await install.installCopy(installedOptions(f));
  const next = await install.installCopy(installedOptions(f, '2.2.0'));
  const oldDir = path.dirname(old.executable);
  await fs.writeFile(path.join(oldDir, '.running-12345'), 'running');
  const unrelated = path.join(f.locations.root, 'versions', 'my-files');
  await fs.mkdir(unrelated);
  await fs.writeFile(path.join(unrelated, 'keep.txt'), 'keep');
  await install.pruneInstalled(f.locations, f.source, () => false);
  assert.ok(await fs.stat(old.executable));
  await install.pruneInstalled(f.locations, next.executable, () => true);
  assert.ok(await fs.stat(old.executable));
  await install.pruneInstalled(f.locations, next.executable, () => false);
  await assert.rejects(fs.stat(oldDir), { code: 'ENOENT' });
  assert.ok(await fs.stat(next.executable));
  assert.equal(
    await fs.readFile(path.join(unrelated, 'keep.txt'), 'utf8'),
    'keep',
  );
});

test('a running installer is not interrupted and an older download cannot replace a newer install', async (t) => {
  const f = await fixture(t);
  const current = await install.installCopy(installedOptions(f, '2.2.0'));
  assert.deepEqual(
    await install.installCopy(installedOptions(f, '2.1.0')),
    current,
  );
  const lock = path.join(f.locations.root, '.install-lock');
  await fs.writeFile(lock, String(process.pid));
  await assert.rejects(
    install.installCopy(installedOptions(f, '2.3.0')),
    /Another ESPresso installation/,
  );
  assert.equal(await fs.readFile(lock, 'utf8'), String(process.pid));
  assert.deepEqual(await install.readInstalled(f.locations), current);
});

test('cleanup leaves a newer version being staged by an installer alone', async (t) => {
  const f = await fixture(t);
  const current = await install.installCopy(installedOptions(f, '2.1.0'));
  const staged = path.join(f.locations.root, 'versions', '2.2.0-staging');
  await fs.mkdir(staged);
  await fs.writeFile(
    path.join(staged, '.espresso-install'),
    JSON.stringify({ version: '2.2.0', executable: 'ESPresso.exe' }),
  );
  await install.pruneInstalled(f.locations, current.executable, () => false);
  assert.ok(await fs.stat(staged));
});

test('Linux installs the complete folder and quotes launcher paths without a shell', async (t) => {
  const f = await fixture(t);
  const source = path.join(f.locations.downloads, 'ESPresso with spaces');
  await fs.mkdir(path.join(source, 'resources', 'branding'), {
    recursive: true,
  });
  await fs.writeFile(path.join(source, 'resources', 'app.asar'), 'app');
  await fs.writeFile(
    path.join(source, 'resources', 'branding', 'espresso-mark.png'),
    'icon',
  );
  await fs.writeFile(path.join(source, 'espresso-desktop'), 'executable');
  const result = await install.installCopy({
    platform: 'linux',
    version: '2.1.0',
    source,
    locations: f.locations,
    desktopShortcut: true,
  });
  assert.equal(
    await fs.readFile(
      path.join(path.dirname(result.executable), 'resources', 'app.asar'),
      'utf8',
    ),
    'app',
  );
  assert.match(
    await fs.readFile(
      path.join(f.locations.applications, 'espresso.desktop'),
      'utf8',
    ),
    /Exec=".*espresso-desktop"/,
  );
  const entry = install.desktopEntry(
    '/home/a $`"\\%/espresso',
    '/home/a\\b/icon.png',
  );
  assert.ok(entry.includes('\\\\$'));
  assert.ok(entry.includes('\\\\`'));
  assert.ok(entry.includes('\\\\"'));
  assert.ok(entry.includes('\\\\\\\\'));
  assert.ok(entry.includes('%%'));
  assert.throws(() => install.desktopEntry('/bad\npath', '/icon'), /path/);
});

// Exercise the real startup controller with Electron's UI/OS calls substituted.
// No test can write launchers or install files outside its temporary home.
async function startup(t, platform = 'linux') {
  const f = await fixture(t);
  const home = f.root;
  const sourceDir = path.join(f.locations.downloads, 'ESPresso');
  await fs.mkdir(path.join(sourceDir, 'resources'), { recursive: true });
  await fs.writeFile(path.join(sourceDir, 'resources', 'app.asar'), 'app');
  await fs.writeFile(path.join(sourceDir, 'espresso-desktop'), 'executable');
  const runtime = {
    platform,
    executable: path.join(sourceDir, 'espresso-desktop'),
    home,
    env: {
      LOCALAPPDATA: path.join(home, 'Local'),
      APPDATA: path.join(home, 'Roaming'),
      XDG_DATA_HOME: path.join(home, 'data'),
    },
    responses: [],
    prompts: [],
    relaunches: [],
    quit: 0,
    trashed: [],
    version: '2.1.0',
    packaged: true,
    inApplications: false,
    moved: 0,
  };
  if (platform === 'win32') runtime.env.PORTABLE_EXECUTABLE_FILE = f.source;
  runtime.app = {
    getPath: (name) =>
      ({
        desktop: f.locations.desktop,
        downloads: f.locations.downloads,
        userData: path.join(home, 'profile'),
      })[name],
    getVersion: () => runtime.version,
    getAppPath: () => path.join(sourceDir, 'resources', 'app.asar'),
    get isPackaged() {
      return runtime.packaged;
    },
    isInApplicationsFolder: () => runtime.inApplications,
    moveToApplicationsFolder: () => {
      runtime.moved++;
      return true;
    },
    relaunch: (options) => runtime.relaunches.push(options),
    quit: () => runtime.quit++,
    once: () => {},
  };
  runtime.dialog = {
    showMessageBox: async (...args) => {
      const options = args.at(-1);
      runtime.prompts.push(options);
      return (
        runtime.responses.shift() || { response: 1, checkboxChecked: false }
      );
    },
  };
  runtime.shell = {
    writeShortcutLink: (filename, _op, options) =>
      shortcutWriter(filename, options.target),
    openPath: async () => '',
    trashItem: async (filename) => {
      runtime.trashed.push(filename);
      await fs.rm(filename, { recursive: true, force: true });
    },
  };
  globalThis.espressoInstallRuntime = runtime;
  t.after(() => {
    delete globalThis.espressoInstallRuntime;
  });
  const bundle = await build({
    entryPoints: ['electron/installation.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    define: {
      'process.platform': 'globalThis.espressoInstallRuntime.platform',
      'process.execPath': 'globalThis.espressoInstallRuntime.executable',
      'process.env': 'globalThis.espressoInstallRuntime.env',
    },
    plugins: [
      {
        name: 'electron-fixture',
        setup(build) {
          build.onResolve({ filter: /^(electron|node:os)$/ }, (args) => ({
            path: args.path,
            namespace: 'fixture',
          }));
          build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
            contents:
              args.path === 'electron'
                ? 'export const {app, dialog, shell} = globalThis.espressoInstallRuntime;'
                : 'export default {homedir: () => globalThis.espressoInstallRuntime.home};',
            loader: 'js',
          }));
        },
      },
    ],
  });
  const controller = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}#${randomUUID()}`
  );
  return {
    f,
    runtime,
    controller,
    locations: install.installLocations(
      platform,
      home,
      f.locations.desktop,
      f.locations.downloads,
      runtime.env,
    ),
  };
}

for (const platform of ['linux', 'win32']) {
  test(`${platform}: downloaded app installs once, relaunches, and cleans Downloads only after boot`, async (t) => {
    const { runtime, controller, locations } = await startup(t, platform);
    runtime.responses.push({ response: 0, checkboxChecked: true });
    assert.equal(await controller.offerInstallation(), false);
    assert.equal(runtime.quit, 1);
    assert.equal(runtime.prompts.length, 1);
    const installed = await install.readInstalled(locations);
    assert.equal(runtime.relaunches[0].execPath, installed.executable);
    assert.equal(runtime.trashed.length, 0);
    runtime.executable = installed.executable;
    if (platform === 'win32')
      runtime.env.PORTABLE_EXECUTABLE_FILE = installed.executable;
    assert.equal(await controller.offerInstallation(), true);
    assert.equal(runtime.prompts.length, 1);
    await controller.finishInstallation();
    assert.deepEqual(runtime.trashed, [installed.cleanup]);
    assert.ok(await fs.stat(installed.executable));
  });
  test(`${platform}: portable choice is remembered per release, and old downloads cannot downgrade`, async (t) => {
    const { runtime, controller, locations, f } = await startup(t, platform);
    assert.equal(await controller.offerInstallation(), true);
    assert.equal(await controller.offerInstallation(), true);
    assert.equal(runtime.prompts.length, 1);
    runtime.version = '2.2.0';
    runtime.responses.push({ response: 0, checkboxChecked: false });
    assert.equal(await controller.offerInstallation(), false);
    const installed = await install.readInstalled(locations);
    await fs.rm(path.join(f.root, 'profile', 'install-prompt.json'));
    runtime.version = '2.1.0';
    runtime.responses.push({ response: 0 });
    assert.equal(await controller.offerInstallation(), false);
    assert.equal(runtime.prompts.at(-1).buttons[0], 'Open installed copy');
    assert.deepEqual(await install.readInstalled(locations), installed);
  });
}

test('macOS uses the native Applications move and leaves portable choice alone', async (t) => {
  const { runtime, controller } = await startup(t, 'darwin');
  runtime.responses.push({ response: 0 });
  assert.equal(await controller.offerInstallation(), false);
  assert.equal(runtime.moved, 1);
  runtime.inApplications = true;
  assert.equal(await controller.offerInstallation(), true);
  assert.equal(runtime.prompts.length, 1);
});

test('macOS asks the user to close a running installed copy without replacing it', async (t) => {
  const { runtime, controller } = await startup(t, 'darwin');
  runtime.responses.push({ response: 0 });
  runtime.app.moveToApplicationsFolder = ({ conflictHandler }) => {
    assert.equal(conflictHandler('existsAndRunning'), false);
    return false;
  };
  assert.equal(await controller.offerInstallation(), false);
  assert.match(runtime.prompts.at(-1).message, /Close the installed ESPresso/);
  assert.equal(runtime.quit, 1);
  assert.equal(runtime.relaunches.length, 0);
});

test('failed installation reports the error and keeps the downloaded copy usable', async (t) => {
  const { runtime, controller } = await startup(t);
  await fs.rm(
    path.join(path.dirname(runtime.executable), 'resources', 'app.asar'),
  );
  runtime.responses.push({ response: 0, checkboxChecked: true });
  assert.equal(await controller.offerInstallation(), true);
  assert.equal(runtime.prompts.at(-1).message, 'Could not install ESPresso');
  assert.equal(runtime.quit, 0);
  assert.equal(runtime.relaunches.length, 0);
  assert.ok(await fs.stat(runtime.executable));
});

test('development builds and existing packaged tests do not install or prompt', async (t) => {
  const { runtime, controller } = await startup(t);
  runtime.packaged = false;
  assert.equal(await controller.offerInstallation(), true);
  runtime.packaged = true;
  runtime.env.ESPRESSO_TEST_DATA = '/test-profile';
  assert.equal(await controller.offerInstallation(), true);
  assert.equal(runtime.prompts.length, 0);
});
