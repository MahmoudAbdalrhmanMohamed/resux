import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

function getServerPlugins(): string[] {
  const dir = path.resolve("server/plugins");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.(ts|js|mjs)$/.test(f) && !f.endsWith(".d.ts"))
    .map((f) => path.join(dir, f));
}

const immutableAsset = { headers: { "cache-control": "public, max-age=31536000, immutable" } };
const noStore = { headers: { "cache-control": "no-store" } };

function getResuxGeneratedPlugins(): string[] {
  const file = path.resolve(".resux-nitro/plugins/resux-halal-guard.ts");
  return existsSync(file) ? [file] : [];
}

export default {
  compatibilityDate: "2026-05-02",
  // Writes .br and .gz copies of compressible public files, the runtime client included, at build time.
  compressPublicAssets: true,
  // Same "@/" and "~/" app-root aliases the Vite client build and resux start use,
  // so server handlers can import them in the built Nitro output too.
  alias: {
    "@": process.cwd(),
    "~": process.cwd()
  },
  // Resux uses top-level /plugins, /modules, and /middleware for app features.
  // Nitro auto-scans these folders too. Resux owns api/routes so handlers receive the Resux event shape.
  ignore: ["./plugins/**", "./modules/**", "./middleware/**", "api/**", "routes/**"],
  // Keep Nitro discovery scoped to the generated adapter directory and server directory.
  scanDirs: [".resux-nitro", "server"],
  plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],
  publicAssets: [
    {
      dir: "public",
      baseURL: "/"
    },
    {
      dir: ".resux/public",
      baseURL: "/",
      fallthrough: true
    },
    {
      dir: ".resux/client",
      baseURL: "/__resux",
      fallthrough: true
    }
  ],
  serverAssets: [
    {
      baseName: "resux",
      dir: ".resux/server"
    }
  ],
  handlers: [
    {
      route: "/**",
      handler: "./.resux-nitro/handler.ts"
    }
  ],
  // Only content-hashed files get the year-long cache. Module entries keep fixed names between builds,
  // so they stay no-store and a returning visitor always runs the current deploy.
  routeRules: {
    "/__resux/route": noStore,
    "/__resux/dev-events": noStore,
    "/__resux/handlers/**": noStore,
    "/__resux/plugins/**": noStore,
    "/__resux/middleware/**": noStore,
    "/__resux/vue-islands/**": noStore,
    "/__resux/runtime-client.mjs": noStore,
    "/__resux/client-enhancements.mjs": noStore,
    "/__resux/runtime/**": immutableAsset,
    "/__resux/chunks/**": immutableAsset,
    "/__resux/image": immutableAsset,
    "/api/**": noStore,
    "/**": noStore
  },
  prerender: {
    crawlLinks: false,
    routes: []
  }
};
