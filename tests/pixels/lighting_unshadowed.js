import { createScene as createStudy } from '../../showcase/lighting_study.js';

export const createScene = options => createStudy({ ...options, shadows: false });
