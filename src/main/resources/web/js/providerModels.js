// providerModels.js — the shared provider model-list probe (POST /api/provider/models).
//
// uifix3 ② (2026-10-06 21:36 author screenshot order): the onboarding config-model
// question must reuse the settings face's model detection ("逻辑照搬设置 … 复用或
// 抽共用，禁平行实现"). This module IS that extraction: `fetchProviderModels` +
// `normalizeModelEntry` moved VERBATIM out of sidebar.js (the settings provider
// dialog's auto-fetch, B1), and both consumers now import this one implementation:
//   - sidebar.js — the provider modal's fetch button + debounced auto-fetch
//     (wireProviderModelFetch) and the chain editors' dynamic layer;
//   - onboarding.js — the model question's "add a provider" field face, which
//     gains the same probe → candidate-list → pick flow (settings-same degrade:
//     a failed probe leaves the manual input usable, never blocks the flow).
//
// Backend contract (PresenceRoutes.scala "Provider model discovery"): POST body
// {baseUrl, apiKey?, protocol?, name?} → `{models: [...]}` on success, 502 +
// {error} on any probe failure — best-effort by design, the frontend degrades.
// `protocol` is sent only when the caller supplies one (the settings dialog
// forwards the selected protocol face; omitting it keeps the backend's
// stored-provider/anthropic fallback).
// Elements arrive either as plain id strings (old contract) or objects carrying
// optional metadata (OpenRouter: context_length + architecture input modalities
// + top_provider.max_completion_tokens; Gemini: inputTokenLimit +
// outputTokenLimit; OpenAI and Anthropic report ids only) — normalized to
// {id, contextLength|null, maxOutputTokens|null, vision|null} below. `vision`
// is true ONLY when the provider explicitly lists an image modality;
// missing/unknown stays null (never false).

import { key } from './branding.js';

function providerAuthHeaders() {
  const tok = localStorage.getItem(key('token')) || '';
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}

/** Normalize one models[] element: 'id-string' | {id, contextLength?,
 *  maxOutputTokens?, vision?} → {id, contextLength|null, maxOutputTokens|null,
 *  vision|null}. `vision` is true only for an explicit `true`; anything else is
 *  unknown (null), never false. Unknown shapes are dropped. */
export function normalizeModelEntry(m) {
  if (typeof m === 'string' && m) {
    return { id: m, contextLength: null, maxOutputTokens: null, vision: null };
  }
  if (m && typeof m.id === 'string' && m.id) {
    return {
      id: m.id,
      contextLength: Number.isFinite(m.contextLength) ? m.contextLength : null,
      maxOutputTokens: Number.isFinite(m.maxOutputTokens) ? m.maxOutputTokens : null,
      vision: m.vision === true ? true : null,
    };
  }
  return null;
}

/** Merge a live provider-reported entry with a built-in catalog entry, per
 *  field: live value > catalog value > unknown (null). `vision` follows the
 *  same rule and is never fabricated (no data on either side stays null).
 *  Pure; exported for tests. */
export function mergeModelMetadata(liveEntry, catalogEntry) {
  const live = liveEntry || {};
  const catalog = catalogEntry || {};
  const num = (a, b) => (Number.isFinite(a) ? a : Number.isFinite(b) ? b : null);
  const flag = (a, b) => (typeof a === 'boolean' ? a : typeof b === 'boolean' ? b : null);
  return {
    id: live.id || catalog.id || null,
    contextLength: num(live.contextLength, catalog.contextLength),
    maxOutputTokens: num(live.maxOutputTokens, catalog.maxOutputTokens),
    vision: flag(live.vision, catalog.vision),
  };
}

/** Ask the gateway to fetch one provider's live model list. Never throws — the
 *  {ok, models|error} shape IS the error path (settings parity: the caller
 *  degrades to manual input instead of blocking the flow). 10s abort, matching
 *  the settings dialog's patience. A non-empty `protocol` is forwarded so the
 *  backend probes the face the user selected. */
export async function fetchProviderModels(baseUrl, apiKey, protocol) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const proto = typeof protocol === 'string' ? protocol.trim() : '';
    const payload = proto ? { baseUrl, apiKey, protocol: proto } : { baseUrl, apiKey };
    const resp = await fetch('/api/provider/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...providerAuthHeaders() },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) return { ok: false, error: data.error || `HTTP ${resp.status}` };
    const models = Array.isArray(data.models) ? data.models.map(normalizeModelEntry).filter(Boolean) : [];
    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(timer);
  }
}
