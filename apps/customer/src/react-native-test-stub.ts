import React, { type ReactNode } from 'react';

type PrimitiveProps = Record<string, unknown> & { children?: ReactNode };

function primitive(name: string) {
  return function Primitive({ children, ...props }: PrimitiveProps) {
    return React.createElement(name, props, children);
  };
}

export const Button = primitive('Button');
export const ActivityIndicator = primitive('ActivityIndicator');
export const Pressable = primitive('Pressable');
export const Text = primitive('Text');
export const TextInput = primitive('TextInput');
export const View = primitive('View');
export const ScrollView = primitive('ScrollView');
export const KeyboardAvoidingView = primitive('KeyboardAvoidingView');
export const SafeAreaProvider = primitive('SafeAreaProvider');
export const SafeAreaView = primitive('SafeAreaView');
export const Platform = { OS: 'android' as string };
const backListeners = new Set<() => boolean>();
export const BackHandler = {
  addEventListener: (_event: string, listener: () => boolean) => {
    backListeners.add(listener);
    return { remove: () => void backListeners.delete(listener) };
  },
  /** Test seulement : appui sur le bouton retour. `false` : Android quitte l'application. */
  press: () => [...backListeners].reverse().some((listener) => listener()),
};
export const Linking = {
  getInitialURL: async () => null,
  addEventListener: () => ({ remove() {} }),
};

export function FlatList({
  data,
  ListEmptyComponent,
  ListFooterComponent,
  ListHeaderComponent,
  renderItem,
  ...props
}: PrimitiveProps & {
  data: unknown[];
  ListEmptyComponent?: ReactNode;
  ListFooterComponent?: ReactNode;
  ListHeaderComponent?: ReactNode;
  renderItem: (value: { item: unknown; index: number }) => ReactNode;
}) {
  return React.createElement(
    'FlatList',
    { ...props, data },
    ListHeaderComponent,
    data.length === 0 ? ListEmptyComponent : null,
    ...data.map((item, index) =>
      React.createElement(React.Fragment, { key: index }, renderItem({ item, index })),
    ),
    ListFooterComponent,
  );
}
