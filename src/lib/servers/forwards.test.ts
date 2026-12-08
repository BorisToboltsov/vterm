// The pure half of forwarding rules (ADR 0088): drafts and their problems,
// the routes' words, the ssh command a rule stands for. The same cases the
// backend refuses (`valid_forwards`) are refused here before the trip.
import { describe, expect, it } from "vitest";
import {
  draftProblem,
  forwardsOf,
  forwardsProblem,
  forwardsSummary,
  newForwardDraft,
  remoteBindOf,
  routeText,
  ruleOf,
  rulesOf,
  sshEquivalent,
  whyKey,
} from "./forwards";
import type { ForwardDraft } from "./forwards";
import type { ForwardRule, ServerProfile } from "../types";

const draft = (over: Partial<ForwardDraft> = {}): ForwardDraft => ({
  id: "f1",
  kind: "local",
  enabled: false,
  listenPort: 5432,
  remoteBind: null,
  destHost: "10.1.30.42",
  destPort: 5432,
  ...over,
});

const server = (forwards: ForwardRule[]): Pick<ServerProfile, "forwards"> => ({ forwards });

describe("drafts", () => {
  it("starts empty from a server without rules, copies otherwise", () => {
    expect(forwardsOf(null)).toEqual([]);
    const rules = [ruleOf(draft())];
    expect(forwardsOf(server(rules))).toEqual(rules);
    // A copy is the form's to edit: changing it must not touch the profile's.
    const copy = forwardsOf(server(rules));
    copy[0].listenPort = 6379;
    expect(rules[0].listenPort).toBe(5432);
  });

  it("a new draft is empty and off until asked", () => {
    const d = newForwardDraft("fixed-id");
    expect(d.id).toBe("fixed-id");
    expect(d.kind).toBe("local");
    expect(d.enabled).toBe(false);
    expect(Number.isNaN(d.listenPort)).toBe(true);
  });
});

describe("draftProblem", () => {
  it("a local rule needs its port, host and destination port", () => {
    expect(draftProblem(draft())).toBeNull();
    expect(draftProblem(draft({ listenPort: 0 }))).toBe("port");
    expect(draftProblem(draft({ listenPort: 70000 }))).toBe("port");
    expect(draftProblem(draft({ destHost: " " }))).toBe("host");
    expect(draftProblem(draft({ destHost: "not a host!" }))).toBe("host");
    expect(draftProblem(draft({ destPort: 0 }))).toBe("destPort");
  });

  it("a SOCKS rule needs only its port — the application names the rest", () => {
    expect(draftProblem(draft({ kind: "dynamic", destHost: "", destPort: NaN }))).toBeNull();
    expect(draftProblem(draft({ kind: "dynamic", listenPort: 99999 }))).toBe("port");
  });

  it("a remote rule may bind only the server's loopback or everything", () => {
    expect(draftProblem(draft({ kind: "remote", remoteBind: null }))).toBeNull();
    expect(draftProblem(draft({ kind: "remote", remoteBind: "0.0.0.0" }))).toBeNull();
    expect(draftProblem(draft({ kind: "remote", remoteBind: "10.0.0.1" }))).toBe("host");
  });
});

describe("forwardsProblem", () => {
  it("the same port twice on one side collides; the two sides do not", () => {
    expect(forwardsProblem([draft(), draft({ id: "f2", kind: "remote", listenPort: 5432 })])).toBeNull();
    expect(forwardsProblem([draft(), draft({ id: "f2", kind: "dynamic", listenPort: 5432 })])).toBe("clash");
    expect(
      forwardsProblem([
        draft({ kind: "remote" }),
        draft({ id: "f2", kind: "remote", listenPort: 5432 }),
      ]),
    ).toBe("clash");
    // A wrong field is its own problem.
    expect(forwardsProblem([draft({ destHost: "" })])).toBe("badRule");
    expect(forwardsProblem([])).toBeNull();
  });
});

describe("ruleOf / rulesOf", () => {
  it("trims and numbers what goes to the backend, defaulting the remote bind", () => {
    expect(ruleOf(draft({ destHost: " 10.1.30.42 " }))).toMatchObject({ destHost: "10.1.30.42" });
    expect(ruleOf(draft({ kind: "remote", remoteBind: "" })).remoteBind).toBe("127.0.0.1");
    expect(ruleOf(draft({ kind: "remote", remoteBind: "0.0.0.0" })).remoteBind).toBe("0.0.0.0");
    // A SOCKS rule carries no destination at all.
    expect(ruleOf(draft({ kind: "dynamic", destHost: "leftover", destPort: 80 }))).toMatchObject({
      destHost: "",
      destPort: 0,
    });
    expect(rulesOf([draft(), draft({ id: "f2" })])).toHaveLength(2);
  });
});

describe("the words of a rule", () => {
  it("routeText names the two ends by the rule's kind", () => {
    expect(routeText(draft())).toBe("127.0.0.1:5432 → 10.1.30.42:5432");
    expect(routeText(draft({ kind: "remote" }))).toBe("server:5432 → 10.1.30.42:5432");
    expect(routeText(draft({ kind: "dynamic", destHost: "", destPort: NaN }))).toBe(
      "127.0.0.1:5432 ⇄ SOCKS5",
    );
    // A field still being typed reads as a dash, never as NaN.
    expect(routeText(newForwardDraft())).toBe("127.0.0.1:— → —:—");
  });

  it("remoteBindOf defaults to the server's loopback", () => {
    expect(remoteBindOf({ kind: "remote", remoteBind: null })).toBe("127.0.0.1");
    expect(remoteBindOf({ kind: "remote", remoteBind: "0.0.0.0" })).toBe("0.0.0.0");
    expect(remoteBindOf({ kind: "local", remoteBind: null })).toBe("");
  });

  it("sshEquivalent spells the ssh command of each kind", () => {
    expect(sshEquivalent(draft(), "deploy@db")).toBe(
      "ssh -L 127.0.0.1:5432:10.1.30.42:5432 deploy@db",
    );
    expect(sshEquivalent(draft({ kind: "remote" }), "deploy@db")).toBe(
      "ssh -R 127.0.0.1:5432:10.1.30.42:5432 deploy@db",
    );
    expect(sshEquivalent(draft({ kind: "dynamic" }), "deploy@db")).toBe(
      "ssh -D 127.0.0.1:5432 deploy@db",
    );
  });

  it("whyKey words the backend's failure kinds", () => {
    expect(whyKey("port-in-use")).toBe("fwd.whyPortInUse");
    expect(whyKey("listen-failed")).toBe("fwd.whyListenFailed");
    expect(whyKey("server-refused")).toBe("fwd.whyServerRefused");
    expect(whyKey(null)).toBeNull();
    expect(whyKey("tomorrow")).toBeNull();
  });

  it("forwardsSummary counts the rules and the ones that ride the session", () => {
    expect(forwardsSummary([])).toEqual({ total: 0, enabled: 0 });
    expect(
      forwardsSummary([draft({ enabled: true }), draft({ id: "f2", enabled: true }), draft({ id: "f3" })]),
    ).toEqual({ total: 3, enabled: 2 });
  });
});
