/**
 * Night Study — warm obsidian dark architectural palette.
 *
 * Designed for low-glare editorial 3D compositions with high-contrast ivory
 * contours, restrained slate-blue focal accents, and a zero-grain dark field.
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

export const nightStudyTheme = deepFreeze({
  id: 'night_study',
  name: 'Night Study',
  polarity: 'dark',
  version: '1.0.0',
  palette: {
    ground: '#14110E',
    surfaceRaised: '#1C1813',
    recess: '#2A2521',
    shaded: '#433C34',
    lit: '#A59E93',
    ink: '#E6E2DA',
    peak: '#FAF7F1',
    contactAo: '#090807',
    accent: '#7FA8C9',
    accentShade: '#4F789B',
    mutedText: '#8A8377',
  },
  valueLadder: ['#14110E', '#433C34', '#A59E93', '#E6E2DA'],
  accents: {
    primary: { lit: '#7FA8C9', shaded: '#4F789B' },
    ember: { lit: '#D98A4E', shaded: '#8C4F23' },
    brass: { lit: '#C4A46B', shaded: '#6E5833' },
    parchment: { lit: '#CFC7B8', shaded: '#7D7568' },
    ochreGold: { lit: '#D4B059', shaded: '#786128' },
  },
  swatches: {
    accent: { lit: '#7FA8C9', shaded: '#4F789B' },
    ember: { lit: '#D98A4E', shaded: '#8C4F23' },
    brass: { lit: '#C4A46B', shaded: '#6E5833' },
    parchment: { lit: '#CFC7B8', shaded: '#7D7568' },
    walnut: { lit: '#6E5643', shaded: '#382B21' },
    charcoal: { lit: '#524B44', shaded: '#282420' },
    slate: { lit: '#6F7B85', shaded: '#3A4249' },
    ochre: { lit: '#B8965A', shaded: '#66502D' },
    umber: { lit: '#7C624C', shaded: '#413226' },
    ivory: { lit: '#DDD6C9', shaded: '#8E8679' },
    taupe: { lit: '#8F8478', shaded: '#4F4840' },
    espresso: { lit: '#3D322B', shaded: '#1F1916' },
  },
  surface: {
    grainAmplitude: 0.0,
    grainSeed: 1729,
    contactAoRadius: 0.06,
  },
  outline: {
    color: '#E6E2DA',
    widthPx1080: 2.2,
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
    highlightShoulderStart: 0.62,
    highlightAsymptote: 0.90,
    maxSrgbChannel: 243,
  },
  typography: {
    fontFamily: 'EB Garamond, Georgia, serif',
    unspokenColor: '#8A8377',
    spokenColor: '#E6E2DA',
    accentColor: '#7FA8C9',
  },
});

export const NIGHT_STUDY_THEME = nightStudyTheme;
export default nightStudyTheme;
