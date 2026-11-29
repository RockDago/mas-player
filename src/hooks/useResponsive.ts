import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';

/**
 * Breakpoints standards ciblés :
 * - Base mobile de référence : 360px - 375px
 * - Mobile : < 768px
 * - Tablette : 768px - 1023px
 * - Desktop / Grand écran : >= 1024px
 */
export const BREAKPOINTS = {
  mobileBaseMin: 360,
  mobileBaseMax: 375,
  tablet: 768,
  desktop: 1024,
} as const;

export type ScreenCategory = 'mobile' | 'tablet' | 'desktop';

export interface ResponsiveMetrics {
  width: number;
  height: number;
  category: ScreenCategory;
  isMobile: boolean;
  isTablet: boolean;
  isDesktop: boolean;
  isSmallMobile: boolean;
  isCompactMobile: boolean;
  isShortScreen: boolean;
  isExtraShort: boolean;
  isLandscape: boolean;
  horizontalPadding: number;
  contentMaxWidth: number;
  modalMaxWidth: number;
  drawerMaxWidth: number;
  scaleFactor: number;
  scaleSize: (size: number) => number;
  scaleFont: (size: number) => number;
}

/**
 * Retourne des métriques responsives calculées dynamiquement à partir des
 * dimensions courantes de la fenêtre (supporte rotation, split-screen et Web).
 */
export function useResponsive(): ResponsiveMetrics {
  const { width: rawWidth, height: rawHeight } = useWindowDimensions();

  return useMemo(() => {
    const width = rawWidth > 0 ? rawWidth : BREAKPOINTS.mobileBaseMin;
    const height = rawHeight > 0 ? rawHeight : 800;

    const isMobile = width < BREAKPOINTS.tablet;
    const isTablet = width >= BREAKPOINTS.tablet && width < BREAKPOINTS.desktop;
    const isDesktop = width >= BREAKPOINTS.desktop;

    const category: ScreenCategory = isDesktop
      ? 'desktop'
      : isTablet
      ? 'tablet'
      : 'mobile';

    const isSmallMobile = width < BREAKPOINTS.mobileBaseMin;
    const isCompactMobile = width <= BREAKPOINTS.mobileBaseMax;
    const isShortScreen = height < 740;
    const isExtraShort = height < 660;
    const isLandscape = width > height;

    // Facteur d'échelle borné autour de la base mobile 360-375px
    let scaleFactor = 1;
    if (width < BREAKPOINTS.mobileBaseMin) {
      scaleFactor = Math.max(0.88, width / BREAKPOINTS.mobileBaseMin);
    } else if (width <= BREAKPOINTS.mobileBaseMax) {
      scaleFactor = 1;
    } else if (isMobile) {
      const ratio =
        (width - BREAKPOINTS.mobileBaseMax) /
        (BREAKPOINTS.tablet - BREAKPOINTS.mobileBaseMax);
      scaleFactor = 1 + Math.min(0.1, ratio * 0.1);
    } else if (isTablet) {
      scaleFactor = 1.1;
    } else {
      scaleFactor = 1.14;
    }

    const horizontalPadding = isSmallMobile
      ? 12
      : isMobile
      ? 16
      : isTablet
      ? 28
      : 32;

    const contentMaxWidth = isMobile
      ? width
      : isTablet
      ? Math.min(width - 32, 760)
      : 920;

    const modalMaxWidth = isMobile
      ? Math.min(width - 24, 420)
      : isTablet
      ? 560
      : 620;

    const drawerMaxWidth = isMobile
      ? Math.min(Math.round(width * 0.88), 360)
      : isTablet
      ? 420
      : 440;

    const scaleSize = (size: number) => Math.round(size * scaleFactor);
    const scaleFont = (size: number) => {
      const fontFactor = isTablet ? 1.08 : isDesktop ? 1.1 : scaleFactor;
      return Math.round(size * fontFactor);
    };

    return {
      width,
      height,
      category,
      isMobile,
      isTablet,
      isDesktop,
      isSmallMobile,
      isCompactMobile,
      isShortScreen,
      isExtraShort,
      isLandscape,
      horizontalPadding,
      contentMaxWidth,
      modalMaxWidth,
      drawerMaxWidth,
      scaleFactor,
      scaleSize,
      scaleFont,
    };
  }, [rawWidth, rawHeight]);
}
