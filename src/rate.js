// Token bucket flood limit: `capacity` frames in a burst, refilled at `perSecond`.
export function createBucket({ capacity = 8, perSecond = 2, now = Date.now } = {}) {
  let tokens = capacity;
  let last = now();
  return {
    take() {
      const t = now();
      tokens = Math.min(capacity, tokens + ((t - last) / 1000) * perSecond);
      last = t;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}
