// Per-account request gate for LobsterAI.
//
// Default: one upstream request at a time for an account, with a random
// 250-500 ms gap between request starts. The optional "allow_parallel" switch
// raises the per-account limit to 2 while keeping the same spacing.
// Streaming (SSE) responses keep their slot until the body ends or is
// cancelled, so a long chat stream really counts as in flight.

import { createHash } from "node:crypto";

import {
  PARALLEL_CONCURRENCY,
  REQUEST_MAX_INTERVAL_MS,
  REQUEST_MIN_INTERVAL_MS,
  SERIAL_CONCURRENCY,
} from "./constants.mjs";
import { firstString } from "./util.mjs";

const buckets = new Map();

export function gateKey(auth) {
  const identity = firstString(auth?.uid, auth?.accountId, auth?.refresh, auth?.access);
  if (!identity) return "anonymous";
  return createHash("sha256").update(identity).digest("hex").slice(0, 32);
}

export function concurrencyFor(parallel) {
  return parallel === true ? PARALLEL_CONCURRENCY : SERIAL_CONCURRENCY;
}

function envNumber(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function requestInterval() {
  const min =
    envNumber("LOBSTERAI_REQUEST_MIN_INTERVAL_MS") ?? REQUEST_MIN_INTERVAL_MS;
  const max =
    envNumber("LOBSTERAI_REQUEST_MAX_INTERVAL_MS") ?? REQUEST_MAX_INTERVAL_MS;
  return { min: Math.max(0, min), max: Math.max(Math.max(0, min), max) };
}

function jitterMs(minMs, maxMs) {
  const min = Math.max(0, Number(minMs) || 0);
  const max = Math.max(min, Number(maxMs) || min);
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

function bucketFor(key) {
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { active: 0, nextStart: 0, queue: [], timer: null };
    buckets.set(key, bucket);
  }
  return bucket;
}

function pump(bucket) {
  if (bucket.timer) return;
  const head = bucket.queue[0];
  if (!head) return;
  const limit = Math.max(1, Number(head.limit) || 1);
  if (bucket.active >= limit) return;
  const wait = Math.max(0, bucket.nextStart - Date.now());
  if (wait > 0) {
    bucket.timer = setTimeout(() => {
      bucket.timer = null;
      pump(bucket);
    }, wait);
    return;
  }
  bucket.queue.shift();
  bucket.active += 1;
  const interval = requestInterval();
  const min = head.minIntervalMs ?? interval.min;
  const max = head.maxIntervalMs ?? interval.max;
  bucket.nextStart = Date.now() + jitterMs(min, max);
  head.cleanup?.();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    bucket.active = Math.max(0, bucket.active - 1);
    pump(bucket);
  };
  head.resolve(release);
  pump(bucket);
}

export function acquireSlot(auth, options = {}) {
  const key = gateKey(auth);
  const bucket = bucketFor(key);
  return new Promise((resolve, reject) => {
    const signal = options.signal;
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const entry = {
      limit: options.limit,
      minIntervalMs: options.minIntervalMs,
      maxIntervalMs: options.maxIntervalMs,
      resolve,
      cleanup: null,
    };
    if (signal) {
      const onAbort = () => {
        const index = bucket.queue.indexOf(entry);
        if (index >= 0) bucket.queue.splice(index, 1);
        reject(signal.reason ?? new Error("aborted"));
        pump(bucket);
      };
      entry.cleanup = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
    }
    bucket.queue.push(entry);
    pump(bucket);
  });
}

function holdStreamingResponse(response, release) {
  const reader = response.body.getReader();
  let released = false;
  const finish = () => {
    if (released) return;
    released = true;
    release();
  };
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish();
      try {
        await reader.cancel(reason);
      } catch {
        // The upstream stream may already be closed.
      }
    },
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export async function gatedFetch(auth, options, fetchImpl, url, init) {
  const release = await acquireSlot(auth, {
    limit: options?.limit,
    signal: init?.signal,
  });
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    release();
    throw error;
  }
  const contentType = String(response?.headers?.get?.("content-type") ?? "");
  if (!response?.body || !/text\/event-stream/i.test(contentType)) {
    release();
    return response;
  }
  return holdStreamingResponse(response, release);
}

export function resetGate() {
  for (const bucket of buckets.values()) {
    if (bucket.timer) clearTimeout(bucket.timer);
  }
  buckets.clear();
}

export const _gateInternals = {
  buckets,
  jitterMs,
};
