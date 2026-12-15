// Offscreen avatar screening (v1.6.17). Runs face-api locally in an offscreen
// document (service workers have no canvas/WebGL). Avatar bytes arrive from the
// background worker, are recognised here, and never leave the computer.
import * as faceapi from './face-api.esm.js';
import { tinyFaceDetectorWeights, ageGenderWeights } from './avatar-weights.js';
import { decideAvatar } from './avatar-filter.js';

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

async function recognise(dataUrl) {
  await loadModels();
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const detections = await faceapi
      .detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 }))
      .withAgeAndGender();
    return detections.map(item => ({
      gender: item.gender,
      genderProbability: item.genderProbability,
      age: item.age
    }));
  } finally {
    bitmap.close();
  }
}

// At most 2 recognitions at once; the rest queue here so search never stalls.
function schedule(dataUrl) {
  return new Promise((resolve, reject) => {
    const job = () => {
      running += 1;
      recognise(dataUrl).then(resolve, reject).finally(() => {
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
  schedule(message.dataUrl)
    .then(detections => sendResponse({ ok: true, detections, ...decideAvatar(detections) }))
    .catch(error => sendResponse({ ok: false, blocked: false, reason: 'error', error: String(error?.message || error) }));
  return true;
});
