/**
 * Archival Paper — warm rag-paper editorial light palette.
 *
 * Paired with deep charcoal ink outlines, drafting-blue primary accents, and
 * optional deterministic paper tooth for daylight architectural diagrams.
 */

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

export const archivalPaperTheme = deepFreeze({
  id: 'archival_paper',
  name: 'Archival Paper',
  polarity: 'light',
  version: '1.0.0',
  palette: {
    ground: '#F6F1E6',
    surfaceRaised: '#FBF7EF',
    recess: '#E5DED1',
    shaded: '#D3CABB',
    lit: '#5B544C',
    ink: '#2A2622',
    peak: '#12100C',
    contactAo: '#C4B9A8',
    accent: '#2C4A6E',
    accentShade: '#557295',
    mutedText: '#6A6258',
  },
  valueLadder: ['#F6F1E6', '#D3CABB', '#5B544C', '#2A2622'],
  accents: {
    primary: { lit: '#2C4A6E', shaded: '#557295' },
    ember: { lit: '#A8572A', shaded: '#733818' },
    brass: { lit: '#96763A', shaded: '#614A20' },
    parchment: { lit: '#DDD5C7', shaded: '#B2A898' },
    ochreGold: { lit: '#9F7D2E', shaded: '#6B521A' },
  },
  swatches: {
    accent: { lit: '#2C4A6E', shaded: '#557295' },
    ember: { lit: '#A8572A', shaded: '#733818' },
    brass: { lit: '#96763A', shaded: '#614A20' },
    parchment: { lit: '#DDD5C7', shaded: '#B2A898' },
    walnut: { lit: '#6C513D', shaded: '#423023' },
    charcoal: { lit: '#4A443E', shaded: '#282420' },
    slate: { lit: '#566573', shaded: '#36414B' },
    ochre: { lit: '#9F7B3C', shaded: '#684E21' },
    umber: { lit: '#725742', shaded: '#463426' },
    ivory: { lit: '#EFE9DC', shaded: '#C7BFB0' },
    taupe: { lit: '#857A6D', shaded: '#574F46' },
    espresso: { lit: '#3A2F28', shaded: '#211A16' },
  },
  surface: {
    grainAmplitude: 0.020,
    grainSeed: 1729,
    contactAoRadius: 0.06,
  },
  outline: {
    color: '#2A2622',
    widthPx1080: 2.0,
    creaseAngleDeg: 32.0,
    depthEdgeMin: 0.0026,
    depthEdgeMax: 0.0052,
    creaseSmoothBand: 0.055,
  },
  lighting: {
    keyAzimuthDeg: -35.0,
    keyElevationDeg: 52.0,
    pcfSmoothRange: [0.10, 0.90],
  },
  post: {
    highlightShoulderStart: 0.80,
    highlightAsymptote: 0.98,
    maxSrgbChannel: 251,
  },
  typography: {
    fontFamily: 'EB Garamond, Georgia, serif',
    unspokenColor: '#6A6258',
    spokenColor: '#2A2622',
    accentColor: '#2C4A6E',
  },
});

export const ARCHIVAL_PAPER_THEME = archivalPaperTheme;
export default archivalPaperTheme;
