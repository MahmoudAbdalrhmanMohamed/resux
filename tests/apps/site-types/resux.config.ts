export default defineResuxConfig({
  deploy: {
    target: "node"
  },
  modules: [
    "resux:security",
    "resux:performance",
    "resuxjs/i18n"
  ],
  app: {
    head: {
      link: [
        { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
        { rel: "stylesheet", href: "/styles.css" }
      ]
    }
  },
  i18n: {
    defaultLocale: "en",
    fallbackLocale: "en",
    strategy: "prefix_except_default",
    locales: [
      { code: "en", name: "English", dir: "ltr" },
      { code: "ar", name: "العربية", dir: "rtl" }
    ],
    messages: {
      en: () => import("./locales/en.json"),
      ar: () => import("./locales/ar.json")
    }
  },
  runtimeConfig: {
    public: {
      appName: "Site types"
    }
  }
})
