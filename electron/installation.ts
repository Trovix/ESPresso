import { app, dialog, shell } from 'electron';
import fs from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  atomicWrite,
  canonicalPath,
  compareVersions,
  inside,
  installCopy,
  installLocations,
  markRunning,
  pruneInstalled,
  readInstalled,
  samePath,
} from './install';

const locations = () =>
  installLocations(
    process.platform,
    os.homedir(),
    app.getPath('desktop'),
    app.getPath('downloads'),
    process.env,
  );
export const launchedExecutable = () =>
  process.platform === 'win32'
    ? process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
    : process.execPath;
const promptRecord = () =>
  path.join(app.getPath('userData'), 'install-prompt.json');

async function wasDismissed(source: string) {
  try {
    const value = JSON.parse(await fs.readFile(promptRecord(), 'utf8'));
    return value.source === source && value.version === app.getVersion();
  } catch {
    return false;
  }
}
async function dismiss(source: string) {
  await atomicWrite(
    promptRecord(),
    JSON.stringify({ source, version: app.getVersion() }) + '\n',
  );
}

async function installMac(): Promise<boolean> {
  if (app.isInApplicationsFolder()) return true;
  const source = app.getAppPath();
  if (await wasDismissed(source)) return true;
  let existing: { bundle: string; version: string } | undefined;
  for (const folder of [
    '/Applications',
    path.join(os.homedir(), 'Applications'),
  ]) {
    const bundle = path.join(folder, 'ESPresso.app');
    try {
      const plist = await fs.readFile(
        path.join(bundle, 'Contents', 'Info.plist'),
        'utf8',
      );
      const version = plist.match(
        /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/,
      )?.[1];
      if (
        version &&
        (!existing || compareVersions(version, existing.version) > 0)
      )
        existing = { bundle, version };
    } catch {
      /* No existing ESPresso bundle here. */
    }
  }
  const useExisting =
    existing && compareVersions(existing.version, app.getVersion()) >= 0;
  const answer = await dialog.showMessageBox({
    type: 'question',
    title: 'Install ESPresso',
    message: useExisting
      ? `ESPresso ${existing!.version} is already installed.`
      : 'Move ESPresso to Applications?',
    detail:
      'Your settings, libraries, templates and projects will stay where they are.',
    buttons: [
      useExisting
        ? 'Open installed copy'
        : existing
          ? 'Update ESPresso'
          : 'Install ESPresso',
      'Keep using portable',
    ],
    defaultId: 0,
    cancelId: 1,
  });
  if (answer.response !== 0) {
    await dismiss(source);
    return true;
  }
  if (useExisting) {
    const error = await shell.openPath(existing!.bundle);
    if (error) throw new Error(error);
    app.quit();
    return false;
  }
  let running = false;
  const moved = app.moveToApplicationsFolder({
    conflictHandler: (conflict) => {
      if (conflict === 'existsAndRunning') {
        running = true;
        return false;
      }
      return true;
    },
  });
  if (moved) return false; // Electron quits and relaunches the moved app itself.
  if (running) {
    await dialog.showMessageBox({
      type: 'info',
      message: 'Close the installed ESPresso before updating.',
      detail:
        'Save your work, close the other copy, then reopen this download to finish installing.',
    });
    app.quit();
    return false;
  }
  return true;
}

