import alias from "@rollup/plugin-alias";
import babel from "@rollup/plugin-babel";
import commonjs from "@rollup/plugin-commonjs";
import resolve from "@rollup/plugin-node-resolve";
import terser from "@rollup/plugin-terser";
import { fileURLToPath } from "node:url";

const skipCompressJs = Boolean(process.env.SKIP_COMPRESS_JS);
const includeCoverage = Boolean(process.env.COVERAGE);

const getOutputFilename = () => {
  if (includeCoverage) {
    return "file_form.coverage.js";
  } else if (skipCompressJs) {
    return "file_form.js";
  } else {
    return "file_form.min.js";
  }
};

const minimize = !skipCompressJs && !includeCoverage;
const babelConfigFile = includeCoverage
  ? "./babel.coverage.config.json"
  : "./babel.config.json";

const plugins = [
  alias({
    entries: [
      // Use the TypeScript source, so that babel-plugin-prefix-private-members can
      // rename its members; also see tsconfig.babel.json
      {
        find: "tus-js-client",
        replacement: fileURLToPath(
          new URL(
            "node_modules/tus-js-client/lib/browser/index.ts",
            import.meta.url
          )
        )
      },
      // Smaller replacements for packages that tus-js-client uses for one function
      {
        find: "js-base64",
        replacement: fileURLToPath(
          new URL("src/shims/js_base64.ts", import.meta.url)
        )
      },
      {
        find: "url-parse",
        replacement: fileURLToPath(
          new URL("src/shims/url_parse.ts", import.meta.url)
        )
      }
    ]
  }),
  resolve({ browser: true, extensions: [".js", ".ts"] }),
  commonjs(),
  babel({
    babelHelpers: "runtime",
    configFile: babelConfigFile,
    exclude: /node_modules\/(?!tus-js-client)/,
    extensions: [".js", ".ts"]
  })
];

if (minimize) {
  const terserPlugin = terser({
    mangle: {
      properties: {
        regex: /^_/
      }
    }
  });
  plugins.push(terserPlugin);
}

export default {
  input: "src/file_form.ts",
  output: {
    file: `../django_file_form/static/file_form/${getOutputFilename()}`,
    format: "iife",
    name: "file_form",
    sourcemap: true,
    strict: false
  },
  plugins
};
