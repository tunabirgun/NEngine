/**
 * NEngine Runtime Environment Constants, Delivery Formats & Theme Resolver
 *
 * Pure open-source configuration — resolves visual themes exclusively from
 * `../themes/index.js` (`nightStudyTheme`, `archivalPaperTheme`, or a caller-
 * supplied validated theme object) with zero external file dependencies.
 */

import {
  nightStudyTheme,
  archivalPaperTheme,
  getTheme,
  createTheme,
} from '../themes/index.js';

export const IS_NODE = typeof window === 'undefined';

export const FPS = 60;
export const GOP = 120;

export const FORMATS = Object.freeze({
  draft1080: Object.freeze({ width: 1920, height: 1080, samples: 1 }),
  master4k: Object.freeze({ width: 3840, height: 2160, samples: 4 }),
  post1080: Object.freeze({ width: 1080, height: 1440, samples: 4 }),
  vertical1080: Object.freeze({ width: 1080, height: 1920, samples: 4 }),
});

// Configurable safe-zone profiles for widescreen closed captions and vertical video UI chrome.
export const CC_SAFE_Y_4K = 1814;
export const CC_SAFE_RATIO = CC_SAFE_Y_4K / 2160;

export const SAFE_ZONES = Object.freeze({
  widescreen_cc_16x9: Object.freeze({
    ccSafeY4k: CC_SAFE_Y_4K,
    ccSafeRatio: CC_SAFE_RATIO,
    matteTop: 0.775,
    matteFull: 0.836,
  }),
  vertical_9x16: Object.freeze({
    leftMarginRatio: 96 / 1080,
    maxWidthRatio: 680 / 1080,
    subtitleTopRatio: 1184 / 1920,
    subtitleBottomRatio: 1384 / 1920,
    apparatusMaxYRatio: 1056 / 1920,
  }),
});

/**
 * Resolves a theme argument into a validated NEngine theme object.
 * Accepts:
 *  - undefined / null -> default `nightStudyTheme`
 *  - string theme id  -> `'night_study'` | `'archival_paper'`
 *  - full theme object -> validated object carrying `.palette`
 *  - partial overrides -> merged onto `nightStudyTheme` via `createTheme()`
 */
export function resolveTheme(themeOrId) {
  if (themeOrId == null) return nightStudyTheme;
  if (typeof themeOrId === 'string') return getTheme(themeOrId);
  if (typeof themeOrId === 'object') {
    if (themeOrId.palette && themeOrId.palette.ground && themeOrId.palette.ink) {
      return themeOrId;
    }
    return createTheme(nightStudyTheme, themeOrId);
  }
  throw new TypeError(`resolveTheme expected a theme id or theme object, got ${typeof themeOrId}`);
}

export { nightStudyTheme, archivalPaperTheme, getTheme, createTheme };
