import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

function getServerPlugins(): string[] {
  const dir = path.resolve("server/plugins");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.(ts|js|mjs)$/.test(f) && !f.endsWith(".d.ts"))
    .map((f) => path.join(dir, f));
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
  plugins: getServerPlugins(),
  publicAssets: [
    {
      dir: "public",
      baseURL: "/"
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
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/plugins/**": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/middleware/**": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/vue-islands/**": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/runtime-client.mjs": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/runtime/**": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/chunks/**": {
      headers: {
        "cache-control": "public, max-age=31536000, immutable"
      }
    },
    "/__resux/image": {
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
};
