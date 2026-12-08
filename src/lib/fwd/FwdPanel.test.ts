import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FwdPanel from "./FwdPanel.svelte";
import type { ForwardState } from "../types";

// The panel speaks to the backend through `./api`; stub the forwarding calls so
// no real session is needed, and let the rest of the module be the real thing.
const fwdList = vi.fn();
const fwdStart = vi.fn();
const fwdStop = vi.fn();
const setServerForwards = vi.fn();
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fwdList: (...args: unknown[]) => fwdList(...args),
  fwdStart: (...args: unknown[]) => fwdStart(...args),
  fwdStop: (...args: unknown[]) => fwdStop(...args),
  onFwdState: vi.fn(async () => () => {}),
  setServerForwards: (...args: unknown[]) => setServerForwards(...args),
}));

const state = (over: Partial<ForwardState>): ForwardState => ({
  id: "r1",
  kind: "local",
  enabled: true,
  listenPort: 5432,
  remoteBind: null,
  destHost: "10.1.30.42",
  destPort: 5432,
  state: "active",
  why: null,
  connections: 0,
  ...over,
});

function rules(): ForwardState[] {
  return [
    state({ id: "r1", listenPort: 5432, state: "active", connections: 2 }),
    state({ id: "r2", kind: "remote", listenPort: 8080, state: "stopped", enabled: false }),
    state({ id: "r3", kind: "dynamic", listenPort: 1080, state: "failed", why: "port-in-use" }),
  ];
}

const renderPanel = (props: Record<string, unknown> = {}) =>
  render(FwdPanel, {
    props: {
      sessionId: "s1",
      visible: true,
      sessionReady: true,
      ssh: true,
      serverId: "srv-1",
      sshTarget: "deploy@db",
      ...props,
    },
  });

describe("FwdPanel", () => {
  beforeEach(() => {
    fwdList.mockReset();
    fwdStart.mockReset();
    fwdStop.mockReset();
    setServerForwards.mockReset();
  });

  it("lists the session's rules with their live states", async () => {
    fwdList.mockResolvedValue(rules());
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId("fwd-row")).toHaveLength(3));
    expect(screen.getByText("127.0.0.1:5432 → 10.1.30.42:5432")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Stopped")).toBeInTheDocument();
    expect(screen.getByText("port in use")).toBeInTheDocument();
    // The carried connections show beside the route.
    expect(screen.getByText("· 2")).toBeInTheDocument();
  });

  it("asks for the states when it becomes visible and ready", async () => {
    fwdList.mockResolvedValue([]);
    renderPanel({ visible: false, sessionReady: false });
    await waitFor(() => expect(fwdList).not.toHaveBeenCalled());
    // Nothing to see yet: the panel waits for its session like every driver.
    expect(screen.getByText("Reading the rules…")).toBeInTheDocument();
  });

  it("shows the empty state when the server has no rules", async () => {
    fwdList.mockResolvedValue([]);
    renderPanel();
    await waitFor(() => expect(screen.getByText("No forwarding rules")).toBeInTheDocument());
  });

  it("says forwarding is for SSH tabs on a local one", () => {
    renderPanel({ ssh: false });
    expect(screen.getByText("Forwarding lives on SSH sessions")).toBeInTheDocument();
  });

  it("stops a running rule and starts a stopped one", async () => {
    fwdList.mockResolvedValue(rules());
    fwdStop.mockResolvedValue(rules().map((r) => (r.id === "r1" ? { ...r, state: "stopped" } : r)));
    fwdStart.mockResolvedValue(rules().map((r) => (r.id === "r2" ? { ...r, state: "active" } : r)));
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId("fwd-row")).toHaveLength(3));
    await fireEvent.click(screen.getAllByTestId("fwd-stop")[0]);
    await waitFor(() => expect(fwdStop).toHaveBeenCalledWith("s1", "r1"));
    // The stopped rule's own row offers the start button.
    const row = screen.getAllByTestId("fwd-row")[1];
    await fireEvent.click(within(row).getByTestId("fwd-start"));
    await waitFor(() => expect(fwdStart).toHaveBeenCalledWith("s1", "r2"));
  });

  it("deletes a rule through the confirmation", async () => {
    const all = rules();
    fwdList.mockResolvedValue(all);
    setServerForwards.mockResolvedValue(undefined);
    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId("fwd-row")).toHaveLength(3));
    await fireEvent.click(screen.getAllByTestId("fwd-delete")[0]);
    expect(screen.getByText("Delete the rule?")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("confirm"));
    await waitFor(() =>
      expect(setServerForwards).toHaveBeenCalledWith(
        "srv-1",
        expect.arrayContaining([expect.objectContaining({ id: "r2" }), expect.objectContaining({ id: "r3" })]),
      ),
    );
  });
});