// Returns false when startup should stop because the installed copy is taking over.
export async function offerInstallation(): Promise<boolean> {
  if (!app.isPackaged || process.env.ESPRESSO_TEST_DATA) return true;
  try {
    if (process.platform === 'darwin') return await installMac();
    if (process.platform !== 'win32' && process.platform !== 'linux')
      return true;
    // An unpacked Windows development/package-test directory is not the downloadable portable EXE.
    if (process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_FILE)
      return true;
    const where = locations();
    const source = launchedExecutable();
    if (
      inside(
        await canonicalPath(path.join(where.root, 'versions')),
        await canonicalPath(source),
      )
    )
      return true;
    if (await wasDismissed(source)) return true;
    const existing = await readInstalled(where);
    const useExisting =
      existing && compareVersions(existing.version, app.getVersion()) >= 0;
    const answer = await dialog.showMessageBox({
      type: 'question',
      title: 'Install ESPresso',
      message: useExisting
        ? `ESPresso ${existing!.version} is already installed.`
        : existing
          ? 'Update installed ESPresso?'
          : 'Install ESPresso on this computer?',
      detail: useExisting
        ? 'Open your installed copy, or keep running this download.'
        : `${existing ? '' : 'Save your work and close any older ESPresso windows first. '}Install in ${where.root} and add ESPresso to your ${process.platform === 'win32' ? 'Start menu' : 'app launcher'}. Your settings, libraries, templates and projects will stay where they are.`,
      buttons: [
        useExisting
          ? 'Open installed copy'
          : existing
            ? 'Update ESPresso'
            : 'Install ESPresso',
        'Keep using portable',
      ],
      defaultId: 0,
      cancelId: 1,
      ...(!useExisting
        ? {
            checkboxLabel: 'Create a desktop shortcut',
            checkboxChecked: existing?.desktopShortcut ?? true,
          }
        : {}),
    });
    if (answer.response !== 0) {
      await dismiss(source);
      return true;
    }
    const installed = useExisting
      ? existing!
      : await installCopy({
          platform: process.platform,
          version: app.getVersion(),
          source: process.platform === 'win32' ? source : path.dirname(source),
          locations: where,
          desktopShortcut: answer.checkboxChecked,
          writeShortcut: (filename, target) =>
            shell.writeShortcutLink(filename, 'create', {
              target,
              cwd: path.dirname(target),
              description: 'ESPresso',
              icon: target,
              iconIndex: 0,
            }),
        });
    app.relaunch({ execPath: installed.executable, args: [] });
    app.quit();
    return false;
  } catch (error) {
    await dialog.showMessageBox({
      type: 'error',
      message: 'Could not install ESPresso',
      detail: `${error}\nYou can keep using this copy. Your existing installation and user files have been kept.`,
    });
    return true;
  }
}

export async function installedRestart(
  executable: unknown,
  version: unknown,
): Promise<string | null> {
  if (
    process.platform === 'darwin' ||
    typeof executable !== 'string' ||
    typeof version !== 'string'
  )
    return null;
  const installed = await readInstalled(locations());
  return installed &&
    (await samePath(installed.executable, executable)) &&
    installed.version === version &&
    compareVersions(version, app.getVersion()) > 0
    ? executable
    : null;
}

export async function trackInstalledProcess() {
  if (
    !app.isPackaged ||
    process.env.ESPRESSO_TEST_DATA ||
    process.platform === 'darwin'
  )
    return;
  const marker = await markRunning(locations(), launchedExecutable());
  if (marker)
    app.once('will-quit', () => {
      rmSync(marker, { force: true });
    });
}

export async function finishInstallation() {
  if (
    !app.isPackaged ||
    process.env.ESPRESSO_TEST_DATA ||
    process.platform === 'darwin'
  )
    return;
  const where = locations();
  const installed = await readInstalled(where);
  if (
    !installed ||
    !(await samePath(installed.executable, launchedExecutable()))
  )
    return;
  const source = installed.cleanup;
  // Remove only the downloaded application after the installed copy has successfully booted.
  // The downloaded archive and all user documents are left alone.
  for (let attempt = 0; source && attempt < 6; attempt++) {
    try {
      try {
        await fs.lstat(source);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        break;
      }
      await shell.trashItem(source);
      break;
    } catch {
      if (attempt === 5) {
        await dialog.showMessageBox({
          type: 'info',
          message: 'ESPresso is installed.',
          detail:
            'The downloaded copy could not be moved to the trash. You can remove it from Downloads yourself.',
        });
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  const current = await readInstalled(where);
  if (source && current?.executable === installed.executable) {
    delete current.cleanup;
    await atomicWrite(
      path.join(where.root, 'installation.json'),
      JSON.stringify(current, null, 2) + '\n',
    );
  }
  await pruneInstalled(where, launchedExecutable());
  // Give an old process which is finishing its shutdown time to release its files.
  setTimeout(() => {
    void pruneInstalled(where, launchedExecutable()).catch(() => {});
  }, 5000).unref();
}
