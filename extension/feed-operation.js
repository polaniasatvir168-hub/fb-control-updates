// Homepage observations must not hold the heartbeat queue while a tab is loading.
export async function feedOperation(operation, milliseconds = 5000) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('首页操作等待超时。')), milliseconds);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
