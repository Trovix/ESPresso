import { expect } from '@playwright/test';
import { launchDesktop } from './electron.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'espresso-canvas-'));
const placeholder = (id) => ({
  id,
  kind: 'placeholder',
  name: 'Work',
  note: '',
});
const task = (id, x, y, loop) => ({
  id,
  kind: 'task',
  name: id,
  symbol: id,
  position: { x, y },
  periodMs: 100,
  priority: 2,
  stackBytes: 4096,
  core: 'any',
  setup: [],
  loop,
});
const data = (id, x, y, delivery) => ({
  id,
  kind: 'struct',
  name: id,
  symbol: id,
  typeName: `${id}Data`,
  position: { x, y },
  delivery,
  capacity: 8,
  fields: [
    { id: `${id}-value`, name: 'value', type: 'uint32_t', initialValue: '0' },
  ],
});
const project = {
  version: 1,
  name: 'canvas-focus',
  target: 'esp32s3',
  libraries: [],
  nodes: [
    task('producer', 0, 0, [
      {
        id: 'send',
        kind: 'send',
        name: 'Send sample',
        note: '',
        structId: 'samples',
        localName: 'sample',
        timeoutMs: 0,
      },
      {
        id: 'notify',
        kind: 'notify',
        name: 'Notify worker',
        note: '',
        taskId: 'worker',
      },
    ]),
    data('samples', 350, 0, 'queue'),
    {
      ...task('consumer', 700, 0, [placeholder('consume')]),
      trigger: 'queue',
      queueId: 'samples',
      setup: [
        {
          id: 'read',
          kind: 'read',
          name: 'Read latest',
          note: '',
          structId: 'latest',
          localName: 'latest',
        },
      ],
    },
    data('latest', 350, 450, 'snapshot'),
    {
      ...task('worker', 0, 450, [placeholder('notified')]),
      trigger: 'notification',
    },
    task('unrelated', 700, 450, [
      {
        id: 'write',
        kind: 'write',
        name: 'Publish latest',
        note: '',
        structId: 'latest',
        localName: 'latest',
      },
    ]),
  ],
};
const layout = path.join(root, 'focus.espresso.json');
fs.writeFileSync(layout, JSON.stringify(project));
const app = await launchDesktop({
  env: { ...process.env, ESPRESSO_TEST_DATA: path.join(root, 'profile') },
});
const page = await app.firstWindow();
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
const edge = (id) => page.locator(`.react-flow__edge[data-id="${id}"]`);
try {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, layout);
  await page.getByRole('button', { name: 'Open layout', exact: true }).click();
  await expect(page.getByTestId('node-producer')).toBeVisible();
  await page.getByLabel('Show steps', { exact: true }).uncheck();
  await page.getByTestId('node-producer').locator('h3').click();
  for (const id of ['producer', 'samples', 'worker'])
    await expect(node(id)).toHaveClass(/focus-connected/);
  for (const id of ['consumer', 'latest', 'unrelated'])
    await expect(node(id)).toHaveClass(/focus-dimmed/);
  await expect(edge('send')).toHaveClass(/focus-connected/);
  await expect(edge('notify')).toHaveClass(/focus-connected/);
  await expect(edge('trigger:consumer:samples')).toHaveClass(/focus-dimmed/);
  await expect(node('unrelated')).toHaveCSS('opacity', '0.22');

  // Shared data is one hop away; its other consumers are not included.
  await page.getByTestId('node-consumer').locator('h3').click();
  for (const id of ['consumer', 'samples', 'latest'])
    await expect(node(id)).toHaveClass(/focus-connected/);
  for (const id of ['producer', 'worker', 'unrelated'])
    await expect(node(id)).toHaveClass(/focus-dimmed/);
  await expect(edge('read')).toHaveClass(/focus-connected/);
  await expect(edge('trigger:consumer:samples')).toHaveClass(/focus-connected/);
  await expect(edge('write')).toHaveClass(/focus-dimmed/);

  const datapoints = page.getByLabel('Show datapoints', { exact: true });
  await expect(datapoints).toBeChecked();
  const expanded = await page.getByTestId('node-samples').boundingBox();
  await datapoints.uncheck();
  await expect(page.locator('.node-fields')).toHaveCount(0);
  await expect(page.locator('.shared-node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(5);
  await expect
    .poll(
      async () => (await page.getByTestId('node-samples').boundingBox()).height,
    )
    .toBeLessThan(expanded.height);
  await datapoints.check();
  await expect(page.locator('.node-fields')).toHaveCount(2);

  await page.getByTestId('node-samples').locator('h3').click();
  for (const id of ['samples', 'producer', 'consumer'])
    await expect(node(id)).toHaveClass(/focus-connected/);
  for (const id of ['latest', 'worker', 'unrelated'])
    await expect(node(id)).toHaveClass(/focus-dimmed/);
  await expect(edge('send')).toHaveClass(/focus-connected/);
  await expect(edge('trigger:consumer:samples')).toHaveClass(/focus-connected/);
  await expect(edge('notify')).toHaveClass(/focus-dimmed/);
  await expect(edge('read')).toHaveClass(/focus-dimmed/);
  await page.getByTestId('node-latest').locator('h3').click();
  for (const id of ['latest', 'consumer', 'unrelated'])
    await expect(node(id)).toHaveClass(/focus-connected/);
  for (const id of ['samples', 'producer', 'worker'])
    await expect(node(id)).toHaveClass(/focus-dimmed/);
  await expect(edge('read')).toHaveClass(/focus-connected/);
  await expect(edge('write')).toHaveClass(/focus-connected/);
  await expect(edge('trigger:consumer:samples')).toHaveClass(/focus-dimmed/);
  await page.getByTestId('node-producer').locator('h3').click();
  await page.locator('.react-flow__pane').click({ position: { x: 10, y: 10 } });
  await expect(page.locator('.focus-dimmed')).toHaveCount(0);
  await expect(page.locator('.focus-connected')).toHaveCount(0);

  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1050, 720),
  );
  for (const label of ['Show steps', 'Show datapoints'])
    await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await expect(page.locator('.project-label')).toHaveText('canvas-focus');
  assert.deepEqual(JSON.parse(fs.readFileSync(layout, 'utf8')), project);
  assert.deepEqual(errors, []);
  fs.mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/canvas-overview.png' });
  await page.getByTestId('node-consumer').locator('h3').click();
  await datapoints.uncheck();
  await page.screenshot({ path: 'test-results/canvas-focus.png' });
  console.log(JSON.stringify({ oneHopSelectionAndDatapoints: true }));
} finally {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app.close().catch(() => {});
}
