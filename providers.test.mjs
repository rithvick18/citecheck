import test from "node:test";
import assert from "node:assert/strict";
import { explain, providers, providerUrl } from "./providers.js";

const sampleResult = {
  verdict: "Verified",
  confidence: "High",
  correct: { title: "A Study", author: "Smith", year: 2020, venue: "Science" },
  differences: [],
  notes: [],
  evidence: [
    {
      source: "Crossref",
      status: "Found",
      title: "A Study",
      author: "Smith",
      year: 2020,
      venue: "Science",
      retracted: false,
      preprint: false,
      saved: false,
      extraInternalField: "ignored",
    },
  ],
};

test("providerUrl accepts HTTPS and loopback HTTP URLs without credentials, query, or fragment", () => {
  assert.equal(providerUrl("https://openrouter.ai/api/v1").href, "https://openrouter.ai/api/v1");
  assert.equal(providerUrl("http://localhost:11434/v1").href, "http://localhost:11434/v1");
  assert.equal(providerUrl("http://127.0.0.1:8080/v1").href, "http://127.0.0.1:8080/v1");
  assert.equal(providerUrl("http://[::1]:11434/v1").href, "http://[::1]:11434/v1");
});

test("providerUrl rejects invalid, insecure remote, credentialed, query, and fragment URLs", () => {
  assert.throws(() => providerUrl("not a url"), /valid provider base URL/i);
  for (const bad of [
    "http://api.openai.com/v1",
    "ftp://example.com/v1",
    "file:///etc/passwd",
    "https://user:pass@openrouter.ai/api/v1",
    "https://user@openrouter.ai/api/v1",
    "https://openrouter.ai/api/v1?key=abc",
    "https://openrouter.ai/api/v1#section",
  ]) {
    assert.throws(() => providerUrl(bad), /HTTPS base URL or a local HTTP URL/i, bad);
  }
});

test("explain validates model IDs before making any fetch call", async t => {
  let called = false;
  t.mock.method(globalThis, "fetch", async () => {
    called = true;
    throw new Error("should not be called");
  });

  await assert.rejects(
    () => explain({ provider: "gemini", base: providers.gemini.base, key: "k", model: "" }, sampleResult),
    /Enter a Gemini model ID/i
  );
  await assert.rejects(
    () => explain({ provider: "gemini", base: providers.gemini.base, key: "k", model: "gpt-4.1-mini" }, sampleResult),
    /Enter a Gemini model ID/i
  );
  await assert.rejects(
    () => explain({ provider: "gemini", base: providers.gemini.base, key: "k", model: "gemini-foo/../bar" }, sampleResult),
    /Enter a Gemini model ID/i
  );
  await assert.rejects(
    () => explain({ provider: "openai", base: providers.openai.base, key: "k", model: "" }, sampleResult),
    /Enter a model ID for OpenAI/i
  );
  assert.equal(called, false);
});

test("explain uses safe fetch options, provider-specific headers, thought filtering, and key redaction", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (url.includes("generativelanguage.googleapis.com")) {
      return Response.json({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: "Internal reasoning" },
              { text: "Verified match. Echo secret-gemini-key." },
            ],
          },
        }],
      });
    }
    return Response.json({
      choices: [{ message: { content: "  Verified by Crossref. Echo secret-or-key.  " } }],
    });
  });

  const geminiText = await explain(
    {
      provider: "gemini",
      base: providers.gemini.base + "/",
      key: "secret-gemini-key",
      model: providers.gemini.model,
    },
    sampleResult
  );
  assert.equal(geminiText, "Verified match. Echo [redacted].");

  const openRouterText = await explain(
    {
      provider: "openrouter",
      base: providers.openrouter.base + "//",
      key: "secret-or-key",
      model: providers.openrouter.model,
    },
    sampleResult
  );
  assert.equal(openRouterText, "Verified by Crossref. Echo [redacted].");

  assert.equal(calls.length, 2);

  const [geminiCall, orCall] = calls;
  assert.equal(
    geminiCall.url,
    `${providers.gemini.base}/models/${encodeURIComponent(providers.gemini.model)}:generateContent`
  );
  assert.equal(geminiCall.init.method, "POST");
  assert.equal(geminiCall.init.credentials, "omit");
  assert.equal(geminiCall.init.redirect, "error");
  assert.equal(geminiCall.init.referrerPolicy, "no-referrer");
  assert.ok(geminiCall.init.signal instanceof AbortSignal);
  assert.equal(geminiCall.init.headers["x-goog-api-key"], "secret-gemini-key");
  assert.equal(geminiCall.init.headers.Authorization, undefined);
  const geminiBody = JSON.parse(geminiCall.init.body);
  assert.ok(geminiBody.systemInstruction?.parts?.[0]?.text);
  assert.equal(JSON.parse(geminiBody.contents[0].parts[0].text).sources[0].extraInternalField, undefined);

  assert.equal(orCall.url, `${providers.openrouter.base}/chat/completions`);
  assert.equal(orCall.init.method, "POST");
  assert.equal(orCall.init.credentials, "omit");
  assert.equal(orCall.init.redirect, "error");
  assert.equal(orCall.init.referrerPolicy, "no-referrer");
  assert.ok(orCall.init.signal instanceof AbortSignal);
  assert.equal(orCall.init.headers.Authorization, "Bearer secret-or-key");
  assert.equal(orCall.init.headers["x-goog-api-key"], undefined);
});

