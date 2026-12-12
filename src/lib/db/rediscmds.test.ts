import { describe, expect, it } from "vitest";
import { classifyRedis } from "./redisclass";
import { REDIS_ASKS, REDIS_READS, REDIS_STATE } from "./rediscmds";

// The commands the window judges Redis by, as a file the backend reads too:
// every name here is a safe read in `db/rediscmd.rs` and no name there is
// missing here — one list, held in both words. An ask-group command asks on
// any server; a state command never runs.
describe("the Redis command list", () => {
  it("is the file the backend checks", async () => {
    const text = JSON.stringify({ reads: [...REDIS_READS] }, null, 2) + "\n";
    await expect(text).toMatchFileSnapshot("./rediscmds.cases.json");
  });

  it("every state command is refused by the backend, never asked here", () => {
    for (const name of REDIS_STATE) {
      expect(REDIS_READS).not.toContain(name);
    }
  });

  it("the ask groups are commands the list knows walk or erase everything", () => {
    expect([...REDIS_ASKS.flush]).toEqual(["FLUSHDB", "FLUSHALL"]);
    expect([...REDIS_ASKS.keys]).toEqual(["KEYS"]);
  });
});

describe("classify for Redis", () => {
  it("reads what the list knows, asks for the ask groups and the unknown", () => {
    const of = (text: string) => classifyRedis(text);
    expect(of("GET k").cls).toBe("read");
    expect(of("OBJECT ENCODING k").cls).toBe("read");
    expect(of("HGETALL k").cls).toBe("read");
    expect(of("SET k v").cls).toBe("other");
    expect(of("JSON.GET k").cls).toBe("other");
    expect(of("SOMETHINGNEW").cls).toBe("other");
    expect(of("FLUSHDB").cls).toBe("admin");
    expect(of("FLUSHALL async").cls).toBe("admin");
    expect(of("KEYS *").cls).toBe("admin");
    // The verb names the command; nothing is built of the answer.
    expect(of("SET k v").verb).toBe("SET");
    expect(of("GET k").tables).toEqual([]);
  });
});
