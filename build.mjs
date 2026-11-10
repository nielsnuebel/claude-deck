import { build, context } from "esbuild";

const opts = {
	entryPoints: ["src/plugin.ts"],
	outfile: "de.niels-nuebel.claudedeck.sdPlugin/bin/plugin.js",
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node20",
	sourcemap: process.argv.includes("--watch") ? "inline" : false,
	minify: !process.argv.includes("--watch"),
	external: ["bufferutil", "utf-8-validate"],
	banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
	logLevel: "info",
};

if (process.argv.includes("--watch")) await (await context(opts)).watch();
else await build(opts);
