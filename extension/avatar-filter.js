// Avatar screening decision (v1.6.17): block only a clearly adult male face.
// Conservative by design: anything ambiguous passes through to the normal flow.
export const AVATAR_MALE_PROBABILITY = 0.85;
export const AVATAR_MIN_AGE = 20;

// detections: [{ gender: 'male'|'female', genderProbability: 0..1, age: number }]
// Returns { blocked, reason } — blocked only when exactly one face is found and
// it is male with probability >= threshold and estimated age >= minimum.
export function decideAvatar(detections) {
  if (!Array.isArray(detections) || detections.length === 0) {
    return { blocked: false, reason: 'no-face' };
  }
  if (detections.length > 1) {
    return { blocked: false, reason: 'multiple-faces' };
  }
  const [face] = detections;
  if (!face || face.gender !== 'male') return { blocked: false, reason: 'not-male' };
  if (!(face.genderProbability >= AVATAR_MALE_PROBABILITY)) {
    return { blocked: false, reason: 'low-probability' };
  }
  if (!(face.age >= AVATAR_MIN_AGE)) return { blocked: false, reason: 'under-age' };
  return { blocked: true, reason: 'adult-male' };
}
