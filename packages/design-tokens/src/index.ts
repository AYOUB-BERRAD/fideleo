export const colors = {
  background: '#FAF8F3',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFEFB',
  textPrimary: '#17221D',
  textSecondary: '#53615A',
  textDisabled: '#87928C',
  border: '#D9DED9',
  borderStrong: '#AAB4AE',
  focus: '#146C4B',
  interactive: '#176B4D',
  interactiveHover: '#0F563D',
  interactivePressed: '#0A4430',
  onInteractive: '#FFFFFF',
  success: '#18794E',
  successSurface: '#EAF8F0',
  warning: '#8A5A00',
  warningSurface: '#FFF5D8',
  danger: '#B42318',
  dangerSurface: '#FFF0EE',
  information: '#175CD3',
  informationSurface: '#EEF4FF',
} as const;

export const spacing = {
  none: 0,
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

export const radii = {
  none: 0,
  sm: 6,
  md: 10,
  lg: 16,
  pill: 999,
} as const;

export const typography = {
  family: {
    web: "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    native: 'System',
    monospace: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
  size: {
    caption: 12,
    label: 14,
    body: 16,
    headingSmall: 20,
    heading: 26,
    display: 34,
  },
  lineHeight: {
    caption: 16,
    label: 20,
    body: 24,
    headingSmall: 28,
    heading: 34,
    display: 42,
  },
  weight: {
    regular: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
  },
  role: {
    heading: { fontSize: 26, lineHeight: 34, fontWeight: 700 },
    body: { fontSize: 16, lineHeight: 24, fontWeight: 400 },
    label: { fontSize: 14, lineHeight: 20, fontWeight: 600 },
    caption: { fontSize: 12, lineHeight: 16, fontWeight: 400 },
  },
} as const;

export const dimensions = {
  controlHeight: 44,
  touchTarget: 48,
  iconSmall: 16,
  iconMedium: 20,
  iconLarge: 24,
  contentNarrow: 640,
} as const;

export const elevation = {
  none: {
    web: 'none',
    native: { elevation: 0, shadowOpacity: 0 },
  },
  raised: {
    web: '0 8px 24px rgba(23, 34, 29, 0.10)',
    native: {
      elevation: 3,
      shadowColor: '#17221D',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.12,
      shadowRadius: 10,
    },
  },
} as const;

export const designTokens = {
  colors,
  dimensions,
  elevation,
  radii,
  spacing,
  typography,
} as const;

export type DesignTokens = typeof designTokens;
export type SemanticColor = keyof typeof colors;
export type SpacingToken = keyof typeof spacing;
