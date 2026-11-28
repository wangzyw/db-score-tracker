const fs = require("fs");
const path = require("path");

const CACHE_DIR = path.join(__dirname, "cache");

String.prototype.fontcolor = function() { return this.toString(); };
var SS = 35;
var A = 10, B = 11, C = 12, D = 13, E = 14, F = 15;

let titletbl = {}, datatbl = {}, cstbl = {};

eval(fs.readFileSync(path.join(CACHE_DIR, "titletbl.js"), "utf-8"));
for (const k of Object.keys(titletbl)) {
  if (Array.isArray(titletbl[k]) && titletbl[k][0] === SS) {
    titletbl[k][0] = 1; // Merge substream into 1st Style / Substream
  }
}
eval(fs.readFileSync(path.join(CACHE_DIR, "datatbl.js"), "utf-8"));
eval(fs.readFileSync(path.join(CACHE_DIR, "cstbl.js"), "utf-8"));

const ac_raw = fs.readFileSync(path.join(CACHE_DIR, "actbl.js"), "utf-8");
let ac_active = {}, ac_deleted = {}, actbl_entries = {};
for (const line of ac_raw.split("\n")) {
  const trimmed = line.trim();
  const is_del = trimmed.startsWith("//");
  const clean = trimmed.replace(/^\/\//, "").trim();
  const m = clean.match(/^[\x27\x22]([^\x27\x22]+)[\x27\x22]\s*:\s*\[(.*?)\]/);
  if (m) {
    const k = m[1];
    try {
      const arr = eval("[" + m[2] + "]");
      const arr0 = (arr && arr.length > 0 && typeof arr[0] === "number") ? arr[0] : 0;
      const in_ac = !is_del && ((arr0 & 1) !== 0);
      const in_inf = !is_del && ((arr0 & 2) !== 0);
      actbl_entries[k] = {
        is_commented: is_del,
        arr: arr,
        arr0: arr0,
        in_ac: in_ac,
        in_inf: in_inf
      };
      if (in_ac) {
        ac_active[k] = arr;
      } else {
        ac_deleted[k] = arr;
      }
    } catch(e) {}
  }
}

const out = { titletbl, datatbl, actbl_entries, actbl_active: ac_active, actbl_deleted: ac_deleted, cstbl };
fs.writeFileSync(path.join(CACHE_DIR, "textage_parsed.json"), JSON.stringify(out));
console.log(`Exported textage_parsed.json: ${Object.keys(titletbl).length} titles, ${Object.keys(datatbl).length} data, ${Object.keys(ac_active).length} AC current, ${Object.keys(ac_deleted).length} non-AC, ${Object.keys(cstbl).length} CS`);
