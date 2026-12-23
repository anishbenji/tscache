import { describe, expect, it } from "vitest";
import { fetcherUrl } from "../src/entries/vite";

// Implementer tests (step 109): fetcherUrl's hooks called directly, one
// path each, including the guards the real builds and dev servers of
// vite-fetcher-url.test.ts never reach. They pin the plugin's behaviour
// while its hooks move into module functions.

type Plugin = ReturnType<typeof fetcherUrl>;
type Context = ThisParameterType<Plugin["load"]>;
type Bundle = Parameters<Plugin["generateBundle"]>[1];

const FILE = "/repo/lib %41/fetcher.ts";
const OTHER = "/repo/other.ts";

interface Fake {
  context: Context;
  emitted: unknown[];
  /** The arguments of every `resolve` call, in order. */
  resolved: unknown[][];
}

/**
 * A plugin context in `consumer`'s environment that resolves `./fetcher`
 * and `./same` to FILE, `./other` to OTHER and nothing else, and numbers
 * the chunks it emits, recording each `resolve` call.
 */
function fake(consumer: "client" | "server" = "client"): Fake {
  const emitted: unknown[] = [];
  const resolved: unknown[][] = [];
  const ids: Record<string, string> = {
    "./fetcher": FILE,
    "./same": FILE,
    "./other": OTHER,
  };
  const context: Context = {
    async resolve(source, importer, options) {
      resolved.push([source, importer, options]);
      const id = ids[source];
      return id === undefined ? null : { id };
    },
    emitFile(file) {
      emitted.push(file);
      return `ref${emitted.length}`;
    },
    environment: { config: { consumer } },
  };
  return { context, emitted, resolved };
}

/** A plugin after Vite resolved its config. */
function plugin(command: "build" | "serve", base = "/"): Plugin {
  const p = fetcherUrl();
  p.configResolved({ command, base });
  return p;
}

/** The virtual id `resolveId` gives `source`. */
async function virtualId(p: Plugin, source: string): Promise<string> {
  const id = await p.resolveId.call(fake().context, source, "/repo/main.ts");
  if (id === undefined) throw new Error(`${source} did not resolve`);
  return id;
}

describe("fetcherUrl's resolveFileUrl (step 109)", () => {
  const options = { referenceId: "ref1", relativePath: "assets/f.mjs" };

  it("leaves a browser environment's URL, and another file's, to Vite", async () => {
    const p = plugin("build");
    const id = await virtualId(p, "./fetcher?fetcher");
    p.load.call(fake("client").context, id);
    expect(p.resolveFileUrl.call(fake("client").context, options)).toBeNull();
    expect(
      p.resolveFileUrl.call(fake("server").context, {
        ...options,
        referenceId: "ref2",
      }),
    ).toBeNull();
  });
});

describe("fetcherUrl's generateBundle (step 109)", () => {
  const HELPER = "window.dispatchEvent(new Event('vite:preloadError'))";

  /**
   * Runs the bundle check with the fetchers `sources` name (FILE's by
   * default); gives the error it raised, if any.
   */
  async function check(
    bundle: Bundle,
    sources: string[] = ["./fetcher?fetcher"],
  ): Promise<string | undefined> {
    const p = plugin("build");
    for (const source of sources) await virtualId(p, source);
    const errors: string[] = [];
    const context = {
      error(message: string): never {
        errors.push(message);
        throw new Error(message);
      },
    };
    try {
      p.generateBundle.call(context, {}, bundle);
    } catch (error) {
      if (errors.length === 0) throw error;
    }
    return errors[0];
  }

  it("fails on the helper in a chunk the fetcher imports, naming both chunks", async () => {
    const message = await check({
      "fetcher.js": {
        type: "chunk",
        code: "",
        facadeModuleId: FILE,
        imports: ["a.js"],
      },
      "a.js": { type: "chunk", code: "", dynamicImports: ["b.js"] },
      "b.js": { type: "chunk", code: HELPER },
    });
    expect(message).toMatch(/^The fetcher fetcher\.js uses import\(\)/);
    expect(message).toContain("(in b.js)");
  });

  it("checks every fetcher: fails on the second when only it reaches the helper", async () => {
    const message = await check(
      {
        "fetcher.js": { type: "chunk", code: "", facadeModuleId: FILE },
        "other.js": {
          type: "chunk",
          code: "",
          facadeModuleId: OTHER,
          dynamicImports: ["lazy.js"],
        },
        "lazy.js": { type: "chunk", code: HELPER },
      },
      ["./fetcher?fetcher", "./other?fetcher"],
    );
    expect(message).toMatch(/^The fetcher other\.js uses import\(\)/);
    expect(message).toContain("(in lazy.js)");
  });

  it("passes a fetcher graph without the helper, cycles and missing chunks included", async () => {
    expect(
      await check({
        "fetcher.js": {
          type: "chunk",
          code: "",
          facadeModuleId: FILE,
          imports: ["a.js", "gone.js"],
        },
        "a.js": { type: "chunk", code: "", imports: ["fetcher.js"] },
        "page.js": { type: "chunk", code: HELPER, facadeModuleId: OTHER },
      }),
    ).toBeUndefined();
  });
});
