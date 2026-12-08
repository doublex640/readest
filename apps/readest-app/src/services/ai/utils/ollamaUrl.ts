// LOCAL CUSTOMIZATION (not upstream): normalise the Ollama base URL.
//
// Ollama serves two API surfaces from the same host:
//   - its native API          →  http://host:port/api/tags, /api/chat
//   - an OpenAI-compatible one →  http://host:port/v1/chat/completions
//
// Users routinely paste either form (many guides quote the /v1 URL). The
// native probes (`/api/tags`) and `ai-sdk-ollama` both need the ROOT, so a
// pasted `/v1` produced `http://host:port/v1/api/tags` — a 404 that surfaced
// as "No models detected" even with the server perfectly healthy.
export const OLLAMA_DEFAULT_BASE_URL = 'http://127.0.0.1:11434';

// Strip the OpenAI-compatible suffix and any trailing slash, add a scheme when
// the user pasted `127.0.0.1:11434`.
export const ollamaRootUrl = (baseUrl?: string): string => {
  let url = String(baseUrl || '').trim();
  if (!url) return OLLAMA_DEFAULT_BASE_URL;
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  // `/v1/api/tags` never exists; `/v1` is the OpenAI compatibility prefix.
  url = url.replace(/\/+$/, '').replace(/\/v1$/i, '');
  return url || OLLAMA_DEFAULT_BASE_URL;
};
