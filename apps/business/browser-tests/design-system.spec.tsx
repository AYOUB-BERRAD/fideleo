import { expect, test } from '@playwright/experimental-ct-react';
import { KeyboardAndFormHarness } from './design-system.story';

test('web primitives provide keyboard focus, RTL fields and persistent form values', async ({
  mount,
  page,
}) => {
  const component = await mount(<KeyboardAndFormHarness />);
  const keyboardButton = component.getByRole('button', { name: 'Keyboard action' });

  await page.keyboard.press('Tab');
  await expect(keyboardButton).toBeFocused();
  await expect(keyboardButton).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(component.getByLabel('Action count')).toHaveText('1');

  await page.keyboard.press('Tab');
  const rtlField = component.getByLabel('الاسم');
  await expect(rtlField).toBeFocused();
  await expect(rtlField).toHaveCSS('outline-style', 'solid');
  await expect(rtlField).toHaveCSS('direction', 'rtl');
  await rtlField.fill('مقهى فيديليو');
  await component.getByRole('button', { name: 'Validate' }).click();
  await expect(component.getByRole('alert', { name: '' }).first()).toContainText('القيمة مطلوبة');
  await expect(rtlField).toHaveValue('مقهى فيديليو');
  await expect(rtlField).toHaveAttribute('aria-invalid', 'true');

  await expect(component.getByRole('button', { name: 'Disabled action' })).toBeDisabled();
  await expect(component.getByRole('button', { name: 'Loading action' })).toBeDisabled();
  await expect(component.getByText('Loading state')).toBeVisible();
  await expect(component.getByText('Empty state')).toBeVisible();
  await expect(component.getByText('Error state')).toBeVisible();
  await expect(component.getByText('Forbidden state')).toBeVisible();
});
