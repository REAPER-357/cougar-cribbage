// npm run android:sync -> build css + cap sync + android patches (safe to re-run)
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { patchAndroid } from "./patch-android.mjs";
const run = (cmd, args) => { const r = spawnSync(cmd, args, { stdio: "inherit", shell: true }); if (r.status !== 0) process.exit(r.status || 1); };
if (!existsSync("android")) { console.error("No android/ folder yet. Run once: npm run android:add"); process.exit(1); }
run("node", ["scripts/build-css.mjs"]);
run("npx", ["cap", "sync", "android"]);
patchAndroid();
console.log("\nDONE. Open Android Studio with: npm run android:open");
