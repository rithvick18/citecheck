import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mountAgentChat, resolveSiteOriginUrl } from "./agent-chat.js";

test("resolveSiteOriginUrl preserves root and subpath bases with trailing slash", () => {
  assert.equal(
    resolveSiteOriginUrl("https://rithvick18.github.io/citecheck/agent-chat.js"),
    "https://rithvick18.github.io/citecheck/",
  );
  assert.equal(
    resolveSiteOriginUrl("http://127.0.0.1:8080/agent-chat.js"),
    "http://127.0.0.1:8080/",
  );
});

test("mountAgentChat passes root and resolved originUrl to bootFn and clears status", async () => {
  const root = { id: "agent-chat-root" };
  const statusEl = { textContent: "old", hidden: false };
  const fakeHandle = { engine: {}, trace: {}, actions: {} };
  let received = null;

  const result = await mountAgentChat({
    root,
    statusEl,
    originUrl: "https://rithvick18.github.io/citecheck/",
    bootFn: async (target, opts) => {
      received = { target, opts };
      return fakeHandle;
    },
  });

  assert.equal(result, fakeHandle);
  assert.deepEqual(received, {
    target: root,
    opts: { originUrl: "https://rithvick18.github.io/citecheck/" },
  });
  assert.equal(statusEl.textContent, "");
  assert.equal(statusEl.hidden, true);
});

test("mountAgentChat returns null when mount root is missing", async () => {
  let called = false;
  const result = await mountAgentChat({
    root: null,
    statusEl: null,
    bootFn: async () => {
      called = true;
    },
  });

  assert.equal(result, null);
  assert.equal(called, false);
});

test("mountAgentChat catches boot failure and surfaces alert without rejecting", async () => {
  const root = { id: "agent-chat-root" };
  const statusEl = { textContent: "", hidden: true };

  const result = await mountAgentChat({
    root,
    statusEl,
    originUrl: "http://127.0.0.1:8080/",
    bootFn: async () => {
      throw new Error("manifest unreachable");
    },
  });

  assert.equal(result, null);
  assert.equal(statusEl.hidden, false);
  assert.match(statusEl.textContent, /Could not load the optional agent chat/i);
  assert.match(statusEl.textContent, /unaffected/i);
});

test("index.html keeps primary workbench intact and exposes visible runtime mount slots with unique IDs", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");

  assert.match(html, /<h1>Check your references\.<\/h1>/);
  assert.match(html, /<details id="settings">/);
  assert.match(html, /<input type="password" id="key"/);
  assert.match(html, /<section id="agent-chat"[^>]*aria-labelledby="agent-chat-heading"/);
  assert.match(html, /<h2 id="agent-chat-heading">Optional agent chat \(BYOK\)<\/h2>/);
  assert.match(html, /<div id="agent-chat-root" class="agent-chat-root">/);
  for (const slot of ["header", "chat", "agents", "settings"]) {
    assert.match(html, new RegExp(`data-ns-slot="${slot}"`));
  }
  assert.match(html, /<p id="agent-chat-error"[^>]*role="alert" hidden><\/p>/);
  assert.match(html, /<script type="module" src="\.\/site\.js"><\/script>/);
  assert.match(html, /<script type="module" src="\.\/agent-chat\.js"><\/script>/);

  // Ensure the agent chat section is NOT nested inside a closed <details> element.
  const detailsClose = html.indexOf("</details>\n<section id=\"agent-chat\"");
  assert.ok(detailsClose > 0, "Expected #agent-chat to follow closed #settings details");

  // Ensure no duplicate DOM IDs exist in static markup.
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, new Set(ids).size, `Duplicate IDs found: ${ids.join(", ")}`);

  // Ensure no static ID collides with reference runtime IDs.
  for (const runtimeId of ["ns-key", "ns-apply", "ns-input", "ns-send", "ns-msgs", "ns-in-use", "ns-profile"]) {
    assert.ok(!ids.includes(runtimeId), `Static HTML must not predeclare ${runtimeId}`);
  }
});

test("site.js report redaction masks common API key prefixes without harming DOIs or normal words", async () => {
  const source = await readFile(new URL("./site.js", import.meta.url), "utf8");
  const match = source.match(/return text\.replace\(\/(.+?)\/g,"\[key redacted\]"\)/);
  assert.ok(match, "Expected key redaction regex in site.js markdownReport()");
  const regex = new RegExp(match[1], "g");

  const secrets = [
    "AIza" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r",
    "AQ." + "AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    "sk-proj-" + "1234567890abcdef1234567890abcdef",
    "sk-ant-api03-" + "1234567890abcdef1234567890",
    "sk-or-v1-" + "1234567890abcdef1234567890abcdef",
    "gsk_" + "1234567890abcdef1234567890abcdef",
    "otk_" + "1234567890abcdef1234567890",
    "otk_v1_eu_" + "1234567890abcdef1234567890",
    "hf_" + "1234567890abcdef1234567890abcdef",
  ];
  for (const secret of secrets) {
    assert.equal(`Cite (${secret}).`.replace(regex, "[key redacted]"), "Cite ([key redacted]).", secret);
  }

  const benign = [
    "Kucsko et al. (2013). Nanometre-scale thermometry in a living cell. doi:10.1038/nature12373",
    "arXiv:2303.08774",
    "doi:10.1000/task-12345678901234567890-disk-12345678901234567890",
    "risk-12345678901234567890 sk-123 short-token",
  ];
  for (const line of benign) {
    assert.equal(line.replace(regex, "[key redacted]"), line, line);
  }
});
