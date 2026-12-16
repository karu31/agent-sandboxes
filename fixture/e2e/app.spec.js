import { expect, test } from '@playwright/test';

test('renders the app and counts clicks', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'sandbox-fixture' })).toBeVisible();
  await page.getByRole('button').click();
  await expect(page.getByRole('button')).toHaveText('Clicked 1 times');
});
