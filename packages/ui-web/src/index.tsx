import { colors, dimensions, elevation, radii, spacing, typography } from '@fideleo/design-tokens';
import {
  cloneElement,
  isValidElement,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';

export type Direction = 'ltr' | 'rtl';
export type FeedbackTone = 'success' | 'information' | 'warning' | 'error';

const focusStyle: CSSProperties = {
  outline: `3px solid ${colors.focus}`,
  outlineOffset: 2,
};

const textStyle: CSSProperties = {
  color: colors.textPrimary,
  fontFamily: typography.family.web,
  fontSize: typography.size.body,
  lineHeight: `${typography.lineHeight.body}px`,
};

function mergeStyles(...styles: Array<CSSProperties | undefined>): CSSProperties {
  return Object.assign({}, ...styles.filter(Boolean));
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  loading?: boolean;
  loadingLabel?: string;
  variant?: 'primary' | 'secondary' | 'danger';
}

export function Button({
  children,
  disabled = false,
  loading = false,
  loadingLabel,
  onBlur,
  onFocus,
  onMouseEnter,
  onMouseLeave,
  style,
  type = 'button',
  variant = 'primary',
  ...props
}: ButtonProps) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const unavailable = disabled || loading;
  const palette =
    variant === 'primary'
      ? {
          background: hovered ? colors.interactiveHover : colors.interactive,
          border: colors.interactive,
          text: colors.onInteractive,
        }
      : variant === 'danger'
        ? {
            background: hovered ? colors.dangerSurface : colors.surface,
            border: colors.danger,
            text: colors.danger,
          }
        : {
            background: hovered ? colors.background : colors.surface,
            border: colors.borderStrong,
            text: colors.textPrimary,
          };

  return (
    <button
      {...props}
      type={type}
      disabled={unavailable}
      aria-busy={loading || undefined}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onMouseEnter={(event) => {
        setHovered(true);
        onMouseEnter?.(event);
      }}
      onMouseLeave={(event) => {
        setHovered(false);
        onMouseLeave?.(event);
      }}
      style={mergeStyles(
        {
          ...textStyle,
          alignItems: 'center',
          background: unavailable ? colors.border : palette.background,
          border: `1px solid ${unavailable ? colors.border : palette.border}`,
          borderRadius: radii.md,
          color: unavailable ? colors.textDisabled : palette.text,
          cursor: unavailable ? 'not-allowed' : 'pointer',
          display: 'inline-flex',
          fontWeight: typography.weight.semibold,
          gap: spacing.sm,
          justifyContent: 'center',
          minBlockSize: dimensions.controlHeight,
          minInlineSize: dimensions.touchTarget,
          paddingBlock: spacing.sm,
          paddingInline: spacing.lg,
        },
        focused ? focusStyle : undefined,
        style,
      )}
    >
      {loading ? (
        <span aria-hidden="true" style={{ blockSize: 16, inlineSize: 16 }}>
          ◌
        </span>
      ) : null}
      <span>{loading && loadingLabel ? loadingLabel : children}</span>
    </button>
  );
}

export interface FormFieldRenderProps {
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  'aria-required'?: true;
  id: string;
}

export interface FormFieldProps {
  children: ReactElement | ((inputProps: FormFieldRenderProps) => ReactNode);
  direction?: Direction;
  error?: string;
  hint?: string;
  id?: string;
  label: string;
  required?: boolean;
}

