/**
 * Compile uniformly sampled scalar motion into a seek-safe C1 curve.
 * Tangents vanish at reversals and plateaus so bounded controls stay in range.
 * The first sample is at t=0. Times outside the recording hold the endpoints.
 */
export function createMotionTrack(samples, samplesPerSecond) {
  if (!Number.isFinite(samplesPerSecond) || samplesPerSecond <= 0) {
    throw new RangeError('samplesPerSecond must be finite and positive');
  }
  if (!Number.isSafeInteger(samples?.length) || samples.length < 1) {
    throw new RangeError('Expected at least one motion sample');
  }
  const values = new Float64Array(samples.length);
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(samples[i])) throw new TypeError('Motion samples must be finite numbers');
    values[i] = samples[i];
  }
  const last = values.length - 1;
  // Store tangents as fractions of the adjacent segment. This avoids multiplying
  // large slopes, including when the sample values have opposite signs.
  const outgoing = new Float64Array(values.length);
  const incoming = new Float64Array(values.length);
  for (let i = 1; i < last; i++) {
    const a = values[i - 1], b = values[i], c = values[i + 1];
    if (!((a < b && b < c) || (a > b && b > c))) continue;
    const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
    const span = c / scale - a / scale;
    outgoing[i] = 2 * ((b / scale - a / scale) / span);
    incoming[i] = 2 * ((c / scale - b / scale) / span);
  }

  return function sample(timeSeconds) {
    if (!Number.isFinite(timeSeconds)) throw new TypeError('Sample time must be finite');
    const position = timeSeconds * samplesPerSecond;
    if (position <= 0) return values[0];
    if (position >= last) return values[last];
    const i = Math.floor(position);
    const u = position - i;
    const blend = u * u * (3 - 2 * u);
    if (values[i] === values[i + 1] || u === 0) return values[i];
    const tangent = (1 - u) * outgoing[i] - u * incoming[i + 1];
    const weight = Math.min(1, Math.max(0, blend + u * (1 - u) * tangent));
    return (1 - weight) * values[i] + weight * values[i + 1];
  };
}
