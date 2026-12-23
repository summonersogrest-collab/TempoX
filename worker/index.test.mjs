import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './index.mjs';

const allowedRateLimit = { limit: async () => ({ success: true }) };

function audioRequest(filename = 'song.mp3') {
  const formData = new FormData();
  formData.set('file', new Blob(['audio bytes'], { type: 'audio/mpeg' }), filename);
  return new Request('https://worker.test/recognize', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': '127.0.0.1' },
    body: formData,
  });
}

test('health endpoint does not expose configuration', async () => {
  const response = await worker.fetch(new Request('https://worker.test/health'), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('recognition enforces rate limits', async () => {
  const response = await worker.fetch(audioRequest(), {
    AUDD_API_TOKEN: 'test-token',
    RATE_LIMITER: { limit: async () => ({ success: false }) },
  });
  assert.equal(response.status, 429);
});

test('recognition refuses to run without the provider secret', async () => {
  const response = await worker.fetch(audioRequest(), { RATE_LIMITER: allowedRateLimit });
  assert.equal(response.status, 503);
});

test('recognition rejects non-MP3 uploads', async () => {
  const response = await worker.fetch(audioRequest('song.wav'), {
    AUDD_API_TOKEN: 'test-token',
    RATE_LIMITER: allowedRateLimit,
  });
  assert.equal(response.status, 415);
});

test('recognition returns no match without forwarding a false result', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ status: 'success', result: null });

  try {
    const response = await worker.fetch(audioRequest(), {
      AUDD_API_TOKEN: 'server-only-token',
      RATE_LIMITER: allowedRateLimit,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { track: null });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('recognition forwards audio with the server-side token', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamForm;
  globalThis.fetch = async (_url, options) => {
    upstreamForm = options.body;
    return Response.json({
      status: 'success',
      result: { title: 'Track', artist: 'Artist', album: 'Album' },
    });
  };

  try {
    const response = await worker.fetch(audioRequest(), {
      AUDD_API_TOKEN: 'server-only-token',
      RATE_LIMITER: allowedRateLimit,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      track: { title: 'Track', artist: 'Artist', album: 'Album' },
    });
    assert.equal(upstreamForm.get('api_token'), 'server-only-token');
    assert.equal(upstreamForm.get('file').name, 'track.mp3');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
