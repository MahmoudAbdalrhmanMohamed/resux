import js from "@eslint/js";
import tseslint from "typescript-eslint";

// Errors catch real mistakes. Dead code and style findings are warnings so they show up
// in `npm run lint` without blocking; clean them up in small follow-ups.
export default tseslint.config(
  { ignores: ["dist/**", "docs/**", "templates/**", "node_modules/**", ".resux/**", "packages/**", "**/*.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-unsafe-function-type": "off",
      "@typescript-eslint/no-this-alias": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-useless-assignment": "warn",
      "no-useless-escape": "warn",
      "prefer-const": "warn",
      "preserve-caught-error": "off",
      "no-control-regex": "off",
      "no-unsafe-optional-chaining": "warn",
    },
  },
  {
    // Tests and scripts run on Node directly and had never been linted, so their globals were never declared. Named
    // here rather than pulled from a package: the list is short and a reader can check it.
    files: ["tests/**/*.ts", "scripts/**/*.mjs", "scripts/**/*.mts"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
        URL: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        setImmediate: "readonly",
        queueMicrotask: "readonly",
        fetch: "readonly",
        Response: "readonly",
        Request: "readonly",
        Headers: "readonly",
        FormData: "readonly",
        AbortController: "readonly",
        TextDecoder: "readonly",
        TextEncoder: "readonly",
        performance: "readonly",
        structuredClone: "readonly",
        globalThis: "readonly",
        require: "readonly",
        module: "readonly",
        // Some scripts drive a page through a browser session and hold code that runs in it, so the two contexts sit
        // in one file. Declaring the browser globals here is the honest version: the linter cannot tell which lines
        // run where, and a missing declaration would push someone to silence the rule instead.
        document: "readonly",
        window: "readonly",
        getComputedStyle: "readonly",
        MutationObserver: "readonly",
        requestAnimationFrame: "readonly",
        localStorage: "readonly",
        Event: "readonly",
        URLSearchParams: "readonly",
        HTMLElement: "readonly",
        Node: "readonly",
        Element: "readonly",
      },
    },
  },
);
