const path = require("path");
const esbuild = require("esbuild");

const backendRoot = path.resolve(__dirname, "..");
const publicRoot = path.resolve(backendRoot, "..", "public");

esbuild
  .build({
    absWorkingDir: backendRoot,
    entryPoints: [path.join(publicRoot, "notespage.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile: path.join(publicRoot, "vendor", "notespage.js"),
    nodePaths: [path.join(backendRoot, "node_modules")],
    loader: { ".css": "css" },
    banner: {
      js: "/* Generated from public/notespage.js. Run npm run build:editor in Backend after editing it. */",
    },
    logLevel: "info",
  })
  .catch(() => process.exit(1));
