import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeMessageCatalogProblem,
  loadJsonMessageCatalog,
  resetMessageCatalogWarnings,
} from "../src/i18n/messageCatalog.js";

const roots: string[] = [];
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetMessageCatalogWarnings();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  warn.mockRestore();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-i18n-catalog-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

const warned = () => warn.mock.calls.map((call) => String(call[0]));

describe("i18n message catalog failures say why", () => {
  it("says the file does not exist, once, naming the configured path", async () => {
    const root = await project({});
    const missing = path.join(root, "locales/en.json");

    expect(loadJsonMessageCatalog(missing, "./locale/en.json")).toEqual({});
    expect(loadJsonMessageCatalog(missing, "./locale/en.json")).toEqual({});

    expect(warned()).toHaveLength(1);
    expect(warned()[0]).toContain("./locale/en.json");
    expect(warned()[0]).toContain("does not exist");
  });

  it("says the file is not valid JSON", async () => {
    const root = await project({ "locales/en.json": "{ greeting: Hello, }" });
    const file = path.join(root, "locales/en.json");

    expect(loadJsonMessageCatalog(file, "./locales/en.json")).toEqual({});
    expect(warned()).toHaveLength(1);
    expect(warned()[0]).toContain("not valid JSON");
  });

  it("says the file could not be read", async () => {
    // A directory where a file is expected: readFileSync throws on every platform. chmod 0o000 does not make a file
    // unreadable on Windows, which is how this test passed on Linux and failed on windows-latest.
    const root = await project({ "locales/en.json": JSON.stringify({ greeting: "Hello" }) });
    const file = path.join(root, "locales");

    expect(loadJsonMessageCatalog(file, "./locales/en.json")).toEqual({});
    expect(warned()).toHaveLength(1);
    expect(warned()[0]).toContain("could not be read");
  });

  it("says the file is an array", async () => {
    const root = await project({ "locales/en.json": JSON.stringify(["Hello"]) });
    const file = path.join(root, "locales/en.json");

    expect(loadJsonMessageCatalog(file, "./locales/en.json")).toEqual({});
    expect(warned()).toHaveLength(1);
    expect(warned()[0]).toContain("JSON array");
  });

  it("says the messages are nested under locale names", async () => {
    const root = await project({ "locales/en.json": JSON.stringify({ en: { greeting: "Hello" }, ar: { greeting: "Marhaba" } }) });
    const file = path.join(root, "locales/en.json");

    expect(loadJsonMessageCatalog(file, "./locales/en.json")).toEqual({});
    expect(warned()).toHaveLength(1);
    expect(warned()[0]).toContain("nested under locale names");
  });

  it("says nothing for a catalog with nested keys, numbers and an empty string", async () => {
    const catalog = { greeting: "Hello", nav: { home: "Home" }, count: 5, flag: true, empty: "" };
    const root = await project({ "locales/en.json": JSON.stringify(catalog) });
    const file = path.join(root, "locales/en.json");

    expect(loadJsonMessageCatalog(file, "./locales/en.json")).toEqual(catalog);
    expect(warned()).toHaveLength(0);
    expect(describeMessageCatalogProblem(catalog)).toBeNull();
  });

  it("does not warn about an entry whose value is an empty string", () => {
    expect(describeMessageCatalogProblem({ greeting: "" })).toBeNull();
  });

  it("describes an empty object and a null file", () => {
    expect(describeMessageCatalogProblem({})).toContain("empty object");
    expect(describeMessageCatalogProblem(null)).toContain("null");
    expect(describeMessageCatalogProblem("Hello")).toContain("string");
  });
});
