import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { Button, EmptyState, ErrorState, ForbiddenState, LoadingState, TextField } from './index';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function render(element: ReturnType<typeof createElement>): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(element);
  });
  return renderer;
}

describe('@fideleo/ui-web public primitives', () => {
  it('makes disabled and loading buttons unavailable and exposes busy state', () => {
    const disabled = render(createElement(Button, { disabled: true }, 'Disabled'));
    expect(disabled.root.findByType('button').props).toMatchObject({ disabled: true });

    const loading = render(
      createElement(Button, { loading: true, loadingLabel: 'Please wait' }, 'Submit'),
    );
    expect(loading.root.findByType('button').props).toMatchObject({
      disabled: true,
      'aria-busy': true,
    });
    expect(JSON.stringify(loading.toJSON())).toContain('Please wait');
  });

  it('applies a visible focus treatment to keyboard-focusable controls', () => {
    const renderer = render(createElement(Button, null, 'Continue'));
    const control = renderer.root.findByType('button');
    act(() => control.props.onFocus({}));
    expect(renderer.root.findByType('button').props.style).toMatchObject({
      outline: expect.stringContaining('solid'),
      outlineOffset: 2,
    });
  });

  it('associates label, help and announced error without owning the entered value', () => {
    const renderer = render(
      createElement(TextField, {
        error: 'Required value',
        hint: 'Public name',
        id: 'display-name',
        label: 'Name',
        onChange: () => undefined,
        value: 'Kept value',
      }),
    );
    const input = renderer.root.findByType('input');
    expect(input.props).toMatchObject({
      id: 'display-name',
      value: 'Kept value',
      'aria-invalid': true,
      'aria-describedby': 'display-name-hint display-name-error',
    });
    expect(renderer.root.findByType('label').props.htmlFor).toBe('display-name');
    expect(renderer.root.findByProps({ role: 'alert' }).children).toContain('Required value');
  });

  it('exposes loading, empty, error and forbidden states with semantic status roles', () => {
    const renderer = render(
      createElement(
        'main',
        null,
        createElement(LoadingState, { title: 'Loading' }),
        createElement(EmptyState, { title: 'Empty' }),
        createElement(ErrorState, { title: 'Error' }),
        createElement(ForbiddenState, { title: 'Forbidden' }),
      ),
    );
    expect(renderer.root.findAllByProps({ role: 'status' }).length).toBeGreaterThanOrEqual(3);
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    expect(JSON.stringify(renderer.toJSON())).toContain('Forbidden');
  });
});
