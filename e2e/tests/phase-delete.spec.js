import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { ADMIN } from '../seed.mjs';

/**
 * Deleting one phase's feedback from a cohort, in a real browser.
 *
 * Two things are worth proving here that no unit test can. First, that the
 * workspace phase filter reaches the batch drill-down at all — the component
 * reads the phase from context, so if that screen were outside the filter's
 * scope the delete would silently be scoped to nothing. Second, that the
 * control is ABSENT while "All phases" is showing: there it would read as
 * "delete what is on screen" and mean "delete everything this cohort ever
 * collected", which is the one mistake this feature must not make possible.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(readFileSync(join(HERE, '..', '.fixtures.json'), 'utf8'));

const filter = (page) => page.getByLabel('Filter by collection phase');
const deleteBtn = (page) => page.getByRole('button', { name: /^Delete .* feedback$/ });

async function signIn(page) {
  await page.goto('/login');
  await page.locator('#email').fill(ADMIN.email);
  await page.locator('#password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin/, { timeout: 20_000 });
}

/* Options arrive one request after sign-in; reading them before that is a
   race against an empty select. */
async function openBatch(page) {
  await page.goto(`/admin/batch/${fx.batchId}`);
  const sel = filter(page);
  await expect(sel).toBeVisible();
  await expect(sel.locator('option')).not.toHaveCount(1);
  return sel;
}

test.describe.serial('deleting one phase of feedback', () => {
  test('the phase filter reaches the batch drill-down', async ({ page }) => {
    await signIn(page);
    const sel = await openBatch(page);
    await expect(sel).toHaveValue('all');

    const value = await sel.locator('option').nth(1).getAttribute('value');
    // Resolves only if the screen genuinely re-asks the API, scoped.
    const call = page.waitForRequest(
      (r) => /\/analytics\/batch\//.test(r.url()) && r.url().includes(`phase=${value}`)
    );
    await sel.selectOption(value);
    await call;
  });

  test('no delete is offered while All phases is showing', async ({ page }) => {
    await signIn(page);
    await openBatch(page);
    await expect(deleteBtn(page)).toHaveCount(0);
  });

  test('choosing a phase reveals a delete named after it', async ({ page }) => {
    await signIn(page);
    const sel = await openBatch(page);
    const label = await sel.locator('option').nth(1).textContent();
    await sel.selectOption(await sel.locator('option').nth(1).getAttribute('value'));

    const btn = deleteBtn(page);
    await expect(btn).toBeVisible();
    // Named for the phase, so its scope is legible before it is opened.
    expect(await btn.textContent()).toContain(label.trim());
  });

  test('going back to All phases takes the delete away again', async ({ page }) => {
    await signIn(page);
    const sel = await openBatch(page);
    await sel.selectOption(await sel.locator('option').nth(1).getAttribute('value'));
    await expect(deleteBtn(page)).toBeVisible();

    await sel.selectOption('all');
    await expect(deleteBtn(page)).toHaveCount(0);
  });

  test('the dialog states the cost and will not act on a nod', async ({ page }) => {
    await signIn(page);
    const sel = await openBatch(page);
    await sel.selectOption(await sel.locator('option').nth(1).getAttribute('value'));
    await deleteBtn(page).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    /* The seeded cohort has no feedback in that phase, so the honest answer
       is that there is nothing to delete — and no confirm field at all. */
    await expect(dialog.getByText(/no .* feedback .* to delete/i)).toBeVisible();
    await expect(dialog.locator('#purge-confirm')).toHaveCount(0);
  });

  test('a mentor is never shown the control', async ({ page }) => {
    /* Enforced on the server too, with its own test — but an admin-only
       action that renders for everyone invites the support ticket. */
    await page.goto('/login');
    await page.locator('#email').fill('e2e-mentor@test.local');
    await page.locator('#password').fill('e2e-mentor-pass-2026');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/trainer/, { timeout: 20_000 });

    await page.goto(`/trainer/batch/${fx.batchId}`);
    const sel = filter(page);
    await expect(sel).toBeVisible();
    await expect(sel.locator('option')).not.toHaveCount(1);
    await sel.selectOption(await sel.locator('option').nth(1).getAttribute('value'));
    await expect(deleteBtn(page)).toHaveCount(0);
  });
});
