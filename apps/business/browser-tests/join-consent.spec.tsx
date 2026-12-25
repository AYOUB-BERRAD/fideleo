import { expect, test } from '@playwright/experimental-ct-react';
import { ExclusiveChoices } from '../app/join/exclusive-choices';

test('donner son accord et le retirer ne peuvent pas être cochés ensemble', async ({ mount }) => {
  const component = await mount(
    <ExclusiveChoices>
      <label>
        <input type="checkbox" name="wallet" value="oui" /> J’accepte
      </label>
      <select aria-label="Jour" defaultValue="">
        <option value="">Jour</option>
        <option value="15">15</option>
      </select>
      <label>
        <input type="checkbox" name="retrait" value="oui" /> Je retire
      </label>
    </ExclusiveChoices>,
  );
  const accept = component.getByLabel('J’accepte');
  const withdraw = component.getByLabel('Je retire');
  await accept.check();
  await component.getByLabel('Jour').selectOption('15');
  await expect(accept).toBeChecked();
  await withdraw.check();
  await expect(accept).not.toBeChecked();
  await accept.check();
  await expect(withdraw).not.toBeChecked();
  await accept.uncheck();
  await expect(withdraw).not.toBeChecked();
});
