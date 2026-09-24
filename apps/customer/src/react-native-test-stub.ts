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
