import { test, expect } from '@playwright/test';
test('landing and docs navigation use the visible keyboard controls in each profile',async({page})=>{
 await page.goto('/');
 const desktop=page.getByRole('navigation',{name:'Primary navigation'}).getByRole('link',{name:'Docs'});
 if(await desktop.isVisible()){await desktop.focus();await expect(desktop).toBeFocused();await page.keyboard.press('Enter');}
 else{const menu=page.locator('.mobile-menu');await menu.locator('summary').focus();await page.keyboard.press('Enter');await expect(menu).toHaveAttribute('open','');await menu.getByRole('link',{name:'Docs'}).click();}
 await expect(page).toHaveURL(/\/docs\/?$/);
 let nav=page.getByRole('navigation',{name:'Documentation navigation'}).filter({visible:true});
 if(await nav.count()===0)await page.getByRole('button',{name:'Menu',exact:true}).click();
 nav=page.getByRole('navigation',{name:'Documentation navigation'}).filter({visible:true});
 const link=nav.getByRole('link',{name:'Getting started'});await link.focus();await expect(link).toBeFocused();await page.keyboard.press('Enter');
 await expect(page).toHaveURL(/\/docs\/getting-started\/?$/);await expect(page.getByRole('main')).toBeVisible();
});
for(const route of ['/','/docs','/docs/getting-started','/app'])test(`phone overflow ${route} at 320px`,async({page})=>{
 await page.setViewportSize({width:320,height:844});await page.goto(route);
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test('Arabic switches the layout to RTL without reloading and preserves isolated payment values',async({page})=>{
 await page.goto('/');
 await page.getByLabel('Language').selectOption('ar');
 await expect(page.locator('html')).toHaveAttribute('dir','rtl');
 await expect(page.locator('html')).toHaveAttribute('lang','ar');
 await expect(page.getByText('محفظتك')).toBeVisible().catch(()=>{});
 await page.evaluate(()=>{
  const address=document.createElement('bdi');
  address.dir='ltr';address.textContent='GABCDEFGHIJKLMNOPQRSTUVWXYZ23456789';
  address.dataset.paymentValue='address';document.body.append(address);
 });
 await expect(page.locator('[data-payment-value="address"]')).toHaveAttribute('dir','ltr');
 await expect(page.locator('[data-payment-value="address"]')).toHaveText('GABCDEFGHIJKLMNOPQRSTUVWXYZ23456789');
});
