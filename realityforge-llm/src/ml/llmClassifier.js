// llmClassifier.js — asks a vision LLM (Google Gemini) what material a camera crop shows.
//
// Request:  image (JPEG, base64) + a short instruction + a JSON "schema" for the answer.
// Response: { label, confidence, reason } — forced to that shape by the schema, so we can
//           parse it reliably instead of reading free text.
//
// The API key is typed in by YOU on the phone and stored only in that browser
// (localStorage). It is never in the code, so it never ends up in your public GitHub repo.

const API = 'https://generativelanguage.googleapis.com/v1beta';

// Lists the models this key can use for generateContent (names change over time,
// so we ask the API instead of hard-coding one).
export async function listModels(apiKey) {
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } });
  if (!res.ok) throw new Error(await errorText(res));
  const data = await res.json();
  return (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => m.name.replace(/^models\//, ''))     // "models/gemini-x" -> "gemini-x"
    .filter(n => n.startsWith('gemini'));
}

// Picks a sensible default: a fast, cheap "flash-lite" or "flash" model that is not a preview,
// not an image-generation model and not a text-to-speech model.
export function pickDefaultModel(models) {
  const ok = models.filter(n => !/image|tts|audio|live|embedding/.test(n));
  const stable = ok.filter(n => !/preview|exp/.test(n));
  return stable.find(n => n.includes('flash-lite')) ||
         stable.find(n => n.includes('flash')) ||
         ok.find(n => n.includes('flash')) || ok[0] || '';
}

// blob: JPEG image. labels: the allowed answers. Returns { label, confidence, reason, latencyMs }.
export async function classifyWithLLM(blob, { apiKey, model, labels, timeoutMs = 20000 }) {
  if (!apiKey) throw new Error('No API key. Enter it before starting AR.');
  if (!model) throw new Error('No model selected.');

  const prompt =
    'This is a close-up photo of a real surface taken by a phone camera. ' +
    `Classify the MATERIAL of the main surface as exactly one of: ${labels.join(', ')}. ` +
    'Judge the surface material itself, not objects lying on it. ' +
    'Use "other" if none fit or the image is too blurry or dark to tell. ' +
    'confidence is your probability (0 to 1) that the label is correct. ' +
    'reason is at most 12 words about the visual evidence (grain, weave, shine, etc).';

  const body = {
    contents: [{
      parts: [
        { text: prompt },
        { inline_data: { mime_type: 'image/jpeg', data: await blobToBase64(blob) } },
      ],
    }],
    generationConfig: {
      temperature: 0,                          // same image -> same answer, as far as possible
      responseMimeType: 'application/json',    // answer must be JSON...
      responseSchema: {                        // ...with exactly these fields
        type: 'OBJECT',
        properties: {
          label:      { type: 'STRING', enum: labels },
          confidence: { type: 'NUMBER' },
          reason:     { type: 'STRING' },
        },
        required: ['label', 'confidence', 'reason'],
      },
    },
  };

  // Stop waiting after timeoutMs, so a bad connection cannot hang the app.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(`${API}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? `No answer within ${timeoutMs / 1000} s` : 'Network error: ' + err.message);
  } finally {
    clearTimeout(timer);
  }
  const latencyMs = performance.now() - t0;
  if (!res.ok) throw new Error(await errorText(res));

  const data = await res.json();
  // Some models also return "thought" parts; we only want the final answer text.
  const parts = data.candidates?.[0]?.content?.parts || [];
  const text = parts.filter(p => p.text && !p.thought).map(p => p.text).join('');
  if (!text) throw new Error('Empty answer (blocked or no candidates).');

  const out = JSON.parse(text);
  if (!labels.includes(out.label)) out.label = 'other';               // never trust blindly
  out.confidence = Math.min(Math.max(Number(out.confidence) || 0, 0), 1);
  return { ...out, latencyMs };
}

// --- helpers ---
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.split(',')[1]);   // drop the "data:image/jpeg;base64," prefix
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function errorText(res) {
  let msg = `HTTP ${res.status}`;
  try { const j = await res.json(); if (j.error?.message) msg += ': ' + j.error.message; } catch {}
  if (res.status === 429) msg += ' (rate limit: wait a minute and try again)';
  if (res.status === 400 || res.status === 403) msg += ' (check the API key and model)';
  return msg;
}
