import { colors, dimensions, elevation, radii, spacing, typography } from '@fideleo/design-tokens';
import {
  cloneElement,
  isValidElement,
  useId,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

export type Direction = 'ltr' | 'rtl';
export type FeedbackTone = 'success' | 'information' | 'warning' | 'error';

const bodyText: TextStyle = {
  color: colors.textPrimary,
  fontFamily: typography.family.native,
  fontSize: typography.size.body,
  lineHeight: typography.lineHeight.body,
};

export interface ButtonProps extends Omit<PressableProps, 'children' | 'disabled' | 'style'> {
  disabled?: boolean;
  label: string;
  loading?: boolean;
  loadingLabel?: string;
  style?: StyleProp<ViewStyle>;
  variant?: 'primary' | 'secondary' | 'danger';
}

export function Button({
  accessibilityLabel,
  disabled = false,
  label,
  loading = false,
  loadingLabel,
  onPress,
  onPressIn,
  onPressOut,
  style,
  variant = 'primary',
  ...props
}: ButtonProps) {
  const [pressed, setPressed] = useState(false);
  const unavailable = disabled || loading;
  const visibleLabel = loading && loadingLabel ? loadingLabel : label;
  const palette =
    variant === 'primary'
      ? {
          background: pressed ? colors.interactivePressed : colors.interactive,
          border: colors.interactive,
          text: colors.onInteractive,
        }
      : variant === 'danger'
        ? {
            background: pressed ? colors.dangerSurface : colors.surface,
            border: colors.danger,
            text: colors.danger,
          }
        : {
            background: pressed ? colors.background : colors.surface,
            border: colors.borderStrong,
            text: colors.textPrimary,
          };

  return (
    <Pressable
      {...props}
      accessibilityLabel={accessibilityLabel ?? visibleLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: unavailable, busy: loading }}
      disabled={unavailable}
      hitSlop={2}
      onPress={unavailable ? undefined : onPress}
      onPressIn={(event) => {
        setPressed(true);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        setPressed(false);
        onPressOut?.(event);
      }}
      style={[
        {
          alignItems: 'center',
          backgroundColor: unavailable ? colors.border : palette.background,
          borderColor: unavailable ? colors.border : palette.border,
          borderRadius: radii.md,
          borderWidth: 1,
          flexDirection: 'row',
          gap: spacing.sm,
          justifyContent: 'center',
          minHeight: dimensions.touchTarget,
          minWidth: dimensions.touchTarget,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.sm,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator accessibilityElementsHidden color={colors.textDisabled} />
      ) : null}
      <Text
        style={{
          ...bodyText,
          color: unavailable ? colors.textDisabled : palette.text,
          fontWeight: String(typography.weight.semibold) as TextStyle['fontWeight'],
        }}
      >
        {visibleLabel}
      </Text>
    </Pressable>
  );
}

export interface FormFieldControlAccessibilityProps {
  accessibilityHint?: string;
  accessibilityLabel?: string;
}

export interface FormFieldProps {
  children:
    | ReactElement<FormFieldControlAccessibilityProps>
    | ((props: FormFieldControlAccessibilityProps) => ReactNode);
  direction?: Direction;
  error?: string;
  hint?: string;
  label: string;
  required?: boolean;
  requiredAnnouncement?: string;
}

export function FormField({
  children,
  direction = 'ltr',
  error,
  hint,
  label,
  required = false,
  requiredAnnouncement = 'Required',
}: FormFieldProps) {
  const controlHint = error ?? hint;
  const accessibleName = (controlLabel?: string) => {
    const name = controlLabel ?? label;
    return required ? `${name}, ${requiredAnnouncement}` : name;
  };
  const control =
    typeof children === 'function'
      ? children({ accessibilityHint: controlHint, accessibilityLabel: accessibleName() })
      : isValidElement<FormFieldControlAccessibilityProps>(children)
        ? cloneElement(children, {
            accessibilityHint: children.props.accessibilityHint ?? controlHint,
            accessibilityLabel: accessibleName(children.props.accessibilityLabel),
          })
        : children;

  return (
    <View style={{ direction, gap: spacing.xs, width: '100%' }}>
      <Text
        style={{
          ...bodyText,
          fontSize: typography.size.label,
          fontWeight: String(typography.weight.semibold) as TextStyle['fontWeight'],
          textAlign: direction === 'rtl' ? 'right' : 'left',
          writingDirection: direction,
        }}
      >
        {label}
        {required ? ' *' : ''}
      </Text>
      {control}
      {hint ? (
        <Text
          style={{
            ...bodyText,
            color: colors.textSecondary,
            fontSize: typography.size.caption,
            textAlign: direction === 'rtl' ? 'right' : 'left',
            writingDirection: direction,
          }}
        >
          {hint}
        </Text>
      ) : null}
      {error ? (
        <Text
          accessibilityLiveRegion="assertive"
          accessibilityRole="alert"
          style={{
            ...bodyText,
            color: colors.danger,
            fontSize: typography.size.label,
            textAlign: direction === 'rtl' ? 'right' : 'left',
            writingDirection: direction,
          }}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export interface TextFieldProps extends Omit<TextInputProps, 'style'> {
  containerStyle?: StyleProp<ViewStyle>;
  direction?: Direction;
  disabled?: boolean;
  error?: string;
  hint?: string;
  inputStyle?: StyleProp<TextStyle>;
  label: string;
  required?: boolean;
  requiredAnnouncement?: string;
}

export function TextField({
  accessibilityHint,
  accessibilityLabel,
  containerStyle,
  direction = 'ltr',
  disabled = false,
  error,
  hint,
  inputStyle,
  label,
  required = false,
  requiredAnnouncement,
  ...inputProps
}: TextFieldProps) {
  const generatedId = useId().replaceAll(':', '');
  const errorOrHint = error ?? hint;
  return (
    <View style={containerStyle}>
      <FormField
        direction={direction}
        error={error}
        hint={hint}
        label={label}
        required={required}
        requiredAnnouncement={requiredAnnouncement}
      >
        <TextInput
          {...inputProps}
          accessibilityHint={accessibilityHint ?? errorOrHint}
          accessibilityLabel={accessibilityLabel ?? label}
          accessibilityState={{ disabled }}
          editable={!disabled}
          nativeID={`field-${generatedId}`}
          style={[
            {
              ...bodyText,
              backgroundColor: disabled ? colors.background : colors.surface,
              borderColor: error ? colors.danger : colors.borderStrong,
              borderRadius: radii.sm,
              borderWidth: 1,
              color: disabled ? colors.textDisabled : colors.textPrimary,
              minHeight: dimensions.touchTarget,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              textAlign: direction === 'rtl' ? 'right' : 'left',
              writingDirection: direction,
            },
            inputStyle,
          ]}
        />
      </FormField>
    </View>
  );
}

export interface SurfaceProps {
  children: ReactNode;
  elevated?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function Surface({ children, elevated = false, style }: SurfaceProps) {
  return (
    <View
      style={[
        {
          backgroundColor: elevated ? colors.surfaceElevated : colors.surface,
          borderColor: colors.border,
          borderRadius: radii.lg,
          borderWidth: 1,
          padding: spacing.lg,
        },
        elevated ? elevation.raised.native : elevation.none.native,
        style,
      ]}
    >
      {children}
    </View>
  );
}

export const Card = Surface;

const feedbackPalette = {
  success: { foreground: colors.success, background: colors.successSurface },
  information: { foreground: colors.information, background: colors.informationSurface },
  warning: { foreground: colors.warning, background: colors.warningSurface },
  error: { foreground: colors.danger, background: colors.dangerSurface },
} satisfies Record<FeedbackTone, { foreground: string; background: string }>;

export interface FeedbackProps {
  children: ReactNode;
  direction?: Direction;
  heading?: string;
  tone: FeedbackTone;
}

export function Feedback({ children, direction = 'ltr', heading, tone }: FeedbackProps) {
  const palette = feedbackPalette[tone];
  return (
    <View
      accessible
      accessibilityLiveRegion={tone === 'error' ? 'assertive' : 'polite'}
      accessibilityRole={tone === 'error' ? 'alert' : undefined}
      style={{
        backgroundColor: palette.background,
        borderRadius: radii.md,
        borderStartColor: palette.foreground,
        borderStartWidth: 4,
        direction,
        gap: spacing.xs,
        padding: spacing.md,
      }}
    >
      {heading ? (
        <Text
          accessibilityRole="header"
          style={{
            ...bodyText,
            color: palette.foreground,
            fontWeight: String(typography.weight.semibold) as TextStyle['fontWeight'],
            textAlign: direction === 'rtl' ? 'right' : 'left',
            writingDirection: direction,
          }}
        >
          {heading}
        </Text>
      ) : null}
      <Text
        style={{
          ...bodyText,
          color: palette.foreground,
          textAlign: direction === 'rtl' ? 'right' : 'left',
          writingDirection: direction,
        }}
      >
        {children}
      </Text>
    </View>
  );
}

interface StateProps {
  action?: ReactNode;
  description?: ReactNode;
  direction?: Direction;
  title: string;
}

function StatePanel({
  action,
  description,
  direction,
  title,
  tone,
}: StateProps & { tone: FeedbackTone }) {
  return (
    <Surface>
      <Feedback direction={direction} heading={title} tone={tone}>
        {description}
      </Feedback>
      {action ? <View style={{ marginTop: spacing.md }}>{action}</View> : null}
    </Surface>
  );
}

export function LoadingState({ description, direction, title }: Omit<StateProps, 'action'>) {
  return (
    <View
      accessible
      accessibilityLabel={title}
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy: true }}
    >
      <StatePanel
        title={title}
        description={description}
        direction={direction}
        tone="information"
      />
    </View>
  );
}

export function EmptyState(props: StateProps) {
  return <StatePanel {...props} tone="information" />;
}

export function ErrorState(props: StateProps) {
  return <StatePanel {...props} tone="error" />;
}

export function ForbiddenState(props: StateProps) {
  return <StatePanel {...props} tone="warning" />;
}
