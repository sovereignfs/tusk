import { expect, test, type Browser, type Page } from '@playwright/test';
import { keepTheKit } from './helpers';
import { PORTS } from './ports';

/**
 * Two people of a standalone instance share a workspace (RFC 0001 §3.4, amendment 2): Ada makes a sealed workspace and board and adds Grace, Ada's
 * open Tusk hands Grace the keys through Tusk's vault, and Grace reads what Ada wrote. Taking someone off a board or out of the workspace asks first
 * (task 20.4), saying that what they already saw stays theirs. The instance is its own, with sign-up open, and each run signs up two new people.
 */
const SHARING = `http://localhost:${PORTS.sharing}`;
const PASSWORD = 'correct horse battery staple';
test.use({ baseURL: SHARING, viewport: { width: 1280, height: 800 } });
test.describe.configure({ timeout: 180_000 });

const unique = (stem: string) => `${stem} ${crypto.randomUUID().slice(0, 8)}`;

async function person(browser: Browser, name: string) {
  const context = await browser.newContext({
    baseURL: SHARING,
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const email = `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  await page.goto('/sign-up');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(
    page
      .getByRole('heading', { name: 'Save your recovery kit' })
      .or(page.getByRole('button', { name: 'User menu' })),
  ).toBeVisible({ timeout: 20_000 });
  await keepTheKit(page);
  return { page, email, close: () => context.close() };
}

/** Reloads `page` until `check` holds: what a key handed on in the background lets it read comes at the next read after the hand-over. */
async function eventually(page: Page, check: () => Promise<void>) {
  await expect(async () => {
    await page.reload();
    await check();
  }).toPass({ timeout: 90_000, intervals: [2_000] });
}

const openSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Workspace settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Workspace settings' });
  await expect(dialog).toBeVisible();
  return dialog;
};

test('a sealed workspace is shared: its keys reach the person added, and taking them off a board or out of it asks first', async ({
  browser,
}) => {
  const ada = await person(browser, 'Ada');
  const grace = await person(browser, 'Grace');

  // Ada makes a workspace, a board and a card: every name is sealed in her browser.
  const workspace = unique('Garden');
  await ada.page.goto('/');
  await ada.page.getByRole('button', { name: 'Create a workspace' }).first().click();
  await ada.page
    .getByRole('dialog', { name: 'Create a workspace' })
    .getByLabel('Name')
    .fill(workspace);
  await ada.page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(ada.page).toHaveURL(/\/w\/[0-9a-f-]{36}$/);
  const workspaceAddress = new URL(ada.page.url()).pathname;
  await ada.page.getByRole('button', { name: 'Create board' }).click();
  const create = ada.page.getByRole('dialog', { name: 'Create board' });
  await create.getByLabel('Name').fill('Spring planting');
  await create.getByRole('button', { name: 'Create board' }).click();
  await expect(ada.page).toHaveURL(/\/b\/[0-9a-f-]{36}$/);
  const boardAddress = new URL(ada.page.url()).pathname;
  const column = ada.page.locator('section[aria-label="Backlog"]');
  await column.getByRole('button', { name: 'Add a card' }).click();
  await column.getByLabel('Title of a new card in Backlog').fill('Order seeds');
  await column.getByLabel('Title of a new card in Backlog').press('Enter');
  await expect(column.getByLabel('Order seeds', { exact: true })).toBeVisible();

  // Ada adds Grace by her address.
  await ada.page.goto(workspaceAddress);
  let settings = await openSettings(ada.page);
  const people = settings.getByRole('region', { name: 'People' });
  await people.getByLabel('Add a person by email').fill(grace.email);
  await people.getByRole('button', { name: 'Add person' }).click();
  await expect(people.getByText(grace.email)).toBeVisible();
  await settings.getByRole('button', { name: 'Close' }).click();

  // Ada's open Tusk hands Grace the workspace's and the board's keys in the background; Grace then reads their names and the card.
  await ada.page.reload();
  await eventually(grace.page, async () => {
    await grace.page.goto(workspaceAddress);
    await expect(grace.page.getByRole('heading', { level: 1, name: workspace })).toBeVisible({
      timeout: 5_000,
    });
  });
  await eventually(grace.page, async () => {
    await grace.page.goto(boardAddress);
    await expect(
      grace.page
        .locator('section[aria-label="Backlog"]')
        .getByLabel('Order seeds', { exact: true }),
    ).toBeVisible({ timeout: 5_000 });
  });

  // Taking Grace off the board asks first, and Cancel changes nothing.
  await ada.page.goto(boardAddress);
  await ada.page.getByRole('button', { name: /Share board/ }).click();
  const share = ada.page.getByRole('dialog', { name: 'Share board' });
  await share.getByLabel('Add someone from the workspace').selectOption({ label: 'Grace' });
  await share.getByRole('button', { name: 'Add to board' }).click();
  const onBoard = share.getByRole('region', { name: 'People on the board' });
  await expect(onBoard.getByText('Grace')).toBeVisible();
  await onBoard.getByRole('button', { name: 'Remove Grace from the board' }).click();
  let confirm = ada.page.getByRole('dialog', { name: 'Remove Grace from this board?' });
  await expect(confirm).toContainText('can still see it while they are in the workspace');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(onBoard.getByText('Grace')).toBeVisible();
  await onBoard.getByRole('button', { name: 'Remove Grace from the board' }).click();
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(onBoard.getByText('Grace')).toHaveCount(0);
  await share.getByRole('button', { name: 'Close' }).click();

  // Out of the workspace: asked first, saying what stays with her, and then she reads nothing of it.
  await ada.page.goto(workspaceAddress);
  settings = await openSettings(ada.page);
  await settings.getByRole('button', { name: 'Remove Grace' }).click();
  confirm = ada.page.getByRole('dialog', { name: 'Remove Grace from this workspace?' });
  await expect(confirm).toContainText('what they have already seen or exported stays with them');
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(settings.getByRole('region', { name: 'People' }).getByText(grace.email)).toHaveCount(
    0,
  );
  await grace.page.goto(workspaceAddress);
  await expect(grace.page.getByRole('heading', { name: 'That is not here' })).toBeVisible();

  await ada.close();
  await grace.close();
});
