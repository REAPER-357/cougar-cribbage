// npm run android:add -> first time only
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { patchAndroid } from "./patch-android.mjs";
const run = (cmd, args) => { const r = spawnSync(cmd, args, { stdio: "inherit", shell: true }); if (r.status !== 0) process.exit(r.status || 1); };
run("node", ["scripts/build-css.mjs"]);
if (!existsSync("android")) run("npx", ["cap", "add", "android"]);
else console.log("android/ already exists, skipping cap add");
run("npx", ["cap", "sync", "android"]);
patchAndroid();
console.log("\nDONE. Next time just use: npm run android:sync");
