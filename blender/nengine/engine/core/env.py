# SPDX-License-Identifier: MIT
# Translated from src/core/env.js. Do not edit.
"""NEngine Runtime Environment Constants, Delivery Formats & Theme Resolver

Pure open-source configuration — resolves visual themes exclusively from
`../themes/index.js` (`nightStudyTheme`, `archivalPaperTheme`, or a caller-
supplied validated theme object) with zero external file dependencies.
"""
from ..js import JsTypeError, Obj, div, freeze_data, is_object, nil, truthy, typeof
from ..themes.index import nightStudyTheme, getTheme, createTheme

FPS = 60
GOP = 120

FORMATS = freeze_data(Obj(draft1080=freeze_data(Obj(width=1920, height=1080, samples=1)),
    master4k=freeze_data(Obj(width=3840, height=2160, samples=4)), post1080=freeze_data(Obj(width=1080, height=1440,
    samples=4)), vertical1080=freeze_data(Obj(width=1080, height=1920, samples=4))))

# Configurable safe-zone profiles for widescreen closed captions and vertical video UI chrome.
CC_SAFE_Y_4K = 1814
CC_SAFE_RATIO = div(CC_SAFE_Y_4K, 2160)

SAFE_ZONES = freeze_data(Obj(widescreen_cc_16x9=freeze_data(Obj(ccSafeY4k=CC_SAFE_Y_4K, ccSafeRatio=CC_SAFE_RATIO,
    matteTop=0.775, matteFull=0.836)), vertical_9x16=freeze_data(Obj(leftMarginRatio=96 / 1080,
    maxWidthRatio=680 / 1080, subtitleTopRatio=1184 / 1920, subtitleBottomRatio=1384 / 1920,
    apparatusMaxYRatio=1056 / 1920))))

def resolveTheme(themeOrId):
    """Resolves a theme argument into a validated NEngine theme object.
    Accepts:
     - undefined / null -> default `nightStudyTheme`
     - string theme id  -> `'night_study'` | `'archival_paper'`
     - full theme object -> validated object carrying `.palette`
     - partial overrides -> merged onto `nightStudyTheme` via `createTheme()`
    """
    if nil(themeOrId):
        return nightStudyTheme
    if isinstance(themeOrId, str):
        return getTheme(themeOrId)
    if is_object(themeOrId):
        if truthy(themeOrId.palette) and truthy(themeOrId.palette.ground) and themeOrId.palette.ink:
            return themeOrId
        return createTheme(nightStudyTheme, themeOrId)
    raise JsTypeError(f"resolveTheme expected a theme id or theme object, got {typeof(themeOrId)}")

