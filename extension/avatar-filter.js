// Avatar screening decision (v1.6.19): block only a clearly adult male face.
// Conservative by design: anything ambiguous passes through to the normal flow.
export const AVATAR_MALE_PROBABILITY = 0.85;
// Profile-page large avatar: slightly lower bar, the face is bigger/clearer.
export const AVATAR_PROFILE_MALE_PROBABILITY = 0.80;
export const AVATAR_MIN_AGE = 20;

// detections: [{ gender: 'male'|'female', genderProbability: 0..1, age: number }]
// Returns { blocked, reason } — blocked only when exactly one face is found and
// it is male with probability >= threshold and estimated age >= minimum.
export function decideAvatar(detections, threshold = AVATAR_MALE_PROBABILITY) {
  if (!Array.isArray(detections) || detections.length === 0) {
    return { blocked: false, reason: 'no-face' };
  }
  if (detections.length > 1) {
    return { blocked: false, reason: 'multiple-faces' };
  }
  const [face] = detections;
  if (!face || face.gender !== 'male') return { blocked: false, reason: 'not-male' };
  if (!(face.genderProbability >= threshold)) {
    return { blocked: false, reason: 'low-probability' };
  }
  if (!(face.age >= AVATAR_MIN_AGE)) return { blocked: false, reason: 'under-age' };
  return { blocked: true, reason: 'adult-male' };
}

// Multi-pass decision (v1.6.19, small-face strengthening): the same avatar is
// recognised as-is plus on enlarged crops. Any pass with a single face over
// the threshold blocks — unless some pass saw multiple faces (group photo),
// which stays ambiguous and always passes.
export function decideAvatarPasses(passes, threshold = AVATAR_MALE_PROBABILITY) {
  const list = Array.isArray(passes) ? passes.filter(Array.isArray) : [];
  if (list.some(detections => detections.length > 1)) {
    return { blocked: false, reason: 'multiple-faces' };
  }
  for (const detections of list) {
    const decision = decideAvatar(detections, threshold);
    if (decision.blocked) return decision;
  }
  const single = list.find(detections => detections.length === 1);
  return single ? decideAvatar(single, threshold) : { blocked: false, reason: 'no-face' };
}

// Crop rectangles for the extra passes: centre 60% and top 55% (faces in
// full-body avatars sit small near the top), each enlarged before detection.
export function avatarCropRects(width, height) {
  if (!(width > 0) || !(height > 0)) return [];
  const centreW = Math.round(width * 0.6);
  const centreH = Math.round(height * 0.6);
  return [
    { x: Math.round((width - centreW) / 2), y: Math.round((height - centreH) / 2), width: centreW, height: centreH },
    { x: 0, y: 0, width, height: Math.round(height * 0.55) }
  ];
}