export function FormField({
  children,
  direction,
  error,
  hint,
  id: providedId,
  label,
  required = false,
}: FormFieldProps) {
  const generatedId = useId();
  const id = providedId ?? `field-${generatedId.replaceAll(':', '')}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const inputProps: FormFieldRenderProps = {
    id,
    'aria-describedby': describedBy,
    'aria-invalid': error ? true : undefined,
    'aria-required': required ? true : undefined,
  };
  const control =
    typeof children === 'function'
      ? children(inputProps)
      : isValidElement(children)
        ? cloneElement(children, inputProps)
        : children;

  return (
    <div
      dir={direction}
      style={{ ...textStyle, display: 'grid', gap: spacing.xs, inlineSize: '100%' }}
    >
      <label htmlFor={id} style={{ fontWeight: typography.weight.semibold }}>
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      {control}
      {hint ? (
        <span
          id={hintId}
          style={{ color: colors.textSecondary, fontSize: typography.size.caption }}
        >
          {hint}
        </span>
      ) : null}
      {error ? (
        <span
          id={errorId}
          role="alert"
          aria-live="polite"
          style={{ color: colors.danger, fontSize: typography.size.label }}
        >
          {error}
        </span>
      ) : null}
    </div>
  );
}

export interface TextFieldProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'children' | 'id'
> {
  direction?: Direction;
  error?: string;
  hint?: string;
  id?: string;
  label: string;
}

export function TextField({
  direction,
  disabled = false,
  error,
  hint,
  id,
  label,
  required = false,
  style,
  ...inputProps
}: TextFieldProps) {
  const [focused, setFocused] = useState(false);
  return (
    <FormField
      direction={direction}
      error={error}
      hint={hint}
      id={id}
      label={label}
      required={required}
    >
      {(fieldProps) => (
        <input
          {...inputProps}
          {...fieldProps}
          dir={direction}
          disabled={disabled}
          required={required}
          onBlur={(event) => {
            setFocused(false);
            inputProps.onBlur?.(event);
          }}
          onFocus={(event) => {
            setFocused(true);
            inputProps.onFocus?.(event);
          }}
          style={mergeStyles(
            {
              ...textStyle,
              background: disabled ? colors.background : colors.surface,
              border: `1px solid ${error ? colors.danger : colors.borderStrong}`,
              borderRadius: radii.sm,
              color: disabled ? colors.textDisabled : colors.textPrimary,
              minBlockSize: dimensions.controlHeight,
              paddingBlock: spacing.sm,
              paddingInline: spacing.md,
              textAlign: 'start',
            },
            focused ? focusStyle : undefined,
            style,
          )}
        />
      )}
    </FormField>
  );
}

export interface SurfaceProps {
  children: ReactNode;
  elevated?: boolean;
  style?: CSSProperties;
}

export function Surface({ children, elevated = false, style }: SurfaceProps) {
  return (
    <section
      style={mergeStyles(
        {
          ...textStyle,
          background: elevated ? colors.surfaceElevated : colors.surface,
          border: `1px solid ${colors.border}`,
          borderRadius: radii.lg,
          boxShadow: elevated ? elevation.raised.web : elevation.none.web,
          padding: spacing.lg,
        },
        style,
      )}
    >
      {children}
    </section>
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
  heading?: string;
  tone: FeedbackTone;
}

export function Feedback({ children, heading, tone }: FeedbackProps) {
  const palette = feedbackPalette[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      style={{
        ...textStyle,
        background: palette.background,
        borderInlineStart: `4px solid ${palette.foreground}`,
        borderRadius: radii.md,
        color: palette.foreground,
        padding: spacing.md,
      }}
    >
      {heading ? (
        <strong style={{ display: 'block', marginBlockEnd: spacing.xs }}>{heading}</strong>
      ) : null}
      {children}
    </div>
  );
}

interface StateProps {
  action?: ReactNode;
  description?: ReactNode;
  title: string;
}

function StatePanel({ action, description, title, tone }: StateProps & { tone: FeedbackTone }) {
  return (
    <Surface>
      <Feedback heading={title} tone={tone}>
        {description}
      </Feedback>
      {action ? <div style={{ marginBlockStart: spacing.md }}>{action}</div> : null}
    </Surface>
  );
}

export function LoadingState({ description, title }: Omit<StateProps, 'action'>) {
  return (
    <div role="status" aria-live="polite" aria-busy="true">
      <StatePanel title={title} description={description} tone="information" />
    </div>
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
