# SPDX-License-Identifier: MIT
# Translated from src/themes/archival_paper.js. Do not edit.
from ..js import Obj, freeze_data

def deepFreeze(obj):
    """Archival Paper — warm rag-paper editorial light palette.

    Paired with deep charcoal ink outlines, drafting-blue primary accents, and
    optional deterministic paper tooth for daylight architectural diagrams.
    """
    return freeze_data(obj, True)

archivalPaperTheme = deepFreeze(Obj(id="archival_paper", name="Archival Paper", polarity="light", version="1.0.0",
    palette=Obj(ground="#F6F1E6", surfaceRaised="#FBF7EF", recess="#E5DED1", shaded="#D3CABB", lit="#5B544C",
    ink="#2A2622", peak="#12100C", contactAo="#C4B9A8", accent="#2C4A6E", accentShade="#557295", mutedText="#6A6258"),
    valueLadder=["#F6F1E6", "#D3CABB", "#5B544C", "#2A2622"], accents=Obj(primary=Obj(lit="#2C4A6E", shaded="#557295"),
    ember=Obj(lit="#A8572A", shaded="#733818"), brass=Obj(lit="#96763A", shaded="#614A20"), parchment=Obj(lit="#DDD5C7",
    shaded="#B2A898"), ochreGold=Obj(lit="#9F7D2E", shaded="#6B521A")), swatches=Obj(accent=Obj(lit="#2C4A6E",
    shaded="#557295"), ember=Obj(lit="#A8572A", shaded="#733818"), brass=Obj(lit="#96763A", shaded="#614A20"),
    parchment=Obj(lit="#DDD5C7", shaded="#B2A898"), walnut=Obj(lit="#6C513D", shaded="#423023"),
    charcoal=Obj(lit="#4A443E", shaded="#282420"), slate=Obj(lit="#566573", shaded="#36414B"), ochre=Obj(lit="#9F7B3C",
    shaded="#684E21"), umber=Obj(lit="#725742", shaded="#463426"), ivory=Obj(lit="#EFE9DC", shaded="#C7BFB0"),
    taupe=Obj(lit="#857A6D", shaded="#574F46"), espresso=Obj(lit="#3A2F28", shaded="#211A16")),
    surface=Obj(grainAmplitude=0.020, grainSeed=1729, contactAoRadius=0.06), outline=Obj(color="#2A2622",
    widthPx1080=2.0, creaseAngleDeg=32.0, depthEdgeMin=0.0026, depthEdgeMax=0.0052, creaseSmoothBand=0.055),
    lighting=Obj(keyAzimuthDeg=-35.0, keyElevationDeg=52.0, pcfSmoothRange=[0.10, 0.90]),
    post=Obj(highlightShoulderStart=0.80, highlightAsymptote=0.98, maxSrgbChannel=251),
    typography=Obj(fontFamily="EB Garamond, Georgia, serif", unspokenColor="#6A6258", spokenColor="#2A2622",
    accentColor="#2C4A6E")))

ARCHIVAL_PAPER_THEME = archivalPaperTheme

default_export = archivalPaperTheme
