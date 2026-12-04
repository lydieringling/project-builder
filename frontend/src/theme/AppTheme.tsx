/**
 * 全局主题：**MUI 默认的 Material Design 2 风格**。
 *
 * ## 为什么用 MD2 默认主题，而不是官方模板的 `themePrimitives`
 *
 * MUI 的默认主题本身就是 **Material Design 2**（`styles/createTypography.js` 的实现注释直接指向
 * `m2.material.io`，默认字体栈是 `"Roboto", "Helvetica", "Arial", sans-serif`，圆角 4px、
 * 25 级标准阴影、标准组件形态）。官方模板带的 `shared-theme/themePrimitives.ts` 是
 * **MUI 文档站自己的定制风格**：Inter 字体、8px 圆角、自定义阴影、自定义调色板，
 * 外加 10 组组件覆盖（inputs / dataDisplay / feedback / navigation / surfaces / dataGrid /
 * datePickers / formInput / sidebar / button）。
 *
 * 本项目统一采用 **MD2 默认风格**（F04 D16），因此：
 * - 采用 MD2 组件形态，统一调整应用图标的尺寸；
 * - 字体交给 MD2 的默认字体栈（`Roboto` 已由 `@fontsource/roboto` 自托管，见 F03 §5.3）；
 * - 需要"看起来像 MUI"的地方，直接拿默认值，不必逐项抄令牌。
 *
 * ## 应用主题
 *
 * 1. **打开亮/暗两套颜色方案**（`colorSchemes` + `cssVariables`），供顶栏的明暗切换使用；
 * 2. **采用模板的默认字号**（`typography`）：沿用模板共享主题的字号阶梯。
 * 3. 统一图标尺寸并保留按钮操作区域。
 *
 * 组件里**不要**再各自写 `createTheme`，也不要各自放大字号（F01 §6 第 13 条）：
 * 主题只在本文档对应的这一个文件里创建，`App.tsx` 在最外层包裹。
 */

import * as React from 'react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import type { ThemeOptions } from '@mui/material/styles';

// 字号取自 MUI v9.5.0 模板的 .templates/shared-theme/themePrimitives.ts。
export const typographyScale: ThemeOptions['typography'] = {
  h1: { fontSize: '3rem' },
  h2: { fontSize: '2.25rem' },
  h3: { fontSize: '1.875rem' },
  h4: { fontSize: '1.5rem' },
  h5: { fontSize: '1.25rem' },
  h6: { fontSize: '1.125rem' },
  subtitle1: { fontSize: '1.125rem' },
  subtitle2: { fontSize: '0.875rem' },
  body1: { fontSize: '0.875rem' },
  body2: { fontSize: '0.875rem' },
  caption: { fontSize: '0.75rem' },
};

/**
 * MD2 默认主题 + 亮/暗颜色方案。
 *
 * `colorSchemeSelector: 'data-mui-color-scheme'`：MUI 把当前颜色方案写到 `<html>` 的属性上，
 * `useColorScheme()`（顶栏的明暗切换）与 `theme.getColorSchemeSelector('dark')` 都依赖它。
 * 不设 `cssVarPrefix`，用默认前缀 `mui`（定制模板用的 `template` 前缀随定制层一起移除）。
 */
export const themeOptions: ThemeOptions = {
  cssVariables: { colorSchemeSelector: 'data-mui-color-scheme' },
  colorSchemes: { light: true, dark: true },
  typography: typographyScale,
  components: {
    MuiSvgIcon: {
      styleOverrides: {
        root: {
          '&.MuiSvgIcon-fontSizeSmall': { fontSize: '1.125rem' },
          '&.MuiSvgIcon-fontSizeMedium': { fontSize: '1.25rem' },
          '&.MuiSvgIcon-fontSizeLarge': { fontSize: '1.875rem' },
        },
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: {
          '&.MuiIconButton-sizeSmall': { minWidth: 30, minHeight: 30 },
          '&.MuiIconButton-sizeMedium': { minWidth: 40, minHeight: 40 },
          '&.MuiIconButton-sizeLarge': { minWidth: 48, minHeight: 48 },
          '@media (pointer: coarse)': {
            '&.MuiIconButton-sizeSmall': { minWidth: 36, minHeight: 36 },
          },
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        startIcon: { '& > :nth-of-type(1)': { fontSize: '1.125rem' } },
        endIcon: { '& > :nth-of-type(1)': { fontSize: '1.125rem' } },
      },
    },
  },
};

// 主题只创建一次：放在模块作用域，避免每次渲染重建
const theme = createTheme(themeOptions);

export interface AppThemeProps {
  children: React.ReactNode;
}

export default function AppTheme({ children }: AppThemeProps) {
  return (
    <ThemeProvider theme={theme} disableTransitionOnChange>
      {children}
    </ThemeProvider>
  );
}
