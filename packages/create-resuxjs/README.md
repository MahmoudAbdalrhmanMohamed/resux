# create-resuxjs

> Official scaffolding CLI to quickly create new [Resux](https://github.com/MahmoudAbdalrhmanMohamed/resux) applications.

📖 **Official Documentation**: [https://mahmoudabdalrhmanmohamed.github.io/resux-docs/](https://mahmoudabdalrhmanmohamed.github.io/resux-docs/)

---

## Quickstart

Run the initializer using your package manager of choice:

```sh
# npm
npm create resuxjs@latest

# npx
npx create-resuxjs@latest

# pnpm
pnpm create resuxjs@latest

# yarn
yarn create resuxjs

# bun
bun create resuxjs@latest
```

### Specifying a Project Name

```sh
npx create-resuxjs@latest my-resux-app
```

---

## Command Options

| Option | Description | Example |
| :--- | :--- | :--- |
| `[dir]` | Target directory for the new app. Defaults to `resux-app`. | `npx create-resuxjs my-app` |
| `--template <name>` | Starter template. One of the eight below; defaults to `default`. | `--template full` |
| `--features <list>` | Comma-separated optional features, added on top of the features the template already includes. | `--features i18n,pwa` |
| `--hreflang` | Adds `hreflang` alternate links to the i18n config. Only used when `i18n` or `seo` is on. | `--features i18n --hreflang` |
| `--install` | Installs dependencies after scaffolding. | `--install` |
| `--no-install` | Skips dependency installation. | `--no-install` |
| `--package-manager <pm>` | `npm`, `pnpm`, `yarn` or `bun`, used for the install and for the printed next steps. Detected from the environment when omitted. | `--package-manager pnpm` |
| `--force` | Empties a non-empty target directory before scaffolding. The filesystem root, your home directory, the current directory and any directory that contains it are always refused. | `--force` |
| `-y`, `--yes` | Takes the default answer everywhere instead of prompting. | `--yes` |
| `-h`, `--help` | Prints this option list and exits. | `--help` |

Interactive prompts appear only when the process has a terminal and `--yes` was not passed.

---

## Templates

| Template | What it scaffolds |
| :--- | :--- |
| `minimal` | One page, one layout, and no plugins, middleware, islands, tests or server API. |
| `default` | The full starter: pages, default layout, `error.vue`, components, composables, route middleware, server-only plugins, a Vue island, server API routes and middleware, a test file, a Dockerfile and deployment notes. |
| `full` | `default` plus every optional feature. |
| `i18n` | `default` plus the `i18n` feature: localized routes, `locales/en.json` and `locales/ar.json`, and a `/i18n` demo page. |
| `pwa` | `default` plus the `pwa` feature: a web manifest, a service worker and the manifest/theme-color head entries. |
| `media` | `default` plus the `media` feature: a `/media` page showing the image and video helpers. |
| `package-compatibility` | `default` plus the `package-compatibility` feature: the `/package-tests/*` pages and the `packages.mode` map in `resux.config.ts`. |
| `dashboard` | `default` with `seo`, `tailwind` and `server-api` already on: Tailwind/PostCSS setup and a `server/api/hello.get.ts` example. |

What a starter requests at load. `full` is the exception to the resume-first startup: it ships two client plugins (`client-only.client.ts` and `package-enhancements.client.ts`), and a client plugin forces the runtime at load on every page, so `full` fetches the Resux runtime before the first interaction. Its island is visible-triggered and is not the cause. `default` and `minimal` fetch no JavaScript at load: `default`'s island is visible-triggered, so its Vue module downloads when the island scrolls into view, or at once if it is on screen, and `minimal` created without optional features downloads nothing until the first interaction. A `minimal` app created with `--features` inherits what those features add, and a feature that writes a client plugin (`package-compatibility` does) fetches the runtime at load. That holds while the island is off screen. A `visible` island fires as soon as it is in the viewport, including at load, so whether a starter fetches JavaScript at load depends on the window: in the default template the island starts below the fold on a phone-sized window (390 by 844) and nothing is requested at load, while a desktop-sized window (1280 by 800) has it on screen and requests the runtime and the island module then.

## Optional features

| Feature | What it adds |
| :--- | :--- |
| `seo` | Keeps the page-level `useSeoMeta` blocks in the starter pages and enables the `--hreflang` switch. On by default in `default`, `full` and `dashboard`. |
| `i18n` | The `resuxjs/i18n` module and config, `locales/en.json` and `locales/ar.json`, a `/i18n` demo page and its navigation link. |
| `media` | A `/media` page showing the image and video helpers, and its navigation link. |
| `pwa` | `public/manifest.webmanifest`, `public/sw.js`, and the manifest link plus theme-color meta in the head. |
| `tailwind` | `tailwind.config.ts`, `postcss.config.cjs`, `assets/css/tailwind.css`, the stylesheet link and the three dev dependencies. |
| `package-compatibility` | The `/package-tests/*` pages, `plugins/package-enhancements.client.ts`, and the `packages.mode` map (`progressive`, `clientOnly`, `ssr`) in `resux.config.ts`. |
| `server-api` | Server API examples: `server/api/hello.get.ts`, `server/routes/health.get.ts` and `server/plugins/example.ts`. |
| `tests` | `tests/basic.test.ts`, plus the `vitest` dev dependency and the `test` script. On by default in `default` and `full`. |

`--features` adds to what the template already ships: `--template default --features i18n` keeps the template's SEO and adds i18n. The next-steps output says which features came from the template and which came from the flag.

---

## What Gets Scaffolded?

Each generated Resux app comes pre-configured with:
- **Resumable SSR Runtime**: Fine-grained server rendering with minimal client JS overhead.
- **Vue-like SFC Routing**: File-based routing in `pages/` using familiar `.vue` single-file components.
- **Built-in Dev Server & Nitro Engine**: Instant HMR dev server powered by Vite & multi-target server engine powered by Nitro.
- **TypeScript Support**: Full type checking and auto-generated globals out of the box.

---

## Next Steps

Once your project is created:

```sh
cd my-resux-app
npm run dev
```

Open `http://localhost:3000` to start developing!

---

## Resources

- 📖 **Documentation**: [https://mahmoudabdalrhmanmohamed.github.io/resux-docs/](https://mahmoudabdalrhmanmohamed.github.io/resux-docs/)
- 📦 **NPM Package**: [https://www.npmjs.com/package/create-resuxjs](https://www.npmjs.com/package/create-resuxjs)
- 🐙 **GitHub Repository**: [https://github.com/MahmoudAbdalrhmanMohamed/resux](https://github.com/MahmoudAbdalrhmanMohamed/resux)
- 🐞 **Report Issues**: [https://github.com/MahmoudAbdalrhmanMohamed/resux/issues](https://github.com/MahmoudAbdalrhmanMohamed/resux/issues)

---

License: [MIT](https://github.com/MahmoudAbdalrhmanMohamed/resux/blob/main/LICENSE)

