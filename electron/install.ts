import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type InstallLocations = {
  root: string;
  applications: string;
  desktop: string;
  downloads: string;
};
export type InstalledCopy = {
  version: string;
  executable: string;
  desktopShortcut: boolean;
  cleanup?: string;
};
export type ShortcutWriter = (filename: string, executable: string) => boolean;

export function installLocations(
  platform: string,
  home: string,
  desktop: string,
  downloads: string,
  env: NodeJS.ProcessEnv,
): InstallLocations {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return {
      root: path.join(local, 'Programs', 'ESPresso'),
      applications: path.join(
        roaming,
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs',
      ),
      desktop,
      downloads,
    };
  }
  const data =
    env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : path.join(home, '.local', 'share');
  return {
    root: path.join(data, 'ESPresso'),
    applications: path.join(data, 'applications'),
    desktop,
    downloads,
  };
}

export function inside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return (
    relative !== '' &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== '..' &&
    !path.isAbsolute(relative)
  );
}

export async function canonicalPath(filename: string): Promise<string> {
  try {
    return await fs.realpath(filename);
  } catch {
    return path.resolve(filename);
  }
}

export async function samePath(left: string, right: string): Promise<boolean> {
  return (
    path.relative(await canonicalPath(left), await canonicalPath(right)) === ''
  );
}

export function compareVersions(a: string, b: string): number {
  if (
    ![a, b].every((v) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v))
  )
    throw new Error('Use a stable ESPresso release to install.');
  const left = a.split('.').map(Number),
    right = b.split('.').map(Number);
  if (![...left, ...right].every(Number.isSafeInteger))
    throw new Error('Invalid release version.');
  for (let i = 0; i < 3; i++)
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return 0;
}

export async function atomicWrite(filename: string, content: string | Buffer) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content);
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function readInstalled(
  locations: InstallLocations,
): Promise<InstalledCopy | null> {
  try {
    const value = JSON.parse(
      await fs.readFile(path.join(locations.root, 'installation.json'), 'utf8'),
    );
    if (
      typeof value.version !== 'string' ||
      typeof value.executable !== 'string' ||
      typeof value.desktopShortcut !== 'boolean' ||
      !inside(
        await canonicalPath(path.join(locations.root, 'versions')),
        await canonicalPath(value.executable),
      )
    )
      return null;
    compareVersions(value.version, value.version);
    if (!(await fs.stat(value.executable)).isFile()) return null;
    if (
      value.cleanup !== undefined &&
      (typeof value.cleanup !== 'string' ||
        !inside(locations.downloads, value.cleanup))
    )
      delete value.cleanup;
    return value;
  } catch {
    return null;
  }
}

export function desktopEntry(executable: string, icon: string): string {
  if (/[\r\n\0=]/.test(executable) || /[\r\n\0]/.test(icon))
    throw new Error('This install path cannot be used in a desktop launcher.');
  // Desktop entries unescape string values before parsing Exec's quoted argument.
  const quoted = executable
    .replace(/%/g, '%%')
    .replace(/[\\"`$]/g, '\\$&')
    .replace(/\\/g, '\\\\');
  const iconValue = icon.replace(/\\/g, '\\\\');
  return `[Desktop Entry]\nType=Application\nName=ESPresso\nComment=Visual FreeRTOS layouts and ESP-IDF skeletons\nExec="${quoted}"\nIcon=${iconValue}\nTerminal=false\nCategories=Development;Engineering;\nStartupWMClass=ESPresso\n`;
}

export type InstallOptions = {
  platform: string;
  version: string;
  source: string;
  locations: InstallLocations;
  desktopShortcut: boolean;
  writeShortcut?: ShortcutWriter;
};

export async function installCopy(
  options: InstallOptions,
): Promise<InstalledCopy> {
  await fs.mkdir(options.locations.root, { recursive: true });
  const filename = path.join(options.locations.root, '.install-lock');
  let lock;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      lock = await fs.open(filename, 'wx');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const pid = Number(await fs.readFile(filename, 'utf8'));
      try {
        process.kill(pid, 0);
      } catch (probe) {
        if ((probe as NodeJS.ErrnoException).code === 'ESRCH') {
          await fs.rm(filename, { force: true });
          continue;
        }
      }
      throw new Error(
        'Another ESPresso installation is running. Wait for it to finish and try again.',
      );
    }
  }
  if (!lock) throw new Error('Could not lock the ESPresso installation.');
  try {
    await lock.writeFile(String(process.pid));
    const installed = await readInstalled(options.locations);
    if (installed && compareVersions(installed.version, options.version) >= 0)
      return installed;
    return await stageInstall(options);
  } finally {
    await lock.close();
    await fs.rm(filename, { force: true });
  }
}

