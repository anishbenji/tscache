import { afterEach, describe, expect, it, vi } from "vitest";
import { feedScope } from "../src/live";
import { startSession } from "../src/session";

describe("startSession", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for the live feed of its page's worker generation", () => {
    const requested: string[] = [];
    vi.stubGlobal("navigator", {
      locks: {
        request: (name: string) => {
          requested.push(name);
          return new Promise(() => {});
        },
      },
    });
    vi.stubGlobal("document", { baseURI: "https://example.com/app/" });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("removeEventListener", () => {});
    const worker = { workerUrl: "w-1.js", fetcherModule: "/f-1.js" };
    const session = startSession({ open: () => new Promise(() => {}), worker });
    // Another source is another request, for the same generation's feed.
    session.chooseFeed("poll");
    void session.dispose();
    const scope = feedScope(worker, "https://example.com/app/");
    expect(requested).toHaveLength(2);
    for (const name of requested) expect(name).toContain(scope);
  });
});
