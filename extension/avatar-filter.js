// Avatar screening decision (v1.6.20): block only a clearly adult male face.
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

// Multi-pass decision (v1.6.20, small-face strengthening): the same avatar is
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
    { x: 0, y: 0, width, height: Math.round(height * 0.55) },
    // Top-centre 70%: small faces in full-body avatars sit upper-centre
    // (v1.6.29, after a full-body male leaked past centre/top crops).
    { x: Math.round(width * 0.15), y: 0, width: Math.round(width * 0.7), height: Math.round(height * 0.7) }
  ];
}

// v1.6.20 diagnostics: every check yields a reason code; the console card
// shows the latest result so a silent pipeline failure is visible at once.
// Definitive model verdicts may be cached; failures must not be (a timeout
// cached as "pass" permanently whitelisted that avatar in v1.6.20).
export const AVATAR_DEFINITIVE_REASONS = new Set([
  'adult-male', 'not-male', 'low-probability', 'under-age', 'no-face', 'multiple-faces'
]);
export function avatarCacheable(result) {
  return Boolean(result) && AVATAR_DEFINITIVE_REASONS.has(result.reason);
}

export function avatarDiagnostic(result) {
  if (!result || typeof result !== 'object') return '头像识别失败：无结果（放行）';
  const source = result.source ? `（${result.source}）` : '';
  const face = result.face || null;
  const pct = face && Number.isFinite(face.genderProbability)
    ? ` ${Math.round(face.genderProbability * 100)}%` : '';
  const age = face && Number.isFinite(face.age) ? ` · 约${Math.round(face.age)}岁` : '';
  switch (result.reason) {
    case 'adult-male': return `头像识别：成年男性${pct}${age}，已屏蔽${source}`;
    case 'not-male': return `头像识别：女性${pct}${age}，放行${source}`;
    case 'low-probability': return `头像识别：疑似男性${pct}${age}（未达屏蔽线），放行`;
    case 'under-age': return `头像识别：男性${pct}${age}（未成年），放行`;
    case 'no-face': return `头像识别：未检测到脸，放行${source}`;
    case 'multiple-faces': return `头像识别：多人脸（合影），放行${source}`;
    case 'fetch-failed': return '头像识别失败：取图失败（放行）';
    case 'timeout': return '头像识别失败：识别超时（放行）';
    case 'no-avatar': return '头像识别失败：没取到头像地址（放行）';
    case 'no-avatar-search': return '头像识别失败：搜索页没取到头像地址，进主页再认（放行）';
    case 'no-avatar-profile': return '头像识别失败：主页没取到头像地址（放行）';
    case 'model-error': return `头像识别失败：模型错误${result.error ? `（${String(result.error).slice(0, 60)}）` : ''}（放行）`;
    default: return `头像识别失败：${result.reason || '未知原因'}（放行）`;
  }
}
