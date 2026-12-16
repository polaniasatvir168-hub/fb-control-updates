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
import { AVATAR_MALE_PROBABILITY, AVATAR_PROFILE_MALE_PROBABILITY, avatarCropRects, decideAvatarPasses } from './avatar-filter.js';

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

async function detectOn(bitmap, rect) {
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
  // female sample stayed female 98%. 0.25 produced duplicate faces.
  const detections = await faceapi
    .detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 }))
    .withAgeAndGender();
  return detections.map(item => ({
    gender: item.gender,
    genderProbability: item.genderProbability,
    age: item.age
  }));
}

async function recognise(dataUrl, threshold) {
  await loadModels();
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    // Original first; enlarged centre/top crops only while no face is found
    // (small faces in full-body avatars). A single found face decides at
    // once — running all passes unconditionally was the timeout trap.
    const rects = [{ x: 0, y: 0, width: bitmap.width, height: bitmap.height },
      ...avatarCropRects(bitmap.width, bitmap.height)];
    const passes = [];
    for (const rect of rects) {
      passes.push(await detectOn(bitmap, rect));
      if (passes[passes.length - 1].length > 0) break;
    }
    return passes;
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
    .then(passes => {
      const decision = decideAvatarPasses(passes, threshold);
      const face = passes.find(detections => detections.length === 1)?.[0] || null;
      sendResponse({ ok: true, passes, face, backend, ms: Date.now() - started, ...decision });
    })
    .catch(error => sendResponse({ ok: false, blocked: false, reason: 'model-error', backend, error: String(error?.message || error) }));
  return true;
});
