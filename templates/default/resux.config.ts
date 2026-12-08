export default defineResuxConfig({
  deploy: {
    target: "auto"
  },
  modules: [
    "resux:security",
    "resux:performance",
    // Self-hosts the font families the app declares; autoScan: false turns it off.
    "resuxjs/fonts"
  ],
  app: {
    head: {
      link: [
        { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
        { rel: "stylesheet", href: "/styles.css" }
      ]
    }
  },
  runtimeConfig: {
    public: {
      appName: "%PROJECT_TITLE%"
    }
  }
})
