/** Shared by the still, sheet, render and sharded capture commands. */
export const pictureFlags = {
  'ambient-occlusion': { type: 'string' },
  scattering: { type: 'string' },
  'color-grade': { type: 'string' },
};

export function pictureArgs(args) {
  return {
    ambientOcclusion: args['ambient-occlusion'] === 'off' ? false : args['ambient-occlusion'],
    scattering: args.scattering,
    colorGrade: args['color-grade'],
  };
}
