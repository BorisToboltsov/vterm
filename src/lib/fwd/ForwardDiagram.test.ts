import { render, screen } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import ForwardDiagram from "./ForwardDiagram.svelte";

// The diagram's contract (ADR 0088): the geography never flips — the laptop is
// always the left card — and the kind is told by which side is lit as the one
// the port opens on, and by the direction the capsules run. A field still
// being typed reads as an em dash, as everywhere else a rule is printed.

const cards = () => screen.getAllByTestId("fwd-diagram-card");
const hotSide = () => cards().find((c) => c.className.includes("fwd-hot"));

describe("ForwardDiagram", () => {
  it("lights the laptop for a local rule and carries the destination on the server", () => {
    render(ForwardDiagram, {
      props: {
        kind: "local",
        listenPort: 5432,
        remoteBind: null,
        destHost: "10.1.30.42",
        destPort: 5432,
        serverName: "prod-db",
      },
    });
    expect(hotSide()?.dataset.side).toBe("left");
    expect(hotSide()?.textContent).toContain("127.0.0.1:5432");
    expect(cards()[1].textContent).toContain("10.1.30.42:5432");
    expect(cards()[1].textContent).toContain("prod-db");
    expect(screen.getByTestId("fwd-diagram").dataset.dir).toBe("fwd");
  });

  it("lights the server for a remote rule and runs the flow backwards", () => {
    render(ForwardDiagram, {
      props: {
        kind: "remote",
        listenPort: 8080,
        remoteBind: null,
        destHost: "127.0.0.1",
        destPort: 8080,
        serverName: "prod-db",
      },
    });
    expect(hotSide()?.dataset.side).toBe("right");
    // The bind defaults to the server's loopback when the rule keeps null.
    expect(hotSide()?.textContent).toContain("127.0.0.1:8080");
    expect(cards()[0].textContent).toContain("127.0.0.1:8080");
    expect(screen.getByTestId("fwd-diagram").dataset.dir).toBe("back");
  });

  it("keeps the chosen bind on the server card of a remote rule", () => {
    render(ForwardDiagram, {
      props: {
        kind: "remote",
        listenPort: 8080,
        remoteBind: "0.0.0.0",
        destHost: "127.0.0.1",
        destPort: 8080,
        serverName: "prod-db",
      },
    });
    expect(hotSide()?.textContent).toContain("0.0.0.0:8080");
  });

  it("shows the whole network on the far side of a SOCKS rule", () => {
    render(ForwardDiagram, {
      props: { kind: "dynamic", listenPort: 1080, remoteBind: null, destHost: "", destPort: NaN, serverName: "" },
    });
    expect(hotSide()?.dataset.side).toBe("left");
    expect(hotSide()?.textContent).toContain("127.0.0.1:1080");
    expect(cards()[1].textContent).toContain("any address");
  });

  it("reads a half-typed port as an em dash, never as NaN", () => {
    render(ForwardDiagram, {
      props: { kind: "local", listenPort: NaN, remoteBind: null, destHost: "", destPort: NaN, serverName: "" },
    });
    expect(hotSide()?.textContent).toContain("127.0.0.1:—");
    expect(cards()[1].textContent).toContain("—:—");
    // No ssh target — the server card falls back to its generic title.
    expect(cards()[1].textContent).toContain("Server");
  });
});