async function stageInstall(options: InstallOptions): Promise<InstalledCopy> {
  const {
    platform,
    version,
    source,
    locations,
    desktopShortcut,
    writeShortcut,
  } = options;
  if (platform !== 'win32' && platform !== 'linux')
    throw new Error('Unsupported install platform.');
  compareVersions(version, version);
  const sourceStat = await fs.lstat(source);
  if (
    sourceStat.isSymbolicLink() ||
    (platform === 'win32' ? !sourceStat.isFile() : !sourceStat.isDirectory())
  )
    throw new Error('Open the downloaded ESPresso application to install it.');
  if (platform === 'linux') {
    if (
      inside(source, locations.root) ||
      path.resolve(source) === path.resolve(locations.downloads) ||
      !(await fs.stat(path.join(source, 'resources', 'app.asar'))).isFile() ||
      !(await fs.stat(path.join(source, 'espresso-desktop'))).isFile()
    )
      throw new Error(
        'Keep ESPresso in its extracted application folder before installing.',
      );
  }
  const versions = path.join(locations.root, 'versions');
  await fs.mkdir(versions, { recursive: true });
  const directory = await fs.mkdtemp(path.join(versions, `${version}-`));
  const executable = path.join(
    directory,
    platform === 'win32' ? 'ESPresso.exe' : 'espresso-desktop',
  );
  const backups = new Map<string, { content: Buffer; mode: number } | null>();
  async function remember(filename: string) {
    try {
      backups.set(filename, {
        content: await fs.readFile(filename),
        mode: (await fs.stat(filename)).mode,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      backups.set(filename, null);
    }
    await fs.mkdir(path.dirname(filename), { recursive: true });
  }
  try {
    // Each version gets its own directory: a running installation is never overwritten.
    if (platform === 'win32') await fs.copyFile(source, executable);
    else {
      await fs.cp(source, directory, {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
      });
      await fs.chmod(executable, 0o755);
    }
    await fs.writeFile(
      path.join(directory, '.espresso-install'),
      JSON.stringify({ version, executable: path.basename(executable) }) + '\n',
    );
    const shortcutName =
      platform === 'win32' ? 'ESPresso.lnk' : 'ESPresso.desktop';
    const shortcuts = [
      path.join(
        locations.applications,
        platform === 'linux' ? 'espresso.desktop' : shortcutName,
      ),
    ];
    // Keep an existing desktop shortcut current even if the user unticks the checkbox.
    const desktopFile = path.join(locations.desktop, shortcutName);
    let existingDesktop = false;
    try {
      existingDesktop = (await fs.stat(desktopFile)).isFile();
    } catch {
      /* No shortcut yet. */
    }
    if (desktopShortcut || existingDesktop) shortcuts.push(desktopFile);
    for (const filename of shortcuts) {
      await remember(filename);
      if (platform === 'win32') {
        const temporary = `${filename}.${randomUUID()}.lnk`;
        try {
          if (!writeShortcut?.(temporary, executable))
            throw new Error('Could not create the ESPresso shortcut.');
          await fs.rename(temporary, filename);
        } finally {
          await fs.rm(temporary, { force: true });
        }
      } else {
        await atomicWrite(
          filename,
          desktopEntry(
            executable,
            path.join(directory, 'resources', 'branding', 'espresso-mark.png'),
          ),
        );
        await fs.chmod(filename, 0o755);
      }
    }
    const installed: InstalledCopy = {
      version,
      executable,
      desktopShortcut: desktopShortcut || existingDesktop,
    };
    if (inside(locations.downloads, source)) installed.cleanup = source;
    await atomicWrite(
      path.join(locations.root, 'installation.json'),
      JSON.stringify(installed, null, 2) + '\n',
    );
    return installed;
  } catch (error) {
    // Restore launchers before removing the failed new copy. The previous installation remains usable.
    for (const [filename, backup] of backups) {
      if (backup === null)
        await fs.rm(filename, { force: true }).catch(() => {});
      else {
        await atomicWrite(filename, backup.content).catch(() => {});
        await fs.chmod(filename, backup.mode).catch(() => {});
      }
    }
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function markRunning(
  locations: InstallLocations,
  executable: string,
): Promise<string | null> {
  const resolved = await canonicalPath(executable);
  if (
    !inside(
      await canonicalPath(path.join(locations.root, 'versions')),
      resolved,
    )
  )
    return null;
  const directory = path.dirname(resolved);
  try {
    const owner = JSON.parse(
      await fs.readFile(path.join(directory, '.espresso-install'), 'utf8'),
    );
    if (owner.executable !== path.basename(executable)) return null;
    const marker = path.join(directory, `.running-${process.pid}`);
    await fs.writeFile(marker, 'ESPresso is using this installed version.\n');
    return marker;
  } catch {
    return null;
  }
}

export async function pruneInstalled(
  locations: InstallLocations,
  executable: string,
  alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  },
): Promise<void> {
  const installed = await readInstalled(locations);
  if (!installed || !(await samePath(installed.executable, executable))) return;
  const versions = path.join(locations.root, 'versions');
  for (const entry of await fs.readdir(versions, { withFileTypes: true })) {
    const directory = path.join(versions, entry.name);
    if (
      !entry.isDirectory() ||
      (await samePath(directory, path.dirname(executable)))
    )
      continue;
    try {
      const owner = JSON.parse(
        await fs.readFile(path.join(directory, '.espresso-install'), 'utf8'),
      );
      if (
        !['ESPresso.exe', 'espresso-desktop'].includes(owner.executable) ||
        typeof owner.version !== 'string' ||
        !entry.name.startsWith(`${owner.version}-`) ||
        compareVersions(owner.version, installed.version) > 0
      )
        continue;
      const files = await fs.readdir(directory);
      if (
        files.some(
          (name) =>
            /^\.running-\d+$/.test(name) && alive(Number(name.slice(9))),
        )
      )
        continue;
      await fs.rm(directory, { recursive: true, force: true });
    } catch {
      /* A running or inaccessible old copy can be cleaned on the next launch. */
    }
  }
}
