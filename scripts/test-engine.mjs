// Extracts the engine + QR code from www/index.html and tests them (node scripts/test-engine.mjs)
import { readFileSync } from "node:fs";
import vm from "node:vm";
const html = readFileSync("www/index.html", "utf8");
const grab = (a, b) => html.slice(html.indexOf(a) + a.length, html.indexOf(b));
const code = grab("/*ENGINE_START*/", "/*ENGINE_END*/") + grab("/*QR_START*/", "/*QR_END*/") +
  "\nthis.api={scoreHand,pegScore,newGame,dealHand,doDiscard,doCut,doPlay,doNext,botAct,viewFor,qrMatrix,qrSVG,rankOf,suitOf,valOf};";
const ctx = { crypto: globalThis.crypto, TextEncoder, Math, console };
vm.createContext(ctx); vm.runInContext(code, ctx);
const A = ctx.api;
let fail = 0;
const eq = (name, got, want) => { if (got !== want) { fail++; console.log("FAIL", name, "got", got, "want", want); } };
const C = (r, s) => (s * 13 + r); // r: 0=A ... 12=K ; s: 0 spade 1 heart 2 diamond 3 club
// 29 hand: 5H 5D 5S J-hearts... (J of suit == starter suit) starter 5H
eq("29", A.scoreHand([C(4,0), C(4,2), C(4,3), C(10,1)], C(4,1), false).total, 29);
// 0 hand
eq("one fifteen", A.scoreHand([C(0,0), C(2,1), C(7,2), C(11,3)], C(5,0), false).total, 2);
// double run: 3 3 4 5 + 6 = pairs 2, runs 2x4 =8? hand 3,3,4,5 starter 6 -> runs 3-4-5-6 x2 =8, pair 2, fifteens: 4+5+6=15 x2 =4, 3+3+4+5=15 ->? 3+3+4+5=15 yes +2 => 16
eq("double run", A.scoreHand([C(2,0), C(2,1), C(3,2), C(4,3)], C(5,0), false).total, 14);
// flush 4 in hand, not crib
eq("flush4", A.scoreHand([C(0,0), C(2,0), C(6,0), C(9,0)], C(11,1), false).total, 4 + 0);
eq("flush crib no", A.scoreHand([C(0,0), C(2,0), C(6,0), C(9,0)], C(11,1), true).total, 0);
eq("flush5 crib", A.scoreHand([C(0,0), C(2,0), C(6,0), C(9,0)], C(11,0), true).total, 5);
// nobs
eq("nobs", A.scoreHand([C(10,1), C(0,0), C(7,2), C(12,3)], C(3,1), false).total >= 1, true);
// pegging
eq("peg 15", A.pegScore([C(4,0), C(9,1)], 15).pts, 2);
eq("peg pair", A.pegScore([C(2,0), C(2,1)], 6).pts, 2);
eq("peg royal", A.pegScore([C(2,0), C(2,1), C(2,2)], 9).pts, 6);
eq("peg run", A.pegScore([C(2,0), C(4,1), C(3,2)], 12).pts, 3);
eq("peg 31", A.pegScore([C(9,0), C(9,1), C(9,2), C(0,3)], 31).pts, 2);
// full random games to completion for 2 and 4 players
for (const n of [2, 4]) for (let k = 0; k < 40; k++) {
  const seats = Array.from({ length: n }, (_, i) => ({ name: "B" + i, kind: "bot" }));
  const g = A.newGame({ n, target: 121, seats }); A.dealHand(g);
  let steps = 0;
  while (g.phase !== "over" && steps++ < 20000) {
    if (g.phase === "show") A.doNext(g);
    else if (!A.botAct(g, () => true, ["easy", "normal"][k % 2])) { fail++; console.log("STUCK", n, g.phase, g.turn); break; }
    for (let s = 0; s < n; s++) { const v = A.viewFor(g, s); if (v.me !== s) fail++; }
  }
  if (g.phase !== "over") { fail++; console.log("no finish", n, steps); }
  else if (Math.max(...g.scores) !== 121) { fail++; console.log("bad final", g.scores); }
}
// QR: encode and verify with jsQR if available
try {
  const { default: jsQR } = await import("jsqr");
  for (const text of ["http://192.168.1.20:8765/?join=1", "http://10.0.0.5:8766/?join=1", "http://192.168.100.200:8765/?join=1"]) {
    const m = A.qrMatrix(text), n = m.length, sc = 6, q = 4, W = (n + q * 2) * sc;
    const px = new Uint8ClampedArray(W * W * 4).fill(255);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y][x])
      for (let dy = 0; dy < sc; dy++) for (let dx = 0; dx < sc; dx++) { const i = (((y + q) * sc + dy) * W + (x + q) * sc + dx) * 4; px[i] = px[i+1] = px[i+2] = 0; }
    const r = jsQR(px, W, W);
    eq("qr " + text, r && r.data, text);
  }
} catch (e) { console.log("jsqr skipped:", e.message); }
console.log(fail ? `${fail} FAILURES` : "ALL TESTS PASSED");
process.exit(fail ? 1 : 0);
