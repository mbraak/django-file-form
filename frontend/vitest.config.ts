import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Use the browser build of tus-js-client and the shims, like rollup.config.mjs
    alias: {
      "js-base64": fileURLToPath(
        new URL("src/shims/js_base64.ts", import.meta.url)
      ),
      "tus-js-client": "tus-js-client/lib/browser/index.js",
      "url-parse": fileURLToPath(
        new URL("src/shims/url_parse.ts", import.meta.url)
      )
    }
  },
  test: {
    coverage: {
      provider: "istanbul",
      reporter: ["lcov", "text"]
    },
    environment: "jsdom",
    server: {
      deps: {
        inline: ["tus-js-client"]
      }
    },
    setupFiles: ["./testSetup/vitestSetup.ts"]
  }
});
