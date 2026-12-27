import test from "node:test";
import assert from "node:assert/strict";
import {ActionRegistry} from "./runtime/actions.js";
import {registerActions} from "./bridge/bridge-actions.js";
import manifest from "./agent-manifest.json" with {type:"json"};
import {samples} from "./script.js";

test("bridge shares parse, lookup, and classify as read-only bridge actions", async t => {
  const registry = new ActionRegistry();
  const scope = {base: "https://example.org/citecheck", network: "CiteCheck"};
  registerActions({register: def => registry.register(scope, def)});

  const entries = [...registry.entries.values()];
  assert.deepEqual(entries.map(e => e.name), manifest.actions.agentTools);
  for (const entry of entries) {
    assert.equal(entry.effect, "read");
    assert.equal(entry.availability, "bridge");
    assert.deepEqual(entry.callerOrigins, ["*"]);
  }

  const byName = new Map(entries.map(e => [e.name, e]));
  const parsed = await byName.get("parse").execute({request: samples[2]});
  assert.equal(parsed.doi, "10.9999/fake.doi.12345");

  t.mock.method(globalThis, "fetch", async url => url.includes("www.ebi.ac.uk")
    ? Response.json({resultList: {result: []}})
    : new Response(null, {status: 404}));

  const looked = await byName.get("lookup").execute({request: JSON.stringify(parsed)});
  assert.equal(looked.evidence.length, 4);
  const verdict = await byName.get("classify").execute({request: JSON.stringify(looked)});
  assert.equal(verdict.verdict, "Not found anywhere");
});
