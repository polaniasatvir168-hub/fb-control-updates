// Offscreen avatar screening (v1.6.19). Runs face-api locally in an offscreen
// document (service workers have no canvas/WebGL). Avatar bytes arrive from the
// background worker, are recognised here, and never leave the computer.
import * as faceapi from './face-api.esm.js';
import { tinyFaceDetectorWeights, ageGenderWeights } from './avatar-weights.js';
import { AVATAR_MALE_PROBABILITY, AVATAR_PROFILE_MALE_PROBABILITY, avatarCropRects, decideAvatarPasses } from './avatar-filter.js';

let modelsReady = null;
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
    } catch {
      await faceapi.tf.setBackend('cpu');
    }
    await faceapi.tf.ready();
    faceapi.nets.tinyFaceDetector.loadFromWeightMap(await decodeWeights(tinyFaceDetectorWeights));
    faceapi.nets.ageGenderNet.loadFromWeightMap(await decodeWeights(ageGenderWeights));
  })();
  return modelsReady;
}

async function detectOn(bitmap, rect) {
  // Enlarge small crops to at least 416px so tiny faces get enough pixels.
  const scale = Math.max(1, 416 / Math.max(rect.width, rect.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(rect.width * scale);
  canvas.height = Math.round(rect.height * scale);
  canvas.getContext('2d').drawImage(bitmap, rect.x, rect.y, rect.width, rect.height,
    0, 0, canvas.width, canvas.height);
  const detections = await faceapi
    .detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 }))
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
    // Multi-pass (v1.6.19): original, then enlarged centre/top crops for
    // small faces in full-body avatars. Stops early once a pass blocks or
    // a group photo (multiple faces) makes it ambiguous.
    const rects = [{ x: 0, y: 0, width: bitmap.width, height: bitmap.height },
      ...avatarCropRects(bitmap.width, bitmap.height)];
    const passes = [];
    for (const rect of rects) {
      passes.push(await detectOn(bitmap, rect));
      if (decideAvatarPasses(passes, threshold).blocked) break;
      if (passes.some(detections => detections.length > 1)) break;
    }
    return passes;
  } finally {
    bitmap.close();
  }
}

// At most 2 recognitions at once; the rest queue here so search never stalls.
function schedule(dataUrl, threshold) {
  return new Promise((resolve, reject) => {
    const job = () => {
      running += 1;
      recognise(dataUrl, threshold).then(resolve, reject).finally(() => {
        running -= 1;
        queue.shift()?.();
      });
    };
    if (running < 2) job();
    else queue.push(job);
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'avatarCheck' || typeof message.dataUrl !== 'string') return undefined;
  const threshold = message.profile ? AVATAR_PROFILE_MALE_PROBABILITY : AVATAR_MALE_PROBABILITY;
  schedule(message.dataUrl, threshold)
    .then(passes => sendResponse({ ok: true, passes, ...decideAvatarPasses(passes, threshold) }))
    .catch(error => sendResponse({ ok: false, blocked: false, reason: 'error', error: String(error?.message || error) }));
  return true;
});
