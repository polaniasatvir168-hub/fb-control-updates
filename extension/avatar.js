// Offscreen avatar screening (v1.6.20). Runs face-api locally in an offscreen
// document (service workers have no canvas/WebGL). Avatar bytes arrive from the
// background worker, are recognised here, and never leave the computer.
//
// v1.6.20 fixes a real-machine total failure: inputSize 416 (v1.6.19) made the
// tiny detector miss clear faces entirely and cost ~2-3s per pass on CPU
// (the bundled tf has no working WebGL backend in the offscreen document),
// so three passes always blew the 3-4s timeout and every avatar passed.
// Now: inputSize 224, crop passes only when the original finds no face,
// model warm-up/self-test on search start, and a reason code on every reply.
import * as faceapi from './face-api.esm.js';
import { tinyFaceDetectorWeights, ageGenderWeights } from './avatar-weights.js';
import { AVATAR_MALE_PROBABILITY, AVATAR_PROFILE_MALE_PROBABILITY, avatarCropRects, decideAvatarPasses, dedupeDetections } from './avatar-filter.js';

let modelsReady = null;
let backend = '';
let running = 0;
const queue = [];

function decodeWeights({ specs, data }) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return faceapi.tf.io.decodeWeights(bytes.buffer, specs);
}

function loadModels() {
  modelsReady ??= (async () => {
    try {
      await faceapi.tf.setBackend('webgl');
      if (faceapi.tf.getBackend() !== 'webgl') throw new Error('webgl unavailable');
    } catch {
      await faceapi.tf.setBackend('cpu');
    }
    await faceapi.tf.ready();
    backend = faceapi.tf.getBackend();
    faceapi.nets.tinyFaceDetector.loadFromWeightMap(decodeWeights(tinyFaceDetectorWeights));
    faceapi.nets.ageGenderNet.loadFromWeightMap(decodeWeights(ageGenderWeights));
  })().catch(error => {
    // Never cache a failed load: the next check must retry from scratch.
    modelsReady = null;
    throw error;
  });
  return modelsReady;
}

async function detectOn(bitmap, rect, inputSize = 224, scoreThreshold = 0.35) {
  // Enlarge small crops so tiny faces get enough pixels, but keep the
  // detector input at 224: 416 both misses faces and is ~3x slower on CPU.
  const scale = Math.max(1, 416 / Math.max(rect.width, rect.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(rect.width * scale);
  canvas.height = Math.round(rect.height * scale);
  canvas.getContext('2d').drawImage(bitmap, rect.x, rect.y, rect.width, rect.height,
    0, 0, canvas.width, canvas.height);
  // scoreThreshold 0.35 (v1.6.29): a real side-face avatar scored 0.48 on
  // the original and was missed at 0.5; 0.35 caught it (male 95%) while a
  // female sample stayed female 98%. 0.25 produced duplicate faces, so the
  // 0.25 last-resort pass (v1.6.32) merges overlapping boxes first.
  const detections = await faceapi
    .detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize, scoreThreshold }))
    .withAgeAndGender();
  return dedupeDetections(detections.map(item => ({
    gender: item.gender,
    genderProbability: item.genderProbability,
    age: item.age,
    score: item.detection.score,
    box: {
      x: item.detection.box.x, y: item.detection.box.y,
      width: item.detection.box.width, height: item.detection.box.height
    }
  }))).map(({ gender, genderProbability, age }) => ({ gender, genderProbability, age }));
}

// Per-image pass budget (v1.6.32): blank/wrong images must not burn the
// whole gate trying every crop; stop starting new passes after this long
// and decide on what ran. A found face still decides at once.
const RECOGNISE_BUDGET_MS = 6500;

async function recognise(dataUrl, threshold) {
  await loadModels();
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    // Original first; enlarged centre/top crops only while no face is found
    // (small faces in full-body avatars). A single found face decides at
    // once — running all passes unconditionally was the timeout trap.
    const started = Date.now();
    const whole = { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
    const rects = [whole, ...avatarCropRects(bitmap.width, bitmap.height)];
    const passes = [];
    // A weak first read must not end the chain (v1.6.32 second leak: the
    // small-face avatar at 100px read female 69% on the original, while a
    // centre crop read male 79%). Stop only on a blocking read or a clear
    // female; no-face / weak reads keep trying crops within budget.
    const settled = detections => {
      if (detections.length !== 1) return false;
      const [face] = detections;
      if (face.gender === 'male' && face.genderProbability >= threshold &&
          face.age >= 20) return true;
      return face.gender === 'female' && face.genderProbability >= 0.92;
    };
    for (const rect of rects) {
      if (passes.length && Date.now() - started > RECOGNISE_BUDGET_MS) break;
      passes.push(await detectOn(bitmap, rect));
      if (settled(passes[passes.length - 1])) break;
    }
    // Last resort (v1.6.32): still no face — one lower-threshold pass on the
    // original and one larger-input pass, budget permitting. A clear
    // half-body male leaked at 0.35 in every crop on the real machine while
    // the same avatar crop scores male 92% locally, so the fetched image
    // was smaller/worse than the displayed one; squeeze it harder before
    // passing. Duplicate boxes are merged in detectOn.
    if (!passes.some(settled)) {
      if (Date.now() - started <= RECOGNISE_BUDGET_MS) {
        passes.push(await detectOn(bitmap, whole, 224, 0.25));
      }
      if (!passes.some(settled) &&
          Date.now() - started <= RECOGNISE_BUDGET_MS) {
        passes.push(await detectOn(bitmap, whole, 320, 0.3));
      }
    }
    return { passes, width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

// Warm-up/self-test: load the models and run one inference on a blank canvas
// so the first real candidate does not pay cold-start inside its timeout.
async function warmup() {
  const started = Date.now();
  await loadModels();
  const canvas = document.createElement('canvas');
  canvas.width = 224;
  canvas.height = 224;
  canvas.getContext('2d').fillRect(0, 0, 224, 224);
  await faceapi
    .detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 }))
    .withAgeAndGender();
  return { ok: true, backend, ms: Date.now() - started };
}

// At most 2 recognitions at once; the rest queue here so search never stalls.
function schedule(job) {
  return new Promise((resolve, reject) => {
    const run = () => {
      running += 1;
      job().then(resolve, reject).finally(() => {
        running -= 1;
        queue.shift()?.();
      });
    };
    if (running < 2) run();
    else queue.push(run);
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'avatarWarmup') {
    schedule(warmup)
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, reason: 'model-error', error: String(error?.message || error) }));
    return true;
  }
  if (message?.type !== 'avatarCheck' || typeof message.dataUrl !== 'string') return undefined;
  const threshold = message.profile ? AVATAR_PROFILE_MALE_PROBABILITY : AVATAR_MALE_PROBABILITY;
  const started = Date.now();
  schedule(() => recognise(message.dataUrl, threshold))
    .then(({ passes, width, height }) => {
      const decision = decideAvatarPasses(passes, threshold);
      const face = passes.find(detections => detections.length === 1)?.[0] || null;
      sendResponse({ ok: true, passes, face, backend, width, height, ms: Date.now() - started, ...decision });
    })
    .catch(error => sendResponse({ ok: false, blocked: false, reason: 'model-error', backend, error: String(error?.message || error) }));
  return true;
});
