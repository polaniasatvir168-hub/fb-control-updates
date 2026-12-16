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
  // Report the strongest male read across passes, not a weak female first
  // read that a crop later contradicted (v1.6.32 small-face leak).
  const singles = list.filter(detections => detections.length === 1);
  const male = singles.filter(detections => detections[0].gender === 'male')
    .sort((a, b) => b[0].genderProbability - a[0].genderProbability)[0];
  const single = male || singles[0];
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
    { x: Math.round(width * 0.15), y: 0, width: Math.round(width * 0.7), height: Math.round(height * 0.7) },
    // Upper-centre 60% / 50% (v1.6.32): half-body avatars put a small face
    // in the upper middle; tighter square crops give it more detector pixels
    // without the aspect squash of the wide top-55% strip.
    { x: Math.round(width * 0.2), y: 0, width: Math.round(width * 0.6), height: Math.round(height * 0.6) },
    { x: Math.round(width * 0.25), y: 0, width: Math.round(width * 0.5), height: Math.round(height * 0.5) }
  ];
}

// Merge duplicate detections of the same face (v1.6.32): at the lower
// last-resort score threshold the tiny detector can report one face twice,
// which decideAvatarPasses would read as a group photo and veto the block.
// Boxes overlapping by IoU >= 0.3 keep only the higher score.
export function dedupeDetections(detections) {
  const list = (Array.isArray(detections) ? detections : [])
    .filter(item => item && item.box)
    .sort((a, b) => (b.score || 0) - (a.score || 0));
  const kept = [];
  for (const item of list) {
    const duplicate = kept.some(other => {
      const x = Math.max(0, Math.min(item.box.x + item.box.width, other.box.x + other.box.width) -
        Math.max(item.box.x, other.box.x));
      const y = Math.max(0, Math.min(item.box.y + item.box.height, other.box.y + other.box.height) -
        Math.max(item.box.y, other.box.y));
      const intersection = x * y;
      const union = item.box.width * item.box.height +
        other.box.width * other.box.height - intersection;
      return union > 0 && intersection / union >= 0.3;
    });
    if (!duplicate) kept.push(item);
  }
  return kept;
}

// Declared pixel size in a Facebook CDN avatar URL (…_s320x320, p50x50,
// dst-jpg_s168x168…), or 0 when the URL carries no size. A <=50px variant
// is unrecognisable no matter the crops (v1.6.32 model test: the leaked
// avatar at 50px found no face in any pass, at 160px+ male 93%+), so a
// small declared size must trigger a larger-variant attempt.
export function avatarUrlSize(url) {
  const match = String(url || '').match(/[_/][sp](\d{2,4})x(\d{2,4})(?=[_&./]|$)/i);
  return match ? Math.min(Number(match[1]), Number(match[2])) : 0;
}

// Larger variants of a small Facebook CDN avatar URL (v1.6.32). The size
// token is rewritten to 720px; if the CDN signature rejects the rewrite the
// fetch simply fails and the original URL is tried next, so this can only
// add candidates, never lose the original. Small originals try the large
// variant first (the small one is known-unrecognisable); unknown/large
// sizes keep the original first.
export function largerAvatarVariants(url) {
  const original = String(url || '');
  if (!/^https?:\/\//.test(original)) return [];
  const size = avatarUrlSize(original);
  const variants = [];
  if (size && size < 720) {
    variants.push(original.replace(/([_/][sp])\d{2,4}x\d{2,4}(?=[_&./]|$)/i, '$1720x720'));
    if (size < 320) {
      variants.push(original.replace(/([_/][sp])\d{2,4}x\d{2,4}(?=[_&./]|$)/i, '$1320x320'));
    }
  }
  const ordered = size && size < 160 ? [...variants, original] : [original, ...variants];
  return [...new Set(ordered)];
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

// Multi-image decision (v1.6.30): when the avatar alone is inconclusive,
// the cover photo and profile photos grid vote. Group photos never vote.
// One strong adult-male face blocks; two moderate adult-male faces block
// only when no female face votes against; a strong female face passes.
export const MULTI_STRONG_MALE = 0.85;
export const MULTI_VOTE_PROBABILITY = 0.70;
export function decideMultiImage(results) {
  const list = Array.isArray(results) ? results.filter(Boolean) : [];
  let maleVotes = 0, femaleVotes = 0, strongFemale = false, checked = 0;
  for (const result of list) {
    if (result.reason === 'multiple-faces' || result.reason === 'no-face' ||
        result.reason === 'fetch-failed' || result.reason === 'timeout' ||
        result.reason === 'model-error') continue;
    const face = result.face;
    if (!face || !Number.isFinite(face.genderProbability)) continue;
    checked += 1;
    if (face.gender === 'male' && face.age >= AVATAR_MIN_AGE) {
      if (face.genderProbability >= MULTI_STRONG_MALE) {
        return { blocked: true, reason: 'multi-male', maleVotes: maleVotes + 1,
          femaleVotes, checked, face };
      }
      if (face.genderProbability >= MULTI_VOTE_PROBABILITY) maleVotes += 1;
    } else if (face.gender === 'female') {
      if (face.genderProbability >= MULTI_STRONG_MALE) strongFemale = true;
      if (face.genderProbability >= MULTI_VOTE_PROBABILITY) femaleVotes += 1;
    }
  }
  if (maleVotes >= 2 && femaleVotes === 0) {
    return { blocked: true, reason: 'multi-male', maleVotes, femaleVotes, checked };
  }
  if (strongFemale) {
    return { blocked: false, reason: 'multi-female', maleVotes, femaleVotes, checked };
  }
  return { blocked: false, reason: 'multi-pass', maleVotes, femaleVotes, checked };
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
    case 'gender-male': return `资料性别：男性，已屏蔽${result.note ? `（${result.note}）` : ''}`;
    case 'gender-female': return '资料性别：女性，放行';
    case 'multi-male': return `多图识别：${result.checked || 0}张中${result.maleVotes || 0}张成年男性，已屏蔽${result.detail ? `（${result.detail}）` : ''}`;
    case 'multi-female': return `多图识别：女性，放行${result.detail ? `（${result.detail}）` : ''}`;
    case 'multi-pass': return `多图识别：未达屏蔽线（男性票${result.maleVotes || 0}），放行${result.detail ? `（${result.detail}）` : ''}`;
    case 'multi-timeout': return `多图识别超时，放行${result.detail ? `（${result.detail}）` : ''}`;
    case 'gate-pass': return `头像/多图识别未达屏蔽线，放行（${result.detail || '无可用图片'}）`;
    case 'fetch-failed': return '头像识别失败：取图失败（放行）';
    case 'timeout': return '头像识别失败：识别超时（放行）';
    case 'no-avatar': return '头像识别失败：没取到头像地址（放行）';
    case 'no-avatar-search': return '头像识别失败：搜索页没取到头像地址，进主页再认（放行）';
    case 'no-avatar-profile': return '头像识别失败：主页没取到头像地址（放行）';
    case 'model-error': return `头像识别失败：模型错误${result.error ? `（${String(result.error).slice(0, 60)}）` : ''}（放行）`;
    default: return `头像识别失败：${result.reason || '未知原因'}（放行）`;
  }
}
