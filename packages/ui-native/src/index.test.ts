import { createElement, useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { TextInput as NativeTextInput } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import {
  Button,
  EmptyState,
  ErrorState,
  ForbiddenState,
  FormField,
  LoadingState,
  TextField,
} from './index';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function render(element: ReturnType<typeof createElement>): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(element);
  });
  return renderer;
}

function primitive(root: ReactTestInstance, name: string) {
  return root.findAll((node) => String(node.type) === name)[0]!;
}

describe('@fideleo/ui-native public primitives', () => {
  it('gives a control used directly in FormField an accessible name from its label', () => {
    const renderer = render(
      createElement(FormField, {
        children: createElement(NativeTextInput, { onChangeText: () => undefined, value: '' }),
        label: 'Name',
      }),
    );

    expect(primitive(renderer.root, 'TextInput').props.accessibilityLabel).toBe('Name');
  });

  it('announces required fields while preserving custom accessibility and disabled RTL state', () => {
    const required = render(
      createElement(TextField, {
        label: 'Name',
        onChangeText: () => undefined,
        required: true,
        value: '',
      }),
    );
    expect(primitive(required.root, 'TextInput').props.accessibilityLabel).toBe('Name, Required');

    const customized = render(
      createElement(TextField, {
        accessibilityHint: 'يظهر في الملف',
        accessibilityLabel: 'الاسم المفضل',
        direction: 'rtl',
        disabled: true,
        label: 'الاسم',
        onChangeText: () => undefined,
        required: true,
        requiredAnnouncement: 'مطلوب',
        value: '',
      }),
    );
    expect(primitive(customized.root, 'TextInput').props).toMatchObject({
      accessibilityHint: 'يظهر في الملف',
      accessibilityLabel: 'الاسم المفضل, مطلوب',
      accessibilityState: { disabled: true },
      editable: false,
    });
  });

  it('uses an accessible 48px touch target and blocks disabled/loading actions', () => {
    const onPress = vi.fn();
    const renderer = render(createElement(Button, { label: 'Continue', loading: true, onPress }));
    const pressable = primitive(renderer.root, 'Pressable');
    expect(pressable.props).toMatchObject({
      accessibilityLabel: 'Continue',
      accessibilityRole: 'button',
      accessibilityState: { busy: true, disabled: true },
      disabled: true,
      onPress: undefined,
    });
    expect(pressable.props.style[0]).toMatchObject({ minHeight: 48, minWidth: 48 });
    expect(onPress).not.toHaveBeenCalled();
  });

  it('keeps controlled input after an error appears and exposes it to assistive technology', () => {
    function Harness() {
      const [value, setValue] = useState('');
      const [error, setError] = useState<string>();
      return createElement(
        'Harness',
        null,
        createElement(TextField, {
          error,
          hint: 'Visible to the store',
          label: 'Name',
          onChangeText: setValue,
          value,
        }),
        createElement(Button, { label: 'Validate', onPress: () => setError('Required') }),
      );
    }
    const renderer = render(createElement(Harness));
    act(() => primitive(renderer.root, 'TextInput').props.onChangeText('Kept value'));
    act(() => primitive(renderer.root, 'Pressable').props.onPress());
    expect(primitive(renderer.root, 'TextInput').props).toMatchObject({
      accessibilityLabel: 'Name',
      accessibilityHint: 'Required',
      value: 'Kept value',
    });
    expect(renderer.root.findAllByProps({ accessibilityRole: 'alert' }).length).toBeGreaterThan(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('Required');
  });

  it('renders a usable RTL text field with logical layout and scalable text', () => {
    const renderer = render(
      createElement(TextField, {
        direction: 'rtl',
        label: 'الاسم',
        onChangeText: () => undefined,
        value: 'مقهى',
      }),
    );
    const input = primitive(renderer.root, 'TextInput');
    expect(input.props.style[0]).toMatchObject({ textAlign: 'right', writingDirection: 'rtl' });
    expect(input.props.allowFontScaling).not.toBe(false);
    const container = renderer.root
      .findAll((node) => String(node.type) === 'View')
      .find((node) => node.props.style?.direction === 'rtl');
    expect(container).toBeDefined();
  });

  it('exposes loading, empty, error and forbidden states without platform text defaults', () => {
    const renderer = render(
      createElement(
        'States',
        null,
        createElement(LoadingState, { title: 'جار التحميل', direction: 'rtl' }),
        createElement(EmptyState, { title: 'Empty' }),
        createElement(ErrorState, { title: 'Error' }),
        createElement(ForbiddenState, { title: 'Forbidden' }),
      ),
    );
    expect(
      renderer.root.findAll((node) => node.props.accessibilityState?.busy === true).length,
    ).toBeGreaterThan(0);
    expect(renderer.root.findAllByProps({ accessibilityRole: 'alert' }).length).toBeGreaterThan(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('Forbidden');
  });
});
