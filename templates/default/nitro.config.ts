import { defineNitroConfig } from "resuxjs/nitro-config";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The app root is this file's own directory, resolved when the config runs rather than written into it: a config that
// carried a path from the machine that generated it would only be right there, and a fresh clone would disagree with
// its own scaffold. Windows reaches one directory under an 8.3 short name and a long one, and an alias built from the
// short spelling resolves the app's imports to a path the compiler's own root comparison does not recognise, so the root
// is canonicalised here - the platform's realpath first, because it is the only one that expands a short name.
const appRootAlias = (() => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  try {
    return typeof realpathSync.native === "function" ? realpathSync.native(root) : realpathSync(root);
  } catch {
    try {
      return realpathSync(root);
    } catch {
      return root;
    }
  }
})();

function getServerPlugins(): string[] {
  const dir = path.resolve("server/plugins");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.(ts|js|mjs)$/.test(f) && !f.endsWith(".d.ts"))
    .map((f) => path.join(dir, f));
}

function getResuxGeneratedPlugins(): string[] {
  const files = ["resux-halal-guard.ts", "resux-public-range.ts"].map((name) => path.resolve(".resux-nitro/plugins", name));
  return files.filter((file) => existsSync(file));
}

export default defineNitroConfig({
  compatibilityDate: "2026-05-02",
  cloudflare: {
    nodeCompat: true
  },
  // Writes .br and .gz copies of compressible public files, the runtime client included, at build time.
  compressPublicAssets: true,
  // The framework modules this app's own bundle imports, named for Nitro's trace so it copies the graph they reach.
  externals: {
    traceInclude: []
  },
  // Same "@/" and "~/" app-root aliases the Vite client build and resux start use,
  // so server handlers can import them in the built Nitro output too.
  alias: {
    "@": appRootAlias,
    "~": appRootAlias
  },
  // Resux uses top-level /plugins, /modules, and /middleware for app features.
  // Nitro auto-scans these folders too. Resux owns api/routes so handlers receive the Resux event shape.
  ignore: ["./plugins/**", "./modules/**", "./middleware/**", "assets/**", "api/**", "routes/**"],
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
  routeRules: {
    "/__resux/route": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/dev-events": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/handlers/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/plugins/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/middleware/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/vue-islands/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/runtime-client.mjs": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/runtime/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } },
    "/__resux/chunks/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } },
    "/__resux/assets/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } },
    "/__resux/client-enhancements.mjs": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/image": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/video": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/api/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/**": {
      headers: {
        "cache-control": "no-store"
      }
    }
  },
  prerender: {
    crawlLinks: false,
    routes: []
  }
});
