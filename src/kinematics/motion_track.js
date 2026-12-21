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
  const slopes = new Float64Array(values.length);
  for (let i = 1; i < last; i++) {
    const left = values[i] - values[i - 1];
    const right = values[i + 1] - values[i];
    if (left * right > 0) slopes[i] = 2 * left * right / (left + right);
  }

  return function sample(timeSeconds) {
    if (!Number.isFinite(timeSeconds)) throw new TypeError('Sample time must be finite');
    const position = timeSeconds * samplesPerSecond;
    if (position <= 0) return values[0];
    if (position >= last) return values[last];
    const i = Math.floor(position);
    const u = position - i;
    const blend = u * u * (3 - 2 * u);
    const tangent = (1 - u) * slopes[i] - u * slopes[i + 1];
    return values[i] + (values[i + 1] - values[i]) * blend + u * (1 - u) * tangent;
  };
}
