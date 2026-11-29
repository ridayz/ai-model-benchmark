import test from "node:test";
import assert from "node:assert/strict";
import {
  OPENCODE_ENDPOINT,
  isOpencodeEndpoint,
  parseVerboseModels,
  parseRunEvents,
  summarizeRunEvents,
} from "../scripts/lib/opencode-bridge.mjs";
import { normalizeBase, detectEndpoint } from "../scripts/lib/upstream.mjs";

// Contoh nyata dari `opencode models --verbose opencode`.
const VERBOSE = `opencode/beam-free
{
  "id": "beam-free",
  "providerID": "opencode",
  "name": "Beam Free",
  "family": "beam-free",
  "api": {
    "id": "beam-free",
    "url": "https://opencode.ai/inference/openai/v1",
    "npm": "@ai-sdk/openai-compatible"
  },
  "status": "active",
  "headers": {},
  "options": {},
  "cost": {
    "input": 0,
    "output": 0,
    "cache": {
      "read": 0,
      "write": 0
    }
  },
  "limit": {
    "context": 1048576,
    "output": 131072
  },
  "capabilities": {
    "temperature": true,
    "reasoning": true,
    "attachment": false,
    "toolcall": true,
    "input": {
      "text": true
    },
    "output": {
      "text": true
    }
  },
  "release_date": "2026-10-05"
}
opencode/big-pickle
{
  "id": "big-pickle",
  "providerID": "opencode",
  "name": "Big Pickle",
  "status": "active",
  "cost": { "input": 0, "output": 0 },
  "limit": { "context": 200000, "output": 32000 },
  "capabilities": { "toolcall": true, "input": { "text": true }, "output": { "text": true } }
}`;

// Contoh nyata event JSON dari `opencode run --format json`.
const RUN = `log: mulai
{"type":"step_start","timestamp":1795947028937,"sessionID":"ses_x","part":{"id":"prt_1","messageID":"msg_1","sessionID":"ses_x","type":"step-start"}}
{"type":"text","timestamp":1795947028974,"sessionID":"ses_x","part":{"id":"prt_2","messageID":"msg_1","sessionID":"ses_x","type":"text","text":"OK","time":{"start":1795947028957,"end":1795947028962}}}
{"type":"step_finish","timestamp":1795947028974,"sessionID":"ses_x","part":{"id":"prt_3","reason":"stop","messageID":"msg_1","sessionID":"ses_x","type":"step-finish","tokens":{"total":18821,"input":13826,"output":3,"reasoning":0,"cache":{"write":0,"read":4992}},"cost":0}}`;

test("isOpencodeEndpoint + normalizeBase + detectEndpoint", () => {
  assert.equal(isOpencodeEndpoint("opencode://local"), true);
  assert.equal(isOpencodeEndpoint("https://opencode.ai/inference/v1"), false);
  assert.equal(normalizeBase("opencode://local/"), OPENCODE_ENDPOINT);
  const d = detectEndpoint(OPENCODE_ENDPOINT);
  assert.equal(d.authMode, "none");
  assert.match(d.provider, /opencode/i);
});

test("parseVerboseModels: dua bagian, kurung bersarang tidak memotong", () => {
  const models = parseVerboseModels(VERBOSE);
  assert.equal(models.length, 2);
  assert.equal(models[0].ref, "opencode/beam-free");
  assert.equal(models[0].meta.name, "Beam Free");
  assert.equal(models[0].meta.cost.input, 0);
  assert.equal(models[0].meta.limit.context, 1048576);
  assert.equal(models[0].meta.capabilities.toolcall, true);
  assert.equal(models[1].ref, "opencode/big-pickle");
  assert.equal(models[1].meta.name, "Big Pickle");
});

test("parseVerboseModels: output kosong/error", () => {
  assert.deepEqual(parseVerboseModels(""), []);
  assert.deepEqual(parseVerboseModels("opencode models tidak ditemukan"), []);
});

test("parseRunEvents: lewati baris non-JSON", () => {
  const events = parseRunEvents(RUN);
  assert.equal(events.length, 3);
  assert.deepEqual(events.map((e) => e.type), ["step_start", "text", "step_finish"]);
});

test("summarizeRunEvents: teks, latency dari timestamp, TTFT, token", () => {
  const s = summarizeRunEvents(parseRunEvents(RUN));
  assert.equal(s.text, "OK");
  assert.equal(s.latencyMs, 37); // 1795947028974 - 1795947028937
  assert.equal(s.ttftMs, 20); // time.start 1795947028957 - 1795947028937
  assert.equal(s.promptTokens, 13826);
  assert.equal(s.completionTokens, 3);
  assert.equal(s.totalTokens, 18821);
  assert.equal(s.finishReason, "stop");
  assert.equal(s.cost, 0);
  assert.equal(s.error, null);
});

test("summarizeRunEvents: gabungkan teks multi-part", () => {
  const s = summarizeRunEvents([
    { type: "step_start", timestamp: 100, part: { type: "step-start" } },
    { type: "text", timestamp: 120, part: { type: "text", text: "Jakarta", time: { start: 115 } } },
    { type: "text", timestamp: 150, part: { type: "text", text: ", ibu kota Indonesia." } },
    { type: "step_finish", timestamp: 160, part: { type: "step-finish", reason: "stop", tokens: { input: 5, output: 7 } } },
  ]);
  assert.equal(s.text, "Jakarta, ibu kota Indonesia.");
  assert.equal(s.latencyMs, 60);
  assert.equal(s.ttftMs, 15);
  assert.equal(s.totalTokens, 12);
});

test("summarizeRunEvents: tanpa teks & event error", () => {
  const s = summarizeRunEvents([
    { type: "step_start", timestamp: 10, part: {} },
    { type: "error", timestamp: 20, error: { data: { message: "Free usage limit reached" } } },
  ]);
  assert.equal(s.text, "");
  assert.equal(s.error, "Free usage limit reached");
});
