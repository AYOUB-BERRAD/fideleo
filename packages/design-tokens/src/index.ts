/** Kit Essaouira (décision ayoub du 10/12/2026) : turquoise, encre, crème ; jaune en accent seulement. */
export const colors = {
  background: '#F2F7F4',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  textPrimary: '#04191B',
  textSecondary: '#3D5557',
  textDisabled: '#7A8F90',
  border: '#D3E0DD',
  borderStrong: '#B7CCCA',
  focus: '#00838F',
  /** Bouton principal : l'encre, comme sur le site public. */
  action: '#04191B',
  actionHover: '#0D3236',
  onAction: '#FFFFFF',
  interactive: '#00838F',
  interactiveHover: '#006D77',
  interactivePressed: '#005F68',
  onInteractive: '#FFFFFF',
  success: '#18794E',
  successSurface: '#E6F4EC',
  warning: '#7A5200',
  warningSurface: '#FFF4C2',
  danger: '#B42318',
  dangerSurface: '#FFF0EE',
  information: '#006D77',
  informationSurface: '#D3ECEC',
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
  button: 14,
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
    web: '0 8px 24px rgba(4, 25, 27, 0.10)',
    native: {
      elevation: 3,
      shadowColor: '#04191B',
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
