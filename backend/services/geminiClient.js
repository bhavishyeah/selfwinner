'use strict';
// Minimal Gemini (Google AI Studio) client for JSON output, using global fetch (Node >= 22).
// The API key travels only in the x-goog-api-key header: never in the URL, never in a log or an error message.
const DEFAULT_MODEL = 'gemini-2.5-flash';
const MODEL_RE = /^[a-z0-9][a-z0-9._-]*$/;
const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [2000, 6000, 18000];
const MAX_RETRY_HINT_MS = 60000;
const DEFAULT_TIMEOUT_MS = 60000;

// code: not_configured | quota | rate_limited | upstream | bad_response | timeout
class GeminiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GeminiError';
    this.code = code;
  }
}

const apiKeyFromEnv = () => {
  const key = process.env.GEMINI_API_KEY;
  return typeof key === 'string' && key.trim() !== '' ? key.trim() : '';
};
const isConfigured = () => apiKeyFromEnv() !== '';
const modelName = () => {
  const name = typeof process.env.GEMINI_MODEL === 'string' ? process.env.GEMINI_MODEL.trim() : '';
  return MODEL_RE.test(name) ? name : DEFAULT_MODEL;
};

// Removes the key (and anything shaped like a Google API key) from text before it is stored or shown.
const redact = (text, apiKey) => {
  let out = String(text === undefined || text === null ? '' : text);
  if (apiKey) out = out.split(apiKey).join('[redacted]');
  return out.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]').slice(0, 300);
};

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// "34s" or "34.5s" -> milliseconds
const parseRetryDelay = (value) => {
  const match = /^(\d+(?:\.\d+)?)s$/.exec(String(value || ''));
  return match ? Math.round(Number(match[1]) * 1000) : 0;
};

const detailsOf = (body) => (body && body.error && Array.isArray(body.error.details) ? body.error.details : []);

const isDailyQuota = (body) => {
  const message = body && body.error && typeof body.error.message === 'string' ? body.error.message : '';
  if (/per ?day|daily/i.test(message)) return true;
  return detailsOf(body).some(
    (d) => Array.isArray(d && d.violations) && d.violations.some((v) => /PerDay/i.test(String((v && (v.quotaId || v.quotaMetric)) || '')))
  );
};

const retryHintMs = (body) => {
  const info = detailsOf(body).find((d) => d && d.retryDelay);
  return info ? Math.min(parseRetryDelay(info.retryDelay), MAX_RETRY_HINT_MS) : 0;
};

const textOf = (body) => {
  const candidate = body && Array.isArray(body.candidates) ? body.candidates[0] : null;
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
  return parts
    .filter((p) => p && typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('');
};

// Sends one request. Returns { ok, status, body } or throws a GeminiError for network/timeout problems.
const send = async ({ fetchImpl, url, apiKey, payload, timeoutMs }) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    let body = null;
    try {
      body = await res.json();
    } catch (_) {
      body = null;
    }
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    if (controller.signal.aborted) throw new GeminiError('timeout', 'Gemini request timed out.');
    throw new GeminiError('upstream', `Gemini request failed (${redact(err && err.code ? err.code : 'network error', apiKey)}).`);
  } finally {
    clearTimeout(timer);
  }
};

