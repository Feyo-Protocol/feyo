import {test, expect} from '@playwright/test';
test('receipt page refuses an invalid fragment without a wallet or submission', async ({page}) => {
  await page.goto('/app/receipt#invalid');
  await expect(page.getByRole('heading',{name:/receipt/i}).first()).toBeVisible();
  await expect(page.locator('body')).toContainText(/invalid|incomplete|not valid|not a valid/i);
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
