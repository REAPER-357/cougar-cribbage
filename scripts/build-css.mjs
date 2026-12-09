// Compiles Tailwind to www/css/app.css (no CDN).
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
mkdirSync("www/css", { recursive: true });
const r = spawnSync("npx", ["tailwindcss", "-i", "src/input.css", "-o", "www/css/app.css", "--minify"], { stdio: "inherit", shell: true });
if (r.status !== 0) { console.error("Tailwind build failed"); process.exit(r.status || 1); }
console.log("OK  www/css/app.css built");
