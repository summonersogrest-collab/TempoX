const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ ok: true });
    }
    if (request.method !== 'POST' || url.pathname !== '/recognize') {
      return jsonResponse({ error: 'Route introuvable.' }, 404);
    }
    if (!env.AUDD_API_TOKEN || !env.RATE_LIMITER) {
      return jsonResponse({ error: 'Le service de reconnaissance est mal configuré.' }, 503);
    }

    const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    const rateLimit = await env.RATE_LIMITER.limit({ key: clientIp });
    if (!rateLimit.success) {
      return jsonResponse({ error: 'Trop de demandes. Réessayez dans une minute.' }, 429);
    }

    const contentLength = Number(request.headers.get('Content-Length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_AUDIO_BYTES + 65536) {
      return jsonResponse({ error: 'Le fichier MP3 dépasse la limite de 20 Mo.' }, 413);
    }

    let audio;
    try {
      const formData = await request.formData();
      audio = formData.get('file');
    } catch {
      return jsonResponse({ error: 'Le formulaire audio est invalide.' }, 400);
    }
    if (!(audio instanceof Blob) || audio.size === 0) {
      return jsonResponse({ error: 'Aucun fichier audio valide n’a été reçu.' }, 400);
    }
    if (audio.size > MAX_AUDIO_BYTES) {
      return jsonResponse({ error: 'Le fichier MP3 dépasse la limite de 20 Mo.' }, 413);
    }
    if (!/\.mp3$/i.test(audio.name ?? '')) {
      return jsonResponse({ error: 'Seuls les fichiers MP3 peuvent être identifiés.' }, 415);
    }

    const upstreamForm = new FormData();
    upstreamForm.set('api_token', env.AUDD_API_TOKEN);
    upstreamForm.set('file', audio, 'track.mp3');

    let payload;
    try {
      const upstream = await fetch('https://api.audd.io/', {
        method: 'POST',
        body: upstreamForm,
      });
      if (!upstream.ok) {
        return jsonResponse({ error: 'Le service musical est temporairement indisponible.' }, 502);
      }
      payload = await upstream.json();
    } catch {
      return jsonResponse({ error: 'Impossible de joindre le service musical.' }, 502);
    }

    if (payload?.status !== 'success') {
      return jsonResponse({ error: 'Le service musical n’a pas pu analyser ce fichier.' }, 502);
    }
    const result = payload.result;
    if (
      !result ||
      typeof result.title !== 'string' ||
      !result.title.trim() ||
      typeof result.artist !== 'string' ||
      !result.artist.trim()
    ) {
      return jsonResponse({ track: null });
    }

    return jsonResponse({
      track: {
        title: result.title.trim(),
        artist: result.artist.trim(),
        ...(typeof result.album === 'string' && result.album.trim()
          ? { album: result.album.trim() }
          : {}),
      },
    });
  },
};
