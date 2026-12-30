import { clamp, minJerk, minJerkDeriv } from './springs.js';

// Animation controls. Positive skew delays the main flow. The pulse models
// uneven discharge. Their combined magnitude stays below one so time never
// reverses. Differentiate this same clock for both the jet and the ledger.
const frequency = 8 * Math.PI;
function pourClock(u, skew, pulse) {
  return u - skew * u * (1 - u) - (pulse ? pulse * Math.sin(frequency * u) / frequency : 0);
}

export function pourFraction(u, skew, pulse) {
  if (u <= 0 || u >= 1) return clamp(u, 0, 1);
  const x = pourClock(u, skew, pulse);
  return x <= 0.5 ? minJerk(x) : 1 - minJerk(1 - x);
}

export function pourSlope(u, skew, pulse) {
  if (u <= 0 || u >= 1) return 0;
  const speed = 1 + skew * (2 * u - 1) - (pulse ? pulse * Math.cos(frequency * u) : 0);
  return minJerkDeriv(pourClock(u, skew, pulse)) * speed;
}

// Conservative bound for sizing a spout without sampling a timeline.
export function pourSlopeBound(skew, pulse) {
  return 1.875 * (1 + Math.abs(skew) + pulse);
}