// Returns the parsed JSON object. Throws GeminiError; messages never contain the key.
// Thinking tokens eat time and output budget. Only models that document a budget get one, and only when the caller asks.
// 2.5 flash / flash-lite accept 0 (off); 2.5 pro cannot be switched off (minimum 128). Other models: nothing is sent.
const thinkingConfigFor = (model, thinking) => {
  if (thinking !== 'off' && thinking !== 'low') return null;
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: thinking === 'off' ? 0 : 512 };
  if (/^gemini-2\.5-pro/.test(model)) return { thinkingBudget: thinking === 'off' ? 128 : 512 };
  return null;
};
const generateJson = async ({
  system, prompt, schema, model, fetchImpl, sleep, random, apiKey, timeoutMs, temperature,
  maxAttempts, maxOutputTokens, thinking, stage, log
} = {}) => {
  const key = apiKey || apiKeyFromEnv();
  if (!key) throw new GeminiError('not_configured', 'Gemini API key is not configured.');
  const useModel = model && MODEL_RE.test(model) ? model : modelName();
  const doFetch = fetchImpl || globalThis.fetch;
  const doSleep = sleep || defaultSleep;
  const rand = random || Math.random;
  const url = `${BASE_URL}/${encodeURIComponent(useModel)}:generateContent`;
  const perCallMs = timeoutMs || DEFAULT_TIMEOUT_MS;
  const attempts = Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= MAX_ATTEMPTS ? maxAttempts : MAX_ATTEMPTS;
  const thinkingConfig = thinkingConfigFor(useModel, thinking);
  const emit = typeof log === 'function' ? log : (line) => console.log(line);
  const payload = {
    contents: [{ role: 'user', parts: [{ text: String(prompt || '') }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: typeof temperature === 'number' && temperature >= 0 && temperature <= 2 ? temperature : 0.7,
      maxOutputTokens: Number.isInteger(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : 16384,
      ...(thinkingConfig ? { thinkingConfig } : {}),
      ...(schema ? { responseSchema: schema } : {})
    }
  };
  if (system) payload.systemInstruction = { parts: [{ text: String(system) }] };

  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let waitMs = 0;
    const startedAt = Date.now();
    const note = (outcome) =>
      emit(`[gemini] stage=${stage || 'call'} model=${useModel} attempt=${attempt + 1}/${attempts} outcome=${outcome} elapsedMs=${Date.now() - startedAt}`);
    try {
      const res = await send({ fetchImpl: doFetch, url, apiKey: key, payload, timeoutMs: perCallMs });
      note(res.ok ? 'ok' : `http_${res.status}`);
      const finish = res.ok && res.body && Array.isArray(res.body.candidates) && res.body.candidates[0] ? res.body.candidates[0].finishReason : undefined;
      if (finish) emit(`[gemini] stage=${stage || 'call'} finishReason=${String(finish).slice(0, 40)}`);
      if (res.ok) {
        const text = textOf(res.body);
        if (!text) throw new GeminiError('bad_response', 'Gemini returned no text (the answer may have been blocked).');
        try {
          const parsed = JSON.parse(text);
          if (parsed === null || typeof parsed !== 'object') throw new Error('not an object');
          return parsed;
        } catch (_) {
          throw new GeminiError('bad_response', finish === 'MAX_TOKENS' ? 'Gemini output was cut off (MAX_TOKENS) and is not valid JSON.' : 'Gemini returned text that is not valid JSON.');
        }
      }
      const apiMessage = redact(res.body && res.body.error && res.body.error.message, key);
      if (res.status === 429) {
        if (isDailyQuota(res.body)) throw new GeminiError('quota', 'Gemini daily quota is used up.');
        lastError = new GeminiError('rate_limited', `Gemini is rate limiting requests (HTTP 429). ${apiMessage}`.trim());
        waitMs = retryHintMs(res.body);
      } else if (res.status >= 500) {
        lastError = new GeminiError('upstream', `Gemini is unavailable (HTTP ${res.status}).`);
      } else {
        // 400 / 401 / 403 / 404: retrying cannot help.
        throw new GeminiError('upstream', `Gemini rejected the request (HTTP ${res.status}). ${apiMessage}`.trim());
      }
    } catch (caught) {
      let err = caught;
      if (!(err instanceof GeminiError)) throw new GeminiError('upstream', 'Gemini request failed.');
      if (err.code === 'timeout') {
        note('timeout');
        err = new GeminiError('timeout', `Gemini request timed out after ${Math.round(perCallMs / 1000)}s (stage ${stage || 'call'}, model ${useModel}, attempt ${attempt + 1}/${attempts}).`);
      }
      if (err.code !== 'timeout' && err.code !== 'upstream') throw err;
      // upstream thrown by send() (network) is retryable; a 4xx rejection is not.
      if (err.code === 'upstream' && /rejected the request/.test(err.message)) throw err;
      lastError = err;
    }
    if (attempt < attempts - 1) {
      const delay = Math.max(BACKOFF_MS[attempt], waitMs) + Math.floor(rand() * 500);
      await doSleep(delay);
    }
  }
  throw lastError || new GeminiError('upstream', 'Gemini request failed.');
};

module.exports = { generateJson, isConfigured, modelName, redact, GeminiError, DEFAULT_MODEL, MODEL_RE };
