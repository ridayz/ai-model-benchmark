import test from "node:test";
import assert from "node:assert/strict";
import {
  clamp,
  normalizeBase,
  normalizeModel,
  scoreAnswer,
  tokenLabel,
  gradeFor,
  detectEndpoint,
  guessAuthMode,
  DEFAULT_KEYWORDS,
} from "../scripts/lib/upstream.mjs";

test("normalizeBase membersihkan suffix endpoint", () => {
  assert.equal(normalizeBase("https://openrouter.ai/api/v1"), "https://openrouter.ai/api/v1");
  assert.equal(normalizeBase("https://openrouter.ai/api/v1/"), "https://openrouter.ai/api/v1");
  assert.equal(normalizeBase("https://openrouter.ai/api/v1/models"), "https://openrouter.ai/api/v1");
  assert.equal(
    normalizeBase("https://api.openai.com/v1/chat/completions"),
    "https://api.openai.com/v1",
  );
  assert.equal(normalizeBase("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/v1");
});

test("normalizeModel mendeteksi model gratis OpenRouter", () => {
  const model = normalizeModel({
    id: "google/gemma-3-27b-it:free",
    name: "Gemma 3 27B (free)",
    context_length: 131072,
    pricing: { prompt: "0", completion: "0" },
    architecture: { input_modalities: ["text", "image"] },
    supported_parameters: ["tools", "temperature"],
  });
  assert.equal(model.free, true);
  assert.equal(model.context, 131072);
  assert.equal(model.vision, true);
  assert.equal(model.tools, true);
  assert.equal(model.provider, "Google");
});

test("normalizeModel menandai model berbayar", () => {
  const model = normalizeModel({
    id: "openai/gpt-4o",
    name: "GPT-4o",
    pricing: { prompt: "0.0000025", completion: "0.00001" },
    supported_parameters: ["tools"],
    architecture: { input_modalities: ["text", "image"] },
  });
  assert.equal(model.free, false);
  assert.equal(model.pricing.known, true);
  assert.equal(model.capabilitySource, "endpoint");
});

test("normalizeModel memakai heuristik saat metadata tipis", () => {
  const model = normalizeModel({ id: "llama-3.3-70b-instruct", name: "Llama 3.3 70B" });
  assert.equal(model.tools, true);
  assert.equal(model.capabilitySource, "sebagian estimasi");
  assert.equal(model.pricing.known, false);
});

test("scoreAnswer memberi skor lebih tinggi untuk jawaban lengkap", () => {
  const lengkap = scoreAnswer({
    text: "1. TCP connectionless? Tidak: TCP connection-oriented, UDP connectionless.\n2. ```python\ndef fib(n):\n    return n if n < 2 else fib(n-1) + fib(n-2)\n```\n3. Jakarta.",
    keywords: DEFAULT_KEYWORDS,
    latencyMs: 800,
    totalTokens: 180,
  });
  const pendek = scoreAnswer({
    text: "iya",
    keywords: DEFAULT_KEYWORDS,
    latencyMs: 9000,
    totalTokens: 1400,
  });
  assert.ok(lengkap.score > pendek.score);
  assert.equal(lengkap.hits.length, DEFAULT_KEYWORDS.length);
  assert.ok(pendek.missing.length > 0);
  assert.equal(lengkap.tokenLabel, "Hemat");
  assert.equal(tokenLabel(1000), "Sedang");
  assert.equal(tokenLabel(2000), "Boros");
});

test("gradeFor mengikuti ambang batas", () => {
  assert.equal(gradeFor(90), "Sangat pintar");
  assert.equal(gradeFor(72), "Pintar");
  assert.equal(gradeFor(60), "Cukup");
  assert.equal(gradeFor(45), "Biasa");
  assert.equal(gradeFor(20), "Lemah");
});

test("detectEndpoint menebak provider dan auth dari host", () => {
  assert.deepEqual(detectEndpoint("https://openrouter.ai/api/v1"), {
    provider: "OpenRouter",
    authMode: "bearer",
  });
  assert.deepEqual(detectEndpoint("https://generativelanguage.googleapis.com/v1beta/openai"), {
    provider: "Google Gemini",
    authMode: "bearer",
  });
  assert.deepEqual(detectEndpoint("http://127.0.0.1:11434/v1"), {
    provider: "Lokal",
    authMode: "none",
  });
  assert.deepEqual(detectEndpoint("https://api.custom-llm.example/v1"), {
    provider: "Custom",
    authMode: "bearer",
  });
  assert.deepEqual(detectEndpoint(""), { provider: "", authMode: "none" });
  assert.equal(guessAuthMode("https://api.anthropic.com/v1"), "x-api-key");
});

test("clamp membatasi nilai", () => {
  assert.equal(clamp(-1, 0, 1), 0);
  assert.equal(clamp(2, 0, 1), 1);
  assert.equal(clamp(0.5, 0, 1), 0.5);
});