test("explain avoids self-referential network errors for Gemini/OpenRouter and preserves guidance for others", async t => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("Failed to fetch");
  });

  for (const cfg of [
    { provider: "gemini", base: providers.gemini.base, key: "k", model: providers.gemini.model },
    { provider: "gemini", base: "https://proxy.example.com/v1beta", key: "k", model: providers.gemini.model },
    { provider: "openrouter", base: providers.openrouter.base, key: "k", model: providers.openrouter.model },
    { provider: "custom", base: providers.openrouter.base, key: "k", model: providers.openrouter.model },
  ]) {
    await assert.rejects(
      () => explain(cfg, sampleResult),
      err => {
        assert.match(err.message, /Could not reach .+ from the browser/i);
        assert.match(err.message, /connection|CORS|endpoint/i);
        assert.doesNotMatch(err.message, /Try Gemini or OpenRouter/i);
        return true;
      }
    );
  }

  for (const id of ["openai", "groq", "otari", "custom"]) {
    await assert.rejects(
      () => explain({ provider: id, base: providers[id].base, key: "k", model: providers[id].model }, sampleResult),
      { message: `${providers[id].label} can’t be called directly from the browser. Try Gemini or OpenRouter.` }
    );
  }
});

test("explain reports TimeoutError distinctly for all providers", async t => {
  t.mock.method(globalThis, "fetch", async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    throw err;
  });

  await assert.rejects(
    () => explain({ provider: "gemini", base: providers.gemini.base, key: "k", model: providers.gemini.model }, sampleResult),
    { message: "Gemini took too long to respond." }
  );
  await assert.rejects(
    () => explain({ provider: "openrouter", base: providers.openrouter.base, key: "k", model: providers.openrouter.model }, sampleResult),
    { message: "OpenRouter took too long to respond." }
  );
  await assert.rejects(
    () => explain({ provider: "openai", base: providers.openai.base, key: "k", model: providers.openai.model }, sampleResult),
    { message: "OpenAI took too long to respond." }
  );
});

test("explain maps HTTP error responses and empty output accurately", async t => {
  const responses = [
    new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED" } }), { status: 403 }),
    new Response(JSON.stringify({ error: { details: [{ reason: "API_KEY_INVALID" }] } }), { status: 400 }),
    new Response(JSON.stringify({ error: { code: "insufficient_quota" } }), { status: 402 }),
    new Response(JSON.stringify({ error: {} }), { status: 404 }),
    new Response(JSON.stringify({ error: {} }), { status: 500 }),
    Response.json({ choices: [{ message: { content: "   " } }] }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());

  const orCfg = { provider: "openrouter", base: providers.openrouter.base, key: "k", model: providers.openrouter.model };
  await assert.rejects(() => explain(orCfg, sampleResult), /rejected by OpenRouter/i);
  await assert.rejects(() => explain(orCfg, sampleResult), /rejected by OpenRouter/i);
  await assert.rejects(() => explain(orCfg, sampleResult), /rate limit or quota reached/i);
  await assert.rejects(() => explain(orCfg, sampleResult), /Model not found at OpenRouter/i);
  await assert.rejects(() => explain(orCfg, sampleResult), /could not generate an explanation/i);
  await assert.rejects(() => explain(orCfg, sampleResult), /returned no explanation/i);
});
