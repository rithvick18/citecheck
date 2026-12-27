// Actions CiteCheck shares with external agent sites through its action bridge.
// build_network.mjs names this module in bridge/agent-manifest.json. When another
// site's assistant calls CiteCheck, the bridge loads this module in a hidden frame
// on CiteCheck's origin (no DOM page). Only names listed in agent-manifest.json's
// actions.agentTools are exposed as tools to CiteCheck's agents.
import {parse, lookup, classify} from "../script.js";

/**
 * Shares CiteCheck's three stateless read actions (parse, lookup, classify)
 * with external agent sites via the Cognizant action bridge protocol.
 *
 * All three actions are read-only and expose no visitor data, credentials, or
 * mutations. Unpaywall remains disabled because EMAIL in script.js stays a
 * placeholder.
 */
class BridgeActions {
  /**
   * Public read-only actions may be called from any origin.
   * Replace with exact origin strings (scheme + host + optional port) to
   * restrict access to specific partner sites.
   */
  static EVERY_SITE = ["*"];

  /**
   * Path to saved sample evidence, resolved relative to this module so it
   * works inside bridge/ and under a subpath such as /citecheck/.
   */
  static SAMPLES = new URL("../samples.json", import.meta.url).href;

  static saved;
  static cache = new Map();

  /**
   * Register the shared read actions with the bridge's ActionRegistry facade.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({
      name: "parse",
      description: "Extract the identifiers and metadata in a single citation.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        properties: {
          request: {
            type: "string",
            description: "Raw citation string to parse."
          }
        },
        required: ["request"],
        additionalProperties: false
      },
      execute: ({request}) => parse(request)
    });

    actions.register({
      name: "lookup",
      description: "Check the parsed citation JSON against bibliographic indexes.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        properties: {
          request: {
            type: "string",
            description: "JSON string containing the parsed citation object (or {reference, sample})."
          }
        },
        required: ["request"],
        additionalProperties: false
      },
      execute: BridgeActions.lookupCitation
    });

    actions.register({
      name: "classify",
      description: "Compare the evidence JSON and return a deterministic verdict.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        properties: {
          request: {
            type: "string",
            description: "JSON string containing citation reference and source evidence."
          }
        },
        required: ["request"],
        additionalProperties: false
      },
      execute: ({request}) => classify(JSON.parse(request))
    });
  }

  /**
   * Query public bibliographic indexes for a parsed citation JSON string.
   *
   * :param args: Object containing the serialized lookup request.
   * :return: A promise of {reference, evidence}.
   */
  static async lookupCitation({request}) {
    const input = JSON.parse(request);
    if (input.sample === true) {
      BridgeActions.saved ??= fetch(BridgeActions.SAMPLES).then(r => r.json()).catch(() => ({}));
    }
    return lookup(input.reference || input, input.sample === true ? await BridgeActions.saved : {}, {
      cache: BridgeActions.cache
    });
  }
}

// The bridge runtime calls the module's registerActions export.
export const registerActions = BridgeActions.registerActions;
