import { expect, test } from '@playwright/experimental-ct-react';
import { MerchantPickerStory } from './merchant-picker.story';

test('lists merchants by name and hides the choice when there is only one', async ({ mount }) => {
  const component = await mount(<MerchantPickerStory names={['Boost', 'Café Atlas']} />);
  const choice = component.getByLabel('Commerce');
  await expect(choice.locator('option')).toHaveText(['Boost', 'Café Atlas']);
  await expect(choice.locator('option:checked')).toHaveText('Café Atlas');
  await component.update(<MerchantPickerStory names={['Boost']} />);
  await expect(choice).toHaveCount(0);
  await component.update(<MerchantPickerStory names={[]} />);
  await expect(component).toContainText('Aucun commerce');
  await component.update(<MerchantPickerStory names={null} />);
  await expect(component.getByRole('alert')).toContainText('Réessayez');
});
