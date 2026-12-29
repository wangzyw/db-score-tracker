"""
End-to-end unit tests for browser-local photo/screenshot recognition
(server/static/app.js + server/static/local-recognition.js) using headless Chromium.

Covers:
  - Upload page no longer displays the 4 sample quick-load buttons
  - 4 original real cabinet phone photos (moved out of the upload UI into tests):
      sample_kurenai.jpg  (九十九ノ恋結ビ, DBM 右M, A-SCR, A-CLEAR -> E-CLEAR)
      sample_harmony.jpg  (Harmony and Lovely, DBM 右M, no A-SCR, E-CLEAR)
      sample_android.jpg  (And-RoiD, DBM 右M, A-SCR, true H-CLEAR)
      sample_result.jpg   (BRAVE OUT, DBR, A-SCR, A-CLEAR -> E-CLEAR)
  - 1P 16:9 screenshots (CLEAR + FAILED dark-red checkerboard background)
  - 2P 720p stream screenshots (umlaut Flämingo, heart FERMI♡PARADOX)
  - Non-Battle Normal DP rejection (Level One)
"""

import hashlib
import json
from pathlib import Path
import http.server
import os
import socketserver
import threading
import unittest
import zipfile

from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
STATIC_DIR = os.path.join(REPO_ROOT, "server", "static")
FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")
PRIVATE_FIXTURES = Path(REPO_ROOT) / "scratch" / "ocr-regression"
PRIVATE_EXPECTATIONS = Path(__file__).with_name("web_ocr_private_cases.json")


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


class _TestStaticServer:
    def __init__(self):
        self._httpd = None
        self._thread = None
        self.port = None

    def start(self):
        class Router(_QuietHandler):
            def translate_path(self, path):
                clean = path.split("?", 1)[0]
                if clean.startswith("/private-ocr-fixtures/"):
                    return str(PRIVATE_FIXTURES / os.path.basename(clean))
                if clean.startswith("/fixtures/"):
                    return os.path.join(FIXTURES_DIR, clean[len("/fixtures/"):])
                if clean.startswith("/static/"):
                    return os.path.join(STATIC_DIR, clean[len("/static/"):])
                if clean == "/" or clean == "/index.html":
                    return os.path.join(STATIC_DIR, "index.html")
                return os.path.join(STATIC_DIR, clean.lstrip("/"))

        self._httpd = socketserver.TCPServer(("127.0.0.1", 0), Router)
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()

    def stop(self):
        if self._httpd:
            self._httpd.shutdown()
            self._httpd.server_close()


class TestWebLocalRecognition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = _TestStaticServer()
        cls.server.start()
        cls.pw = sync_playwright().start()
        engine = os.environ.get("IIDX_OCR_BROWSER", "chromium")
        if engine not in {"chromium", "firefox", "webkit"}:
            raise ValueError(f"Unsupported IIDX_OCR_BROWSER: {engine!r}")
        cls.browser = getattr(cls.pw, engine).launch(headless=True)
        cls.page = cls.browser.new_page()

        def handle_api(route):
            url = route.request.url
            if "/api/auth/me" in url:
                route.fulfill(status=200, content_type="application/json", body='{"logged_in": false}')
            else:
                route.fulfill(status=200, content_type="application/json", body='{}')

        cls.page.route("**/api/**", handle_api)
        cls.page.goto(f"http://127.0.0.1:{cls.server.port}/", wait_until="domcontentloaded")
        cls.page.wait_for_function(
            "() => typeof window.recognizeIIDXLocally === 'function' && typeof analyzeGaugeAndMaskCanvas === 'function'",
            timeout=20000,
        )

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.stop()

    def setUp(self):
        # Each test owns its mocked submissions; reload persistence is asserted
        # within the dedup test using the same tab and origin.
        self.page.evaluate("""() => {
            for (const key of Object.keys(sessionStorage))
                if(key.startsWith("iidx-photo-submission-v1:"))sessionStorage.removeItem(key);
        }""")

    def _recognize(self, filename: str) -> dict:
        return self.page.evaluate(
            """async (fname) => {
                const resp = await fetch(`/fixtures/${fname}`);
                if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${fname}`);
                const blob = await resp.blob();
                const file = new File([blob], fname, { type: 'image/jpeg' });
                const bmp = await createImageBitmap(blob);
                const canvas = document.createElement('canvas');
                canvas.width = bmp.width;
                canvas.height = bmp.height;
                canvas.getContext('2d').drawImage(bmp, 0, 0);
                const gauge = analyzeGaugeAndMaskCanvas(canvas);
                const rec = await window.recognizeIIDXLocally(file);
                return { gauge, rec };
            }""",
            filename,
        )

    def test_private_phone_upload_goldens(self):
        cases = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))
        for filename, case in cases.items():
            with self.subTest(fixture=filename):
                path = PRIVATE_FIXTURES / filename
                self.assertTrue(path.is_file(), f"Required private fixture missing: {path}")
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), case["sha256"])
                if "player_side" in case:
                    rec, debug = self._private_rec_with_debug(filename)
                    with self.subTest(check="player side"):
                        self.assertEqual(
                            (rec.get("client_gauge") or {}).get("player_side"),
                            case["player_side"], filename)
                    if case.get("requires_left_clipped_option_anchor"):
                        with self.subTest(check="left-clipped orange option anchor"):
                            self._assert_left_clipped_option_anchor(rec, debug, filename)
                    if case.get("requires_independent_right_option_anchor"):
                        with self.subTest(check="independent right USE OPTION"):
                            self.assertTrue((rec.get("client_gauge") or {}).get("independentOptionAnchor"), filename)
                            self.assertIsNotNone(debug, filename)
                            self.assertTrue((debug.get("independentRightTrace") or {}).get("verified"), filename)
                            regions = {r["name"]: r for r in debug["regions"]}
                            label = regions["独立橙色 USE OPTION 标签"]
                            self.assertGreater(label["x"], debug["width"] * 0.48, filename)
                            self.assertGreaterEqual(min(x for x, _ in regions["USE OPTION · 标签右侧文字"]["points"]),
                                                    label["x"] + label["w"] - 2, filename)
                    if "gauge_percent_range" in case:
                        with self.subTest(check="independent gauge branch and percentage"):
                            self.assertIsNotNone(debug, filename)
                            probe = debug.get("lampProbe") or {}
                            self.assertEqual(probe.get("curvePanel"), case["gauge_curve_panel"], filename)
                            self.assertTrue(probe.get("sourceEnd"), filename)
                            percent = probe.get("exactGaugePct")
                            self.assertIsInstance(percent, (int, float), filename)
                            lo, hi = case["gauge_percent_range"]
                            self.assertTrue(lo <= percent <= hi, f"{filename}: actual gauge percent {percent}")
                else:
                    rec = self.page.evaluate(
                        """async filename => {
                          const res = await fetch('/private-ocr-fixtures/' + encodeURIComponent(filename));
                          if (!res.ok) throw new Error('Private fixture ' + res.status);
                          const photo = new File([await res.blob()], filename, {type: filename.endsWith('.png') ? 'image/png' : 'image/jpeg'});
                          return recognizeIIDXLocally(await compressImageForUpload(photo, 1440, 0.85));
                        }""", filename)
                with self.subTest(check="recognized result"):
                    self.assertEqual(
                        {key: rec.get(key) for key in case["expected"]},
                        case["expected"], filename)

    def _assert_left_clipped_option_anchor(self, rec, debug, filename):
        self.assertTrue((rec.get("client_gauge") or {}).get("option_anchor"),
                        f"{filename}: the left-clipped USE OPTION label must anchor recognition")
        self.assertIsNotNone(debug, filename)
        regions = {r["name"]: r for r in debug["regions"]}
        label = regions.get("独立橙色 USE OPTION 标签")
        text = regions.get("USE OPTION · 标签右侧文字")
        self.assertIsNotNone(label, filename)
        self.assertIsNotNone(text, filename)
        self.assertLessEqual(label["x"], debug["width"] * 0.02, filename)
        self.assertGreaterEqual(min(x for x, _ in text["points"]),
                                label["x"] + label["w"] - 2, filename)

    def _private_rec_with_debug(self, filename, obscure_rim=False, jpeg_variant=None):
        return self.page.evaluate(
            """async ([name, obscure, jpegVariant]) => {
              const res = await fetch('/private-ocr-fixtures/' + encodeURIComponent(name));
              if (!res.ok) throw new Error('Private fixture ' + res.status);
              let blob = await res.blob();
              if (obscure) {
                const img = await createImageBitmap(blob);
                const c = document.createElement('canvas');
                c.width = img.width; c.height = img.height;
                const ctx = c.getContext('2d');
                ctx.drawImage(img, 0, 0);
                ctx.fillStyle = '#223644';
                ctx.fillRect(300, 30, 34, 145);
                blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
              }
              if (jpegVariant) {
                const [targetWidth, quality] = jpegVariant;
                const i = await createImageBitmap(blob);
                const c = document.createElement('canvas');
                c.width = targetWidth;
                c.height = Math.round(i.height * targetWidth / i.width);
                c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
                i.close?.();
                blob = await new Promise(resolve => c.toBlob(resolve, 'image/jpeg', quality));
                if (!blob) throw Error('Fixture JPEG compression failed');
              }
              const file = new File([blob], name, {type: blob.type});
              let debug;
              const rec = await recognizeIIDXLocally(
                await compressImageForUpload(file, 1440, 0.85), null, data => debug = data);
              return [rec, debug];
            }""", [filename, obscure_rim, jpeg_variant])

    def _assert_right_timing_geometry(self, debug):
        self.assertEqual(debug.get("timingGeometry", {}).get("source"), "measured colored bars")
        geo = debug.get("smallRightGeometry", {})
        self.assertTrue(geo.get("verified"))
        counts = geo.get("crops")
        self.assertIsInstance(counts, list)
        self.assertEqual(len(counts), 3)
        # The measured primary crop counts once per counter. Only a genuinely
        # ambiguous primary may trigger the two bounded agreeing retries.
        self.assertTrue(all(n in (1, 3) for n in counts), counts)
        return counts

    def test_anchored_assist_photo_does_not_infer_failed_from_red_background(self):
        result = self.page.evaluate("""
          async () => {
            const canvas=document.createElement("canvas");
            canvas.width=300;canvas.height=100;
            const ctx=canvas.getContext("2d");
            ctx.fillStyle="#be3326";ctx.fillRect(0,0,300,100);
            const gauge={has_gauge:true,player_side:"2P",is_failed:true,
                         is_hard:false,gauge_pct:90,border_80_ratio:.4};
            const lamp=await IIDXResultLamp.read({
              canvas,gauge,optionAnchor:{candidate:{side:"2P"}},recovered:null,
              hasAscr:true,clearFit:null,clrRect:{x1:0,y1:0,x2:1,y2:1},
              checkpoint:async()=>{}
            });
            return {lamp,failed:gauge.is_failed};
          }
        """)
        self.assertIsNone(result["lamp"]["displayed"])
        self.assertIsNone(result["lamp"]["trueLamp"])
        self.assertIsNone(result["failed"])
        self.assertFalse(result["lamp"]["safeToSubmit"])

    def test_tier_badge_reuses_measured_artist_row(self):
        # User-supplied export (already bearing an old, misplaced badge).
        # The underlying artist row remains visible for geometric validation.
        name="IMG_2171.jpeg"
        path=PRIVATE_FIXTURES / name
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),
                         "ac27ab5ecfc907307bace7e6e514959f97c665475a9038e3e8d2ae2cf790cd3c")
        rec,debug=self._private_rec_with_debug(name)
        self.assertTrue(rec["success"])
        self.assertEqual(rec["title"],"The Best of Both Worlds")
        self.assertEqual(rec["ex_score"],2862)
        self.assertEqual(rec["displayed_lamp"],"A-CLEAR")
        a=rec["overlay_anchor"]
        self.assertEqual(a["source"],"DP artist row")
        self.assertEqual(debug["overlayArtist"],a)
        # Visually measured artist begins around x=412, y=980 on 1536x1152.
        self.assertTrue(400 <= a["artist_x0"]*1536 <= 425)
        self.assertTrue(973 <= a["artist_y0"]*1152 <= 987)
        self.assertTrue(991 <= a["artist_y1"]*1152 <= 1008)
        self.page.route("**/api/chart-tier?*",lambda route:route.fulfill(
            status=200,content_type="application/json",body='{"dbr_tier":"RR1"}'))
        try:
            placement=self.page.evaluate("""async ({name,rec})=>{
              const response=await fetch('/private-ocr-fixtures/'+name);
              const file=new File([await response.blob()],name,{type:'image/jpeg'});
              const fn=IIDXResultGeometry.placeArtistBadge;
              let result;
              IIDXResultGeometry.placeArtistBadge=(...args)=>{
                const p=fn(...args);result={p,args};return p;
              };
              try{
                await renderTierOverlayForPhoto(file,rec);
                return {...result,shown:document.querySelector('#scanner-overlay-card').style.display==='block'};
              }finally{IIDXResultGeometry.placeArtistBadge=fn}
            }""",{"name":name,"rec":rec})
        finally:
            self.page.unroute("**/api/chart-tier?*")
        self.assertTrue(placement["shown"])
        position=placement["p"]
        _,w,h,bw,bh,font=placement["args"]
        self.assertLessEqual(position["bx"]+bw,a["artist_x0"]*w-max(8,round(font*.55)))
        self.assertAlmostEqual(position["by"]+bh/2,(a["artist_y0"]+a["artist_y1"])*h/2,delta=1)
        self.assertIsNone(self.page.evaluate("()=>IIDXResultGeometry.placeArtistBadge(null,1536,1152,93,22,16)"))

    def test_right_panel_photo_uses_sloped_option_anchor(self):
        name = "Next-stAge-2P.jpeg"
        expected = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))[name]["expected"]
        for variant in (None, (1200, .85), (1080, .85)):
            with self.subTest(variant=variant):
                rec, debug = self._private_rec_with_debug(name, jpeg_variant=variant)
                self.assertEqual({k: rec.get(k) for k in expected}, expected)
                self.assertEqual(rec["client_gauge"]["player_side"], "2P")
                self.assertTrue(rec["client_gauge"].get("option_anchor"))
                regions = {r["name"]: r for r in debug["regions"]}
                label = regions["独立橙色 USE OPTION 标签"]
                self.assertGreater(label["x"], .5 * debug["width"])
                tl, tr, br, bl = regions["USE OPTION · 标签右侧文字"]["points"]
                self.assertGreaterEqual(tl[0], label["x"] + label["w"] - 1)
                self.assertGreater(tr[0], tl[0])
                self.assertGreater(abs(tr[1] - tl[1]), 1)
                self.assertIsNotNone(debug.get("timingGeometry"))
                self.assertEqual(debug.get("chartMeasuredType"), expected["difficulty"])
                self._assert_right_timing_geometry(debug)

    def test_two_right_panel_score_rails_and_timing_resizes(self):
        cases = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))
        for name in ("IMG_2101.jpeg", "IMG_2102.jpeg"):
            expected = cases[name]["expected"]
            for variant in (None, (1200, .85), (1080, .85)):
                with self.subTest(fixture=name, variant=variant):
                    rec, debug = self._private_rec_with_debug(name, jpeg_variant=variant)
                    self.assertEqual({k: rec.get(k) for k in expected}, expected)
                    self.assertTrue(rec["client_gauge"].get("option_anchor"))
                    self.assertEqual(rec["client_gauge"]["player_side"], "2P")
                    self.assertEqual(debug["numeric"]["visualEx"], expected["ex_score"])
                    self.assertEqual(debug.get("chartMeasuredType"), expected["difficulty"])
                    self._assert_right_timing_geometry(debug)
                    if name == "IMG_2101.jpeg" or variant:
                        # WebKit may preserve the independently measured
                        # projective SCORE path where Chromium needs the rail
                        # fallback. Both must show the four real source glyphs.
                        if debug.get("scoreRails") is not None:
                            self.assertEqual(sum(r["name"].startswith("SCORE digit ")
                                                 for r in debug["regions"]), 4)
                        else:
                            self.assertEqual(debug["numeric"]["exSource"], "血条定位 · OBS 比例框")
                            self.assertEqual(sum(r["name"].startswith(f"SCORE {expected['ex_score']} digit ")
                                                 for r in debug["regions"]), 4)

    def test_small_right_panel_anisotropic_tab(self):
        name = "IMG_2108.jpeg"
        expected = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))[name]["expected"]
        for variant in (None, (1200, .85), (1080, .85)):
            with self.subTest(variant=variant):
                rec, debug = self._private_rec_with_debug(name, jpeg_variant=variant)
                self.assertEqual({k: rec.get(k) for k in expected}, expected)
                self.assertEqual(rec["client_gauge"]["player_side"], "2P")
                self.assertTrue(rec["client_gauge"].get("option_anchor"))
                rail=debug.get("longOptionRail", {})
                self.assertGreaterEqual(rail.get("coverage",0), .85)
                self.assertGreaterEqual(rail.get("bottomSupport",0), .80)
                self.assertTrue(rail.get("usedLongText"))
                self.assertIn("ASCR", "".join(ch for ch in rail["text"].upper() if ch.isalpha()))
                self.assertGreater(abs(rail["points"][1][1]-rail["points"][0][1]),2)
                self.assertEqual(debug["numeric"]["visualEx"], expected["ex_score"])
                self.assertTrue(any(q[-1] >= .77 for q in debug["tabTrace"]["verified"]))
                self.assertEqual(debug.get("chartMeasuredType"), expected["difficulty"])
                self.assertEqual(self._assert_right_timing_geometry(debug), [1, 1, 1])
                label = next(r for r in debug["regions"] if r["name"] == "独立橙色 USE OPTION 标签")
                self.assertGreater(label["x"], .5 * debug["width"])

        # The same compressed photo with just BATTLE obscured must not use
        # the valid orange tab as proof of Battle mode.
        control = self.page.evaluate("""async () => {
          const src=await(await fetch('/private-ocr-fixtures/IMG_2108.jpeg')).blob();
          const i=await createImageBitmap(src), c=document.createElement('canvas');
          c.width=1080;c.height=Math.round(i.height*c.width/i.width);
          const ctx=c.getContext('2d');ctx.drawImage(i,0,0,c.width,c.height);i.close();
          ctx.fillStyle='#22252c';ctx.fillRect(738,254,67,25);
          const jpg=await new Promise(resolve=>c.toBlob(resolve,'image/jpeg',.85));
          return recognizeIIDXLocally(await compressImageForUpload(jpg,1440,.85));
        }""")
        self.assertFalse(control.get("is_battle"))
        self.assertFalse(control.get("success"))

    def test_right_panel_cyan_score_face_resampling(self):
        # Real Shapeshifter SCORE 2568 previously became 2768 in mobile
        # WebKit. Reproduce the same independently visible wrong glyph on
        # Mac WebKit with JPEG resampling and on Chromium with half-pixel
        # interpolation. Preserve all judgment and timing counters.
        expected = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))["IMG_2108.jpeg"]["expected"]
        engine = os.environ.get("IIDX_OCR_BROWSER", "chromium")
        variants = ((1376,.85,"none",0,0),(1376,.72,"default",0,0),(1280,.85,"medium",-.5,.5)) if engine == "webkit" else ((1080,.8,"high",0,.5),(1200,.72,"default",0,0))
        for variant in variants:
            with self.subTest(variant=variant):
                rec, dbg = self.page.evaluate("""async ([width,quality,mode,dx,dy]) => {
                  const raw=await(await fetch('/private-ocr-fixtures/IMG_2108.jpeg')).blob();
                  const i=await createImageBitmap(raw), c=document.createElement('canvas');
                  c.width=width; c.height=Math.round(width*i.height/i.width);
                  const ctx=c.getContext('2d');
                  if(mode==='none')ctx.imageSmoothingEnabled=false;
                  else if(mode!=='default')ctx.imageSmoothingQuality=mode;
                  ctx.drawImage(i,dx,dy,c.width,c.height);i.close?.();
                  const blob=await new Promise(resolve=>c.toBlob(resolve,'image/jpeg',quality));
                  let debug;const data=await recognizeIIDXLocally(blob,null,d=>debug=d);return [data,debug];
                }""", variant)
                self.assertEqual({k:rec.get(k) for k in expected},expected)
                self.assertEqual(dbg["numeric"]["visualEx"],2568)
                self.assertTrue(dbg.get("scoreRails"))
                self.assertIn(dbg.get("scoreMaskMode"), ("corroborated complete cyan SCORE face","measured cyan SCORE glyph row","independent SCORE color consensus"))
                self._assert_right_timing_geometry(dbg)

    def test_failed_right_panel_judgment_rows_do_not_recalculate(self):
        name = "IMG_2109.jpeg"
        expected = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))[name]["expected"]
        for variant in (None, (1200, .85), (1080, .85)):
            with self.subTest(variant=variant):
                rec, debug = self._private_rec_with_debug(name, jpeg_variant=variant)
                self.assertEqual({k: rec.get(k) for k in expected}, expected)
                self.assertTrue(rec["client_gauge"].get("option_anchor"))
                rail=debug.get("longOptionRail", {})
                self.assertGreaterEqual(rail.get("coverage",0), .85)
                self.assertGreaterEqual(rail.get("bottomSupport",0), .80)
                self.assertTrue(rail.get("usedLongText"))
                self.assertIn("ASCR", "".join(ch for ch in rail["text"].upper() if ch.isalpha()))
                self.assertGreater(abs(rail["points"][1][1]-rail["points"][0][1]),2)
                self.assertEqual(debug["numeric"]["visualEx"], 3070)
                self.assertEqual(debug["chartMeasuredType"], "LEGGENDARIA")
                self.assertEqual(self._assert_right_timing_geometry(debug), [1, 1, 1])
                colored = debug.get("coloredJudgeGeometry") or {}
                if colored.get("verified"):
                    self.assertEqual(colored.get("values"), [1280,510,222,74,151])
                    self.assertTrue(all(points and len(points) == 4 for points in colored["points"]))
                    self.assertTrue(all(1 <= n <= 4 for n in colored["crops"]))
                else:
                    self.assertTrue(all(any(r and r[0] == v for r in p)
                        for p, v in zip(debug["judgeGeometry"]["phaseReads"], (1280,510,222,74,151))))
                names = {r["name"] for r in debug["regions"]}
                self.assertTrue({"2P title","2P artist","2P difficulty","BAD · 74","POOR · 151",
                                 "FAST · 321","SLOW · 411","COMBO BREAK · 173"}.issubset(names))
        # Damage the printed EX glyphs without changing other fields. Never
        # replace an unreadable number with one derived from the judgments.
        control = self.page.evaluate("""async () => {
          const src=await(await fetch('/private-ocr-fixtures/IMG_2109.jpeg')).blob();
          const i=await createImageBitmap(src), c=document.createElement('canvas');
          c.width=1440;c.height=1080;const ctx=c.getContext('2d');
          ctx.drawImage(i,0,0,c.width,c.height);i.close();
          ctx.fillStyle='#282630';ctx.fillRect(1137,600,133,32);
          const jpg=await new Promise(resolve=>c.toBlob(resolve,'image/jpeg',.85));
          return recognizeIIDXLocally(await compressImageForUpload(jpg,1440,.85));
        }""")
        self.assertFalse(control.get("success"))
        self.assertFalse(control.get("checksum_passed"))
        self.assertNotEqual(control.get("ex_score"), 3070)

    def test_existing_right_panel_private_photo_resizes(self):
        cases = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))
        for name in ("IMG_2036.jpeg", "IMG_2037.jpeg", "IMG_2039.jpeg"):
            expected = cases[name]["expected"]
            for variant in (None, (1200, .85), (1080, .85)):
                with self.subTest(fixture=name, variant=variant):
                    rec, debug = self._private_rec_with_debug(name, jpeg_variant=variant)
                    self.assertEqual({k: rec.get(k) for k in expected}, expected)
                    self.assertEqual(rec["client_gauge"]["player_side"], "2P")
                    self.assertEqual(debug["numeric"]["visualEx"], expected["ex_score"])
                    self.assertEqual(debug.get("chartMeasuredType"), expected["difficulty"])
                    self._assert_right_timing_geometry(debug)

    def test_right_panel_single_upload_and_no_battle_control(self):
        # Exercise the real single-file entry point; this server mocks all /api
        # routes. No score is submitted and the physical phone is not simulated.
        rec = self.page.evaluate("""async () => {
          const photo=await (await fetch('/private-ocr-fixtures/Next-stAge-2P.jpeg')).blob();
          await handleImageUpload(new File([photo],"2P-original.jpeg",{type:"image/jpeg"}));
          return currentRecognizedData;
        }""")
        self.assertTrue(rec["success"])
        self.assertEqual((rec["battle_type"], rec["fast"], rec["slow"]), ("DBR", 161, 258))
        control = self.page.evaluate("""async () => {
          const src=await(await fetch('/private-ocr-fixtures/Next-stAge-2P.jpeg')).blob();
          const i=await createImageBitmap(src), c=document.createElement('canvas');
          c.width=i.width;c.height=i.height;
          const ctx=c.getContext('2d');ctx.drawImage(i,0,0);i.close();
          // Obscure just the printed word BATTLE. Keep the orange USE OPTION
          // tab, RAN/RAN, A-SCR and both gauge and score panels visible.
          ctx.fillStyle='#282630';ctx.fillRect(c.width*.711,c.height*.365,c.width*.072,c.height*.025);
          const png=await new Promise(resolve=>c.toBlob(resolve,'image/png'));
          return recognizeIIDXLocally(await compressImageForUpload(png,1440,.85));
        }""")
        self.assertFalse(control.get("is_battle"))
        self.assertFalse(control.get("success"))

    def test_gauge_lamps_desktop_and_phone_variants(self):
        # Actual browser JPEG preprocessing, not stored or edited numeric results.
        # These three photos bracket both sides of the independent 79% rule.
        matrix = (
            ("Go-Beyond-1P-Assist-Lamp.jpg", 1280, None, "A-CLEAR", (71, 75)),
            ("Go-Beyond-1P-Assist-Lamp.jpg", 390, (1200, .85), "A-CLEAR", (71, 75)),
            ("Go-Beyond-1P-Assist-Lamp.jpg", 390, (1080, .85), "A-CLEAR", (71, 75)),
            ("Go-Beyond-1P-Assist-Lamp.jpg", 390, (1280, .70), "A-CLEAR", (71, 75)),
            ("Go-Ahead-Web-Result-Crop.png", 390, None, "E-CLEAR", None),
            ("NPC-World-1P.jpg", 390, None, "A-CLEAR", None),
            ("I-1P.jpg", 390, None, "FAILED", None),
        )
        goldens = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))
        old_viewport = self.page.viewport_size
        try:
            for filename, viewport, variant, lamp, percent_bounds in matrix:
                with self.subTest(fixture=filename, viewport=viewport, input_variant=variant):
                    self.page.set_viewport_size({"width": viewport, "height": 844 if viewport == 390 else 960})
                    spec = goldens[filename]
                    self.assertEqual(hashlib.sha256((PRIVATE_FIXTURES / filename).read_bytes()).hexdigest(), spec["sha256"])
                    fields, debug = self._private_rec_with_debug(filename, jpeg_variant=variant)
                    self.assertEqual({k: fields.get(k) for k in spec["expected"]}, spec["expected"])
                    self.assertEqual(fields.get("true_lamp"), lamp)
                    if variant:
                        self.assertEqual(debug["width"], variant[0])
                    if percent_bounds:
                        self.assertEqual(debug["lampProbe"]["curvePanel"], "ASSIST")
                        self.assertTrue(debug["lampProbe"]["sourceEnd"])
                        self.assertLessEqual(percent_bounds[0], debug["lampProbe"]["exactGaugePct"])
                        self.assertLessEqual(debug["lampProbe"]["exactGaugePct"], percent_bounds[1])
        finally:
            self.page.set_viewport_size(old_viewport)

    def test_single_glyph_title_uses_artist_and_safe_corroboration(self):
        goldens = json.loads(PRIVATE_EXPECTATIONS.read_text(encoding="utf-8"))
        name = "I-1P.jpg"
        case = goldens[name]
        self.assertEqual(hashlib.sha256((PRIVATE_FIXTURES / name).read_bytes()).hexdigest(), case["sha256"])
        for variant in ((1440,.85),(1200,.85),(1080,.85),(1280,.62)):
            with self.subTest(variant=variant):
                fields, debug = self._private_rec_with_debug(name, jpeg_variant=variant)
                self.assertEqual({key:fields.get(key) for key in case["expected"]},case["expected"])
                proof=debug.get("shortTitleProof") or {}
                self.assertEqual(proof.get("difficulty"),"HYPER")
                self.assertEqual([r["song_key"] for r in proof["candidates"]],["i_chroma"])
                self.assertGreaterEqual(proof.get("artistMatched",0),1)
                self.assertTrue(proof["titleGlyph"]["evidence"])
        fields,_=self._private_rec_with_debug(name,jpeg_variant=(960,.78))
        self.assertFalse(fields.get("success"),"An unverified option/result anchor cannot be guessed")
        self.page.evaluate("""() => {
          const geo=window.IIDXChartGeometry;
          window.restoreShortTitleArtistTest=geo.locate;
          geo.locate=(...args)=>{
            const fit=window.restoreShortTitleArtistTest(...args);
            const c=fit?.crops?.artist?.canvas;
            if(c){
              const ctx=c.getContext('2d');ctx.resetTransform();ctx.fillStyle='#171627';
              ctx.fillRect(0,0,c.width,c.height);
            }
            return fit;
          };
        }""")
        try:
            r,d=self._private_rec_with_debug(name,jpeg_variant=(1200,.85))
            self.assertEqual(r.get("ex_score"),2710)
            self.assertFalse(r.get("success"),"Matching NOTES and a thin stroke without separate artist evidence are not enough")
            proof=d.get("shortTitleProof") or {}
            self.assertEqual(proof.get("notesRead"),[2382])
            self.assertEqual(proof.get("candidates"),[])
            self.assertNotEqual(r.get("song_key"),"_candykd")
        finally:
            self.page.evaluate("() => {window.IIDXChartGeometry.locate=window.restoreShortTitleArtistTest; delete window.restoreShortTitleArtistTest;}")

    def test_reviewed_phone_resizes_preserve_fields_and_submission_gates(self):
        fixtures=json.loads(Path(__file__).with_name("web_ocr_resize_cases.json").read_text())
        for filename,case in fixtures.items():
            path=PRIVATE_FIXTURES/filename
            self.assertTrue(path.is_file(),f"Required private fixture missing: {path}")
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),case["sha256"])
            for width in case["widths"]:
                with self.subTest(fixture=filename,width=width):
                    result=self.page.evaluate("""async ([name,width])=>{
                      const src=await(await fetch('/private-ocr-fixtures/'+encodeURIComponent(name))).blob();
                      let jpeg=src;
                      if(width){
                        const bitmap=await createImageBitmap(src), c=document.createElement("canvas");
                        c.width=width;c.height=Math.round(bitmap.height*width/bitmap.width);
                        c.getContext("2d").drawImage(bitmap,0,0,c.width,c.height);bitmap.close();
                        jpeg=await new Promise(fn=>c.toBlob(fn,"image/jpeg",.85));c.width=c.height=0;
                      }
                      return recognizeIIDXLocally(await compressImageForUpload(new File([jpeg],name,{type:"image/jpeg"}),1440,.85));
                    }""",[filename,width])
                    self.assertEqual({k:result.get(k) for k in case["expected"]},case["expected"])

    def test_obs_dock_and_upload_share_ocr_scripts(self):
        dock = self.browser.new_page()
        self.addCleanup(dock.close)
        dock.route("**/api/**", lambda route: route.fulfill(json={"logged_in": False}))
        dock.goto(f"http://127.0.0.1:{self.server.port}/obs-dock.html", wait_until="domcontentloaded")

        def shared_scripts(page):
            return page.evaluate(r"""() => Array.from(document.scripts, s => s.src)
                .filter(src => /\/(lamp-rules|result-[a-z]+|battle-option|local-recognition)\.js/.test(src))""")

        self.assertEqual(shared_scripts(dock), shared_scripts(self.page))
        for page in (dock, self.page):
            self.assertEqual(page.evaluate("""() => IIDXLampRules.resolveTrueLamp({
                isFailed: false, displayedLamp: "A-CLEAR", resultPanel: "ASSIST", assistGaugePct: 79
            })"""), "E-CLEAR")
            self.assertTrue(page.evaluate("""() => typeof recognizeIIDXLocally === "function"
                && typeof analyzeGaugeAndMaskCanvas === "function" """))

    def test_photo_orientation_is_measured_before_gauge(self):
        names = ("YT42-Turn-A-2P-Right-Clip.jpeg", "YT42-Fallen-Leaves-2P-Right-Clip.jpeg")
        for name in names:
            with self.subTest(name=name):
                result = self.page.evaluate("""async(name)=>{
                  const original = window.analyzeGaugeAndMaskCanvas, calls = [];
                  window.analyzeGaugeAndMaskCanvas = (canvas,side) => {
                    calls.push(side || null); return original(canvas,side);
                  };
                  try {
                    const blob = await (await fetch('/private-ocr-fixtures/'+encodeURIComponent(name))).blob();
                    const image = await compressImageForUpload(new File([blob],name,{type:'image/jpeg'}),1440,.85);
                    const steps=[];let debug;
                    const rec=await recognizeIIDXLocally(image,(_,label)=>{if(label)steps.push(label)},d=>debug=d);
                    return {rec,steps,calls,probe:debug.orientationProbe};
                  } finally { window.analyzeGaugeAndMaskCanvas=original; }
                }""", name)
                self.assertTrue(result["rec"]["success"])
                self.assertEqual(result["probe"]["side"], "2P")
                self.assertEqual(result["calls"][0], "2P")
                self.assertLess(result["steps"].index("匹配橙色 USE OPTION 标记"),
                                result["steps"].index("测量血条边框"))

    def test_gaia_webkit_timing_uses_shared_digit_matcher(self):
        # At WebKit 1080px the original measured FAST row's native masks
        # disagree between 454 and 494. The old second frame search reported
        # 494. Resample only the same measured source crop with the common
        # timing glyph matcher used by the 2P affine path.
        name = "GAIA-Photo-Variants.jpg"
        expected = json.loads(Path(__file__).with_name("web_ocr_resize_cases.json").read_text())[name]["expected"]
        rec, debug = self._private_rec_with_debug(name, jpeg_variant=(1080,.85))
        self.assertEqual({k:rec.get(k) for k in expected},expected)
        self.assertEqual(rec["client_gauge"]["player_side"], "1P")
        self.assertEqual((rec["fast"],rec["slow"],rec["combo_break"]), (454,635,118))
        fix = debug.get("sharedTimingGlyphs", {}).get("FAST")
        if os.environ.get("IIDX_OCR_BROWSER") == "webkit":
            self.assertIsNotNone(fix)
            self.assertEqual(fix["accepted"],454)
            self.assertIn(fix["crops"], (0,1))
            self.assertEqual(fix["points"],debug["timingGeometry"]["fast"])
            self.assertGreaterEqual(sum(v["value"]==454 for v in fix["native"]),2)
            self.assertGreaterEqual(sum(v["value"]==454 for v in (fix.get("fixed") or fix["scaled"])),3)
            if fix.get("fixed"):
                self.assertEqual(fix["crops"],0)
                self.assertTrue(all(len({b["ch"] for b in v["normalized"]}) == 1 for v in fix["fixed"] if v["value"] == 454))

    def test_photo_batch_recovers_from_stalled_worker_and_uncertain_save(self):
        self.page.evaluate('switchTab("tab-scanner")')
        self.page.clock.install()
        posts = []
        pending_scores = []

        def mock_scores(route):
            if route.request.method == "POST":
                post = route.request.post_data_json
                posts.append(post)
                if post["song_key"] == "hypecore":
                    pending_scores.append(route)
                    return
                route.fulfill(status=200, json={"success": True, "score_id": len(posts)})
            else:
                route.fulfill(status=200, json={"scores": []})

        self.page.route("**/api/scores", mock_scores)
        self.page.evaluate(
            """async () => {
              window.batchProbes={workerCreates:0,workerTerminates:0,blocked:false,scanCount:0};
              const p=window.batchProbes, create=window.Tesseract.createWorker;
              window.Tesseract.createWorker=async (...args)=>{
                p.workerCreates++;
                const w=await create(...args);
                const read=w.recognize, terminate=w.terminate;
                w.recognize=(...args)=>{
                  if(p.scanCount===2){p.blocked=true;return new Promise(()=>{});}
                  return read(...args);
                };
                w.terminate=(...args)=>{p.workerTerminates++;return terminate(...args);};
                return w;
              };
              const read=window.recognizeIIDXLocally;
              window.recognizeIIDXLocally=(...args)=>{p.scanCount++;return read(...args);};
              const blob=async name=>{
                const response=await fetch('/private-ocr-fixtures/'+encodeURIComponent(name));
                if(!response.ok)throw Error(name);
                return await response.blob();
              };
              const [go,npc,hype,i]=await Promise.all([
                blob('Go-Beyond-1P-Assist-Lamp.jpg'),blob('NPC-World-1P.jpg'),
                blob('Hype-The-Core-1P.jpg'),blob('I-1P.jpg')
              ]);
              const f=(b,n)=>new File([b],n,{type:b.type||'image/jpeg'});
              window.runPhotoBatch=handleBatchImageUpload([
                f(go,'01-go.jpg'),f(npc,'02-stalled.jpg'),f(go,'03-duplicate.jpg'),
                new File([new Uint8Array([137,80,78,71,13,10,26,10,0,0])],'04-invalid.png',{type:'image/png'}),
                f(hype,'05-unknown.jpg'),f(i,'06-later.jpg')
              ]);
            }"""
        )
        try:
            self.page.wait_for_function("window.batchProbes.blocked", timeout=45000)
            self.assertEqual([p["song_key"] for p in posts], ["gobeyond"])
            self.assertIn("第 2 张", self.page.locator("#scanner-batch-summary").inner_text())
            self.page.clock.fast_forward(76_000)
            self.page.wait_for_function("document.querySelector('#scanner-batch-summary').textContent.includes('等待保存回执') && document.querySelector('#scanner-batch-summary').textContent.includes('第 5 张')",timeout=45000)
            self.assertTrue(self.page.locator("#batch-skip-photo").is_disabled())
            self.page.clock.fast_forward(22_000)
            self.page.evaluate("window.runPhotoBatch")
            stats = self.page.evaluate("window.batchProbes")
            self.assertGreaterEqual(stats["workerCreates"], 2)
            self.assertGreaterEqual(stats["workerTerminates"], 1)
            self.assertEqual([p["song_key"] for p in posts], ["gobeyond", "hypecore", "i_chroma"])
            cards = self.page.locator("#scanner-batch-list > .result-card")
            self.assertEqual(cards.count(), 6)
            self.assertEqual(cards.evaluate_all("xs=>xs.map(x=>x.dataset.batchPhotoIndex)"), list("123456"))
            self.assertIn("A-CLEAR", cards.nth(0).inner_text())
            self.assertIn("超时", cards.nth(1).inner_text())
            self.assertIn("重复照片", cards.nth(2).inner_text())
            self.assertIn("无法解码", cards.nth(3).inner_text())
            self.assertIn("保存结果未知", cards.nth(4).inner_text())
            self.assertIn("FAILED", cards.nth(5).inner_text())
            self.assertEqual(cards.nth(4).get_by_role("button", name="核对后重试此图").count(),1)
            self.assertNotIn("重复照片",cards.nth(4).inner_text())
            self.assertIn("处理 6 / 6 张", self.page.locator("#scanner-batch-summary").inner_text())
            self.assertIn("成功存入 2 首", self.page.locator("#scanner-batch-summary").inner_text())
        finally:
            for route in pending_scores:
                try:
                    route.abort()
                except Exception:
                    pass
            self.page.unroute("**/api/scores",mock_scores)
            self.page.reload(wait_until="domcontentloaded")

    def test_batch_tier_export_downloads_only_classified_matching_mode(self):
        self.page.reload(wait_until="domcontentloaded")
        posts=[]
        def scores(route):
            if route.request.method=="POST":
                posts.append(route.request.post_data_json)
                return route.fulfill(json={"success":True,"score_id":9})
            return route.fulfill(json={})
        def tiers(route):
            from urllib.parse import urlparse,parse_qs
            song=parse_qs(urlparse(route.request.url).query)["song_key"][0]
            tier={
                "classified1":{"dbr_tier":"RR1","dbm_label":None},
                "classified2":{"dbr_tier":None,"dbm_label":"10DBM ①"},
                "unclassified1":{"dbr_tier":None,"dbm_label":"10DBM ②"},
                "unclassified2":{"dbr_tier":"RR2","dbm_label":None},
                "unplaced":{"dbr_tier":"RR1","dbm_label":None},
            }[song]
            return route.fulfill(json=tier)
        self.page.route("**/api/scores",scores)
        self.page.route("**/api/chart-tier?*",tiers)
        try:
            self.page.evaluate("""async()=>{
                switchTab("tab-scanner");
                window.prepareIIDXPhotoRecognition=async()=>{};
                window.compressImageForUpload=async file=>file;
                const names=["classified1","classified2","unclassified1","unclassified2","unplaced"];
                window.recognizeIIDXLocally=async f=>{
                  const song=f.name.split(".")[0];
                  const index=names.indexOf(song),mode=index===1||index===3?"DBM":"DBR";
                  return {success:true,is_battle:true,song_key:song,title:"Same title",artist:"Artist",
                    difficulty:"ANOTHER",battle_type:mode,ex_score:1300,
                    overlay_anchor:song==="unplaced"?null:{artist_x0:.62,artist_x1:.8,artist_y0:.81,artist_y1:.85}};
                };
                const files=[];
                for(const [index,name] of names.entries()){
                  const c=document.createElement("canvas");c.width=640;c.height=480;
                  const x=c.getContext("2d");x.fillStyle=`rgb(${20+index*20},70,100)`;x.fillRect(0,0,640,480);
                  const b=await new Promise(resolve=>c.toBlob(resolve,"image/png"));
                  files.push(new File([b],name+".png",{type:"image/png"}));
                }
                await handleBatchImageUpload(files);
            }""")
            self.assertEqual(len(posts),5)
            button=self.page.locator("#btn-batch-tier-overlays")
            self.assertTrue(button.is_visible())
            self.page.evaluate("""()=>Object.defineProperty(navigator,"canShare",{configurable:true,value:()=>false})""")
            with self.page.expect_download(timeout=30000) as info:
                button.click()
            path=info.value.path()
            with zipfile.ZipFile(path) as archive:
                self.assertIsNone(archive.testzip())
                names=archive.namelist()
                self.assertEqual(len(names),2)
                self.assertTrue(names[0].startswith("01_"))
                self.assertTrue(names[1].startswith("02_"))
                self.assertIn("DBR",names[0])
                self.assertIn("10DBM",names[1])
                for name in names:
                    self.assertTrue(archive.read(name).startswith(b"\xff\xd8"))
            self.assertIn("已生成 2 张 · 未分类 2 张 · 无可靠角标位置 1 张 · 失败 0 张",
                          self.page.locator("#batch-tier-export-status").inner_text())
            self.assertEqual(len(posts),5)  # Export must not submit scores again.
            self.page.evaluate("""()=>{
                window.sharedExport=null;
                Object.defineProperty(navigator,"canShare",{configurable:true,value:()=>true});
                Object.defineProperty(navigator,"userActivation",{configurable:true,value:{isActive:true}});
                Object.defineProperty(navigator,"share",{configurable:true,value:async({files})=>{
                  window.sharedExport=files.map(f=>({name:f.name,type:f.type}));
                }});
            }""")
            button.click()
            self.page.wait_for_function("window.sharedExport!==null")
            shared=self.page.evaluate("window.sharedExport")
            self.assertEqual(len(shared),2)
            self.assertTrue(all(f["type"]=="image/jpeg" for f in shared))
            self.assertEqual(len(posts),5)
            self.assertIsNone(self.page.evaluate("""()=>IIDXTierOverlay.badgeLabelFor(
              {battle_type:"DBM"},{dbm_label:"10DBM 未划分",dbr_tier:"RR1"})"""))
        finally:
            self.page.unroute("**/api/scores",scores)
            self.page.unroute("**/api/chart-tier?*",tiers)
            self.page.reload(wait_until="domcontentloaded")

    def test_photo_batch_dedup_separates_failed_saved_and_uncertain_across_batches(self):
        self.page.reload(wait_until="domcontentloaded")
        posts=[]
        status={"next":"ok"}
        def mock(route):
            if route.request.method!="POST":
                return route.fulfill(json={})
            posts.append(route.request.post_data_json)
            if status["next"]=="bad":
                return route.fulfill(status=422,json={"detail":[{"loc":["body","score"],"msg":"invalid"}]})
            if status["next"]=="unknown":
                return route.fulfill(status=500,json={"detail":"Lost receipt"})
            return route.fulfill(json={"success":True,"score_id":9})
        self.page.route("**/api/scores",mock)
        setup="""() => {
          switchTab("tab-scanner");
          window.dedupProbe={mode:"miss", scans:0, loads:0};
          window.prepareIIDXPhotoRecognition=async()=>{};
          window.compressImageForUpload=async f=>{
            dedupProbe.loads++;
            if(dedupProbe.mode==="decode")throw Error("解码失败（模拟）");
            return f;
          };
          window.recognizeIIDXLocally=async()=>{
            dedupProbe.scans++;
            return dedupProbe.mode==="miss"?{success:false}:{
              success:true,is_battle:true,song_key:"gobeyond",title:"Go Beyond!!",ex_score:2283
            };
          };
          window.runDedupe=(mode,items)=>{
            dedupProbe.mode=mode;
            const blob=m=>new File([new Uint8Array([137,80,78,71,13,10,26,10,m])],
              "same-name.png",{type:"image/png",lastModified:1});
            return handleBatchImageUpload(items.map(blob));
          };
        }"""
        run=lambda mode,items:self.page.evaluate("([m,x])=>window.runDedupe(m,x)",[mode,items])
        summary=self.page.locator("#scanner-batch-summary")
        cards=self.page.locator("#scanner-batch-list > .result-card")
        try:
            self.page.evaluate(setup)
            run("miss",[1,1,2])
            self.assertEqual(self.page.evaluate("dedupProbe.scans"),2)
            self.assertIn("重复照片 1 张",summary.inner_text())
            self.assertEqual(len(posts),0)
            run("decode",[1])
            self.assertIn("解码失败",cards.nth(0).inner_text())
            run("ok",[1,1,2])
            self.assertEqual(len(posts),2)  # same name, size and mtime; different bytes
            self.assertIn("重复照片 1 张",summary.inner_text())
            self.page.evaluate("clearBatchScanResults()")
            run("ok",[1,2])
            self.assertEqual(len(posts),2)
            self.assertIn("重复照片 2 张",summary.inner_text())
            cards.nth(0).get_by_role("button",name="重新识别（不保存）").evaluate("button => button.click()")
            self.page.locator("[data-photo-preview-state=complete]").wait_for()
            self.assertIn("EX 2283",cards.nth(0).inner_text())
            self.assertEqual(len(posts),2)
            status["next"]="bad"
            run("ok",[3])
            self.assertIn("本次成绩未提交",cards.nth(0).inner_text())
            status["next"]="unknown"
            run("ok",[3,4])
            self.assertEqual(len(posts),5)
            run("ok",[3,4])
            self.assertEqual(len(posts),5)
            self.assertNotIn("重复照片",summary.inner_text())
            self.assertIn("保存结果未知 2 张",summary.inner_text())
            self.page.reload(wait_until="domcontentloaded")
            self.page.evaluate(setup)
            status["next"]="ok"
            run("ok",[3,1,4])
            self.assertEqual(len(posts),5)
            self.assertIn("重复照片 1 张",summary.inner_text())
            self.assertIn("保存结果未知 2 张",summary.inner_text())
            self.page.once("dialog",lambda dialog:dialog.dismiss())
            cards.nth(0).get_by_role("button",name="核对后重试此图").click()
            self.assertEqual(len(posts),5)
            self.page.once("dialog",lambda dialog:dialog.accept())
            cards.nth(0).get_by_role("button",name="核对后重试此图").click()
            self.page.wait_for_function("document.querySelector('#scanner-batch-summary').textContent.includes('成功存入 1 首')")
            self.assertEqual(len(posts),6)
            run("ok",[3,4])
            self.assertEqual(len(posts),6)
            self.assertIn("保存结果未知 1 张",summary.inner_text())
        finally:
            self.page.unroute("**/api/scores",mock)
            self.page.evaluate("sessionStorage.clear()")
            self.page.reload(wait_until="domcontentloaded")

    def test_photo_model_reload_surfaces_raw_failure_and_retries_same_files(self):
        self.page.reload(wait_until="domcontentloaded")
        self.page.evaluate("""() => {
          switchTab("tab-scanner");
          window.reloadProbe={starts:0,terminates:0,scans:0,cacheMethods:[]};
          const real=Tesseract.createWorker;
          Tesseract.createWorker=async(lang,mode,options)=>{
            const probe=reloadProbe;
            probe.starts++;probe.cacheMethods.push(options.cacheMethod||"default");
            if(probe.starts===1){
              options.onWorkerCreated({terminate:()=>probe.terminates++});
              options.logger({status:"loading language traineddata",progress:0});
              throw "HTTP 503: eng.traineddata.gz";
            }
            return real(lang,mode,options);
          };
          window.compressImageForUpload=async f=>f;
          window.recognizeIIDXLocally=async()=>{reloadProbe.scans++;return {success:false};};
          const photo=n=>new File([new Uint8Array([137,80,78,71,13,10,26,10,n])],
                                  n+".png",{type:"image/png"});
          window.reloadBatch=handleBatchImageUpload([photo(1),photo(2)]);
        }""")
        try:
            self.page.evaluate("window.reloadBatch")
            summary=self.page.locator("#scanner-batch-summary")
            self.assertIn("读取语言模型（缓存或下载） · 英文",summary.inner_text())
            self.assertIn("HTTP 503: eng.traineddata.gz",summary.inner_text())
            self.assertIn("处理 0 / 2 张",summary.inner_text())
            self.assertEqual(self.page.evaluate("reloadProbe.scans"),0)
            self.assertEqual(self.page.evaluate("reloadProbe.terminates"),1)
            self.page.locator("#batch-reload-model").click()
            self.page.wait_for_function("reloadProbe.scans===2",timeout=45000)
            self.page.wait_for_function("document.querySelector('#scanner-batch-summary').textContent.includes('处理 2 / 2 张')")
            self.assertEqual(self.page.evaluate("reloadProbe.cacheMethods"),["default","refresh"])
            self.assertEqual(self.page.evaluate("reloadProbe.starts"),2)
            self.assertEqual(self.page.locator("#batch-reload-model").count(),0)
        finally:
            self.page.reload(wait_until="domcontentloaded")

    def test_photo_model_real_download_failure_disposes_native_worker(self):
        self.page.reload(wait_until="domcontentloaded")
        self.page.evaluate("""() => {
          window.nativeProbe={started:0,terminated:0};
          const real=Tesseract.createWorker;
          Tesseract.createWorker=(lang,mode,options)=>real(lang,mode,{
            ...options,onWorkerCreated:worker=>{
              nativeProbe.started++;
              const stop=worker.terminate.bind(worker);
              worker.terminate=()=>{nativeProbe.terminated++;return stop();};
              options.onWorkerCreated(worker);
            }
          });
        }""")
        model_route="**/ocr/lang/eng.traineddata.gz"
        failed=[]
        def unavailable(route):
            failed.append(route.request.url)
            route.fulfill(status=503,body="Service unavailable")
        self.page.route(model_route,unavailable)
        try:
            error=self.page.evaluate("""async()=>{
              const steps=[];
              try{await prepareIIDXPhotoRecognition(AbortSignal.timeout(15000),(label)=>steps.push(label),true);}
              catch(e){return {message:e.message,steps};}
              return null;
            }""")
            self.assertIsNotNone(error)
            self.assertTrue(failed)
            self.assertIn("读取语言模型",error["steps"][-1])
            self.assertIn("Response code: 503",error["message"])
            self.assertIn("eng.traineddata.gz",error["message"])
            self.assertEqual(self.page.evaluate("nativeProbe"),{"started":1,"terminated":1})
            self.page.unroute(model_route,unavailable)
            self.page.evaluate("prepareIIDXPhotoRecognition(AbortSignal.timeout(30000),()=>{},true)")
            self.assertEqual(self.page.evaluate("nativeProbe"),{"started":2,"terminated":1})
        finally:
            self.page.unroute(model_route,unavailable)
            self.page.reload(wait_until="domcontentloaded")

    def test_photo_model_reload_stops_stuck_native_worker(self):
        self.page.reload(wait_until="domcontentloaded")
        self.page.clock.install()
        self.page.evaluate("""() => {
          switchTab("tab-scanner");
          window.pendingProbe={starts:0,terminates:0,scans:0,cache:null};
          const real=Tesseract.createWorker;
          Tesseract.createWorker=async(lang,mode,options)=>{
            const probe=pendingProbe;probe.starts++;
            if(probe.starts===1){
              options.onWorkerCreated({terminate:()=>probe.terminates++});
              options.logger({status:"loading language traineddata",progress:0});
              return new Promise(()=>{});
            }
            probe.cache=options.cacheMethod;
            return real(lang,mode,options);
          };
          window.compressImageForUpload=async f=>f;
          window.recognizeIIDXLocally=async()=>{pendingProbe.scans++;return {success:false};};
          window.pendingBatch=handleBatchImageUpload([new File([new Uint8Array([1,2,3])],"1.jpg",{type:"image/jpeg"})]);
        }""")
        try:
            self.page.wait_for_function("pendingProbe.starts===1")
            self.page.clock.fast_forward(106000)
            self.page.evaluate("window.pendingBatch")
            self.assertIn("模型加载超时",self.page.locator("#scanner-batch-summary").inner_text())
            self.assertEqual(self.page.evaluate("pendingProbe.terminates"),0)
            self.page.locator("#batch-reload-model").click()
            self.page.wait_for_function("pendingProbe.scans===1",timeout=45000)
            self.assertEqual(self.page.evaluate("pendingProbe.terminates"),1)
            self.assertEqual(self.page.evaluate("pendingProbe.starts"),2)
            self.assertEqual(self.page.evaluate("pendingProbe.cache"),"refresh")
        finally:
            self.page.reload(wait_until="domcontentloaded")

    def test_photo_batch_model_wait_is_separate_and_inflight_is_reused(self):
        self.page.reload(wait_until="domcontentloaded")
        self.page.clock.install()
        self.page.evaluate("""async () => {
          switchTab("tab-scanner");
          window.modelProbe={starts:0,release:null,lang:null};
          const real=Tesseract.createWorker;
          Tesseract.createWorker=async (lang,mode,options)=>{
            if(lang==="eng"){
              window.modelProbe.starts++;
              options.logger({status:"loading language traineddata",progress:0});
              await new Promise(resolve=>window.modelProbe.release=resolve);
            }
            return real(lang,mode,options);
          };
          const grab=async (name,n)=>new File([await(await fetch('/private-ocr-fixtures/'+name)).blob()],n,{type:"image/jpeg"});
          const go=await grab('Go-Beyond-1P-Assist-Lamp.jpg','1.jpg');
          const i=await grab('I-1P.jpg','2.jpg');
          window.modelBatch=handleBatchImageUpload([go,i]);
        }""")
        try:
            self.page.wait_for_function("Boolean(window.modelProbe.release)")
            self.assertIn("读取语言模型（缓存或下载） · 英文", self.page.locator("#scanner-batch-summary").inner_text())
            self.page.clock.fast_forward(76_000)
            self.assertIn("开始前", self.page.locator("#scanner-batch-summary").inner_text())
            self.assertTrue(self.page.locator("#batch-skip-photo").is_disabled())
            self.page.clock.fast_forward(31_000)
            self.page.evaluate("window.modelBatch")
            cards=self.page.locator("#scanner-batch-list > .result-card")
            self.assertEqual(cards.count(),0)
            summary=self.page.locator("#scanner-batch-summary").inner_text()
            self.assertIn("模型加载超时（105 秒）",summary)
            self.assertIn("读取语言模型",summary)
            self.assertIn("这批照片都未提交",summary)
            self.assertIn("重试 2 张未提交照片",summary)
            self.assertEqual(self.page.evaluate("window.modelProbe.starts"),1)
            self.page.locator("#batch-retry-not-sent").click()
            self.page.wait_for_function("document.querySelector('#scanner-batch-summary').textContent.includes('开始前')")
            self.assertEqual(self.page.evaluate("window.modelProbe.starts"),1)
            self.page.locator("#batch-stop-photos").click()
            self.page.wait_for_function("document.querySelector('#scanner-batch-summary').textContent.includes('已停止')")
            self.assertEqual(cards.count(),0)
            self.assertIn("处理 0 / 2 张",self.page.locator("#scanner-batch-summary").inner_text())

        finally:
            self.page.evaluate("window.modelProbe.release?.()")
            self.page.reload(wait_until="domcontentloaded")

    def test_photo_batch_picker_snapshot_skip_and_stop_never_send_late_result(self):
        self.page.evaluate('switchTab("tab-scanner")')
        calls = []
        def no_write(route):
            if route.request.method=="POST":
                calls.append(route.request.post_data_json)
            route.fulfill(status=200,json={})
        self.page.route("**/api/scores",no_write)
        try:
            self.page.evaluate(
                """() => {
                  const bytes=[137,80,78,71,13,10,26,10];
                  window.batchProbe={step:0,signal:null,finish:[]};
                  window.recognizeIIDXLocally=(_,progress,_crops,_recover,signal)=>{
                    const b=window.batchProbe;b.step++;b.signal=signal;
                    progress(null,'测试中：识别曲名');
                    return new Promise(resolve=>{b.finish.push(resolve);});
                  };
                  window.batchMockRun=handleBatchImageUpload([1,2,3].map(n=>new File(
                     [new Uint8Array([...bytes,n])],`photo-${n}.png`,{type:'image/png'}
                  )));
                }"""
            )
            self.page.wait_for_function("window.batchProbe.step===1")
            self.page.locator("#batch-skip-photo").click()
            self.page.wait_for_function("window.batchProbe.step===2")
            self.page.locator("#batch-stop-photos").click()
            self.page.evaluate("window.batchMockRun")
            self.page.evaluate("window.batchProbe.finish.forEach(resolve=>resolve({success:true,is_battle:true,ex_score:1234,song_key:'late'}))")
            self.assertEqual(calls, [])
            self.assertIn("已停止", self.page.locator("#scanner-batch-summary").inner_text())
            self.assertIn("处理 2 / 3 张", self.page.locator("#scanner-batch-summary").inner_text())
            self.assertIn("重试 3 张未提交照片", self.page.locator("#batch-retry-not-sent").inner_text())
        finally:
            self.page.unroute("**/api/scores",no_write)
            self.page.reload(wait_until="domcontentloaded")

    def test_photo_batch_webkit_draw_exception_falls_back_and_detached_file_is_clear(self):
        self.page.evaluate('switchTab("tab-scanner")')
        posts = []
        def mock_scores(route):
            if route.request.method == "POST":
                posts.append(route.request.post_data_json)
            route.fulfill(status=200,json={"success": True, "score_id": 1})
        self.page.route("**/api/scores",mock_scores)
        try:
            self.page.evaluate(
                """async () => {
                  const img=await (await fetch('/private-ocr-fixtures/Go-Ahead-Web-Result-Crop.png')).blob();
                  const file=new File([img],'valid.png',{type:'image/png'});
                  const unavailable=new File([img],'unavailable.png',{type:'image/png'});
                  unavailable.arrayBuffer=()=>Promise.reject(new DOMException('detached handle','InvalidStateError'));
                  const reader=FileReader.prototype.readAsArrayBuffer;
                  const draw=CanvasRenderingContext2D.prototype.drawImage;
                  window.pngProbe={throws:0,readFailure:0};
                  FileReader.prototype.readAsArrayBuffer=function(source){
                    if(source===unavailable){
                      window.pngProbe.readFailure++;
                      throw new DOMException('detached handle','InvalidStateError');
                    }
                    return reader.call(this,source);
                  };
                  CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
                    if(image instanceof HTMLImageElement&&image.naturalWidth===826&&window.pngProbe.throws===0){
                      window.pngProbe.throws++;
                      throw new DOMException('The object is in an invalid state.','InvalidStateError');
                    }
                    return draw.call(this,image,...args);
                  };
                  try{await handleBatchImageUpload([file,unavailable]);}
                  finally {
                    FileReader.prototype.readAsArrayBuffer=reader;
                    CanvasRenderingContext2D.prototype.drawImage=draw;
                  }
                }"""
            )
            self.assertEqual(self.page.evaluate("window.pngProbe"), {"throws":1,"readFailure":1})
            self.assertEqual([(r["song_key"],r["score"],r["true_lamp"]) for r in posts],[("goahead",1836,"E-CLEAR")])
            cards=self.page.locator("#scanner-batch-list > .result-card")
            self.assertEqual(cards.count(),2)
            self.assertIn("未读取到完整",cards.nth(1).inner_text())
            self.assertEqual(cards.nth(1).locator("img").count(),0)
            self.assertIn("处理 2 / 2 张",self.page.locator("#scanner-batch-summary").inner_text())
        finally:
            self.page.unroute("**/api/scores",mock_scores)
            self.page.reload(wait_until="domcontentloaded")

    def test_goahead_uses_white_rim(self):
        rec, debug = self._private_rec_with_debug("Go-Ahead-Web-Result-Crop.png")
        self.assertTrue(rec["success"])
        line = rec["client_gauge"]["gaugeFrame1P"]
        self.assertGreaterEqual(line["support"], .85)
        self.assertLess(abs(line["rightCenter"] - 316), 3)
        self.assertIn("1P 血条银框右边", [region["name"] for region in debug["regions"]])

    def test_goahead_obscured_rim_rejects_false_match(self):
        rec, _ = self._private_rec_with_debug("Go-Ahead-Web-Result-Crop.png", True)
        self.assertFalse(rec["success"])
        self.assertTrue(rec["client_gauge"]["gaugeFrameUncertain"])
        self.assertIsNone(rec.get("ex_score"))
        self.assertIsNone(rec.get("song_key"))

    def test_cosmic_uses_projected_field_crops(self):
        rec, debug = self._private_rec_with_debug("IMG_2039.jpeg")
        self.assertEqual(rec["ex_score"], 3555)
        regions = {r["name"] for r in debug["regions"] if len(r.get("points") or []) == 4}
        for label in ["FAST · 458", "SLOW · 501", "COMBO BREAK · 62", "曲名"]:
            self.assertIn(label, regions)

    def test_photo_failure_reports_values_and_ocr_build(self):
        detail = self.page.evaluate("""() => batchRecognitionFailure({
            title: 'Cosmic ERA', is_battle: true, ex_score: 3555, pgreat: 1457, great: 640,
        })""")
        self.assertIn("EX 与判定校验不符", detail)
        self.assertIn("EX 3555 · PGREAT 1457 · GREAT 640 · OCR ", detail)

    def test_photo_batch_mobile_debug_draws_only_open_result(self):
        page=self.page
        old_viewport=page.viewport_size
        def auth(route):
            route.fulfill(json={"authenticated":True,"user":{"id":12,"is_admin":True}})
        def write_disabled(route):
            route.fulfill(json={"success":True,"score_id":1})
        page.route("**/api/auth/me",auth)
        page.route("**/api/scores",write_disabled)
        try:
            page.set_viewport_size({"width":390,"height":844})
            page.evaluate(
                """async () => {
                  switchTab("tab-scanner");
                  if(typeof refreshOcrDebugRole==="function")await refreshOcrDebugRole();
                  setOcrCropDebug(true);
                  const files=[];
                  for(const name of ['Go-Beyond-1P-Assist-Lamp.jpg','NPC-World-1P.jpg']){
                    const resp=await fetch('/private-ocr-fixtures/'+name);
                    if(!resp.ok)throw Error(name);
                    const b=await resp.blob();files.push(new File([b],name,{type:b.type}));
                  }
                  await handleBatchImageUpload(files);
                }"""
            )
            results=page.locator("#scanner-batch-list details.ocr-batch-debug-lazy")
            photos=page.locator("#scanner-batch-list .ocr-crop-debug-frame img")
            self.assertEqual(results.count(),2)
            self.assertEqual(photos.count(),0)
            results.nth(0).locator("summary").click()
            page.wait_for_function("document.querySelectorAll('#scanner-batch-list .ocr-crop-debug-frame img').length===1")
            count0=results.nth(0).locator("[data-crop]").count()
            self.assertGreater(count0,0)
            results.nth(1).locator("summary").click()
            page.wait_for_function("document.querySelectorAll('#scanner-batch-list .ocr-crop-debug-frame img').length===1 && !document.querySelector('#scanner-batch-list details.ocr-batch-debug-lazy').open")
            self.assertEqual(results.nth(0).locator("[data-crop]").count(),0)
            self.assertGreater(results.nth(1).locator("[data-crop]").count(),0)
            results.nth(0).locator("summary").click()
            page.wait_for_function("""() => {
              const rows=document.querySelectorAll('#scanner-batch-list details.ocr-batch-debug-lazy');
              return rows[0]?.querySelector('[data-crop]') && !rows[1]?.open;
            }""")
            self.assertEqual(results.nth(0).locator("[data-crop]").count(),count0)
            self.assertEqual(photos.count(),1)
        finally:
            page.unroute("**/api/auth/me",auth)
            page.unroute("**/api/scores",write_disabled)
            page.set_viewport_size(old_viewport)
            page.reload(wait_until="domcontentloaded")

    def test_photo_crop_debug_requires_verified_admin(self):
        pattern = "**/api/auth/me"
        body = {"authenticated": True, "user": {"id": 12, "is_admin": False}}
        handler = lambda route: route.fulfill(json=body)
        self.page.route(pattern, handler)
        try:
            self.page.evaluate("""async () => {
                await refreshOcrDebugRole();
                localStorage.setItem("ocr-crop-debug", "true");
                const control = document.getElementById("ocr-crop-debug");
                control.checked = true;
                setOcrCropDebug(true);
            }""")
            guard = """() => [
              document.querySelector(".ocr-crop-debug-admin").hidden,
              document.getElementById("ocr-crop-debug").disabled,
              ocrCropDebugEnabled(),
            ]"""
            self.assertEqual(self.page.evaluate(guard), [True, True, False])
            self.assertIsNone(self.page.evaluate("() => prepareOcrCropDebug()"))
            body["user"]["is_admin"] = True
            self.page.evaluate("() => refreshOcrDebugRole()")
            self.assertEqual(self.page.evaluate(guard), [False, False, False])
            self.page.evaluate("() => setOcrCropDebug(true)")
            self.assertIsInstance(self.page.evaluate("() => prepareOcrCropDebug()"), int)
            self.page.evaluate("""() => {
              const panel = document.createElement("div");
              panel.className = "ocr-crop-debug-panel";
              document.body.append(panel);
            }""")
            body["user"]["is_admin"] = False
            self.assertIsNone(self.page.evaluate("() => prepareOcrCropDebug()"))
            self.assertEqual(self.page.evaluate(guard), [True, True, False])
            self.assertEqual(self.page.locator(".ocr-crop-debug-panel").count(), 0)
        finally:
            self.page.evaluate("""() => {
              localStorage.removeItem("ocr-crop-debug");
              clearOcrDebugRole();
            }""")
            self.page.unroute(pattern, handler)

    def test_upload_page_hides_sample_buttons(self):
        count = self.page.locator("button[onclick*='loadSampleImage']").count()
        self.assertEqual(count, 0, "The 4 sample quick-load buttons must not appear on the upload page")

    def test_four_original_cabinet_photos(self):
        cases = [
            ("sample_kurenai.jpg",  "DBM", True,  "E-CLEAR", "九十九"),
            ("sample_harmony.jpg",  "DBM", False, "E-CLEAR", "Harmony"),
            ("sample_android.jpg",  "DBM", True,  "H-CLEAR", "And-RoiD"),
            ("sample_result.jpg",   "DBR", True,  "A-CLEAR", "BRAVE OUT"),
        ]
        printed = {
            "sample_kurenai.jpg": (3731,1596,539,247,22,71,313,473,42),
            "sample_harmony.jpg": (2629,977,675,501,38,93,615,561,101),
            "sample_android.jpg": (3113,1324,465,150,12,49,312,303,32),
            "sample_result.jpg": (2749,1123,503,337,26,91,277,563,89),
        }
        fields = ("ex_score","pgreat","great","good","bad","poor","fast","slow","combo_break")
        for fname, exp_mode, exp_ascr, exp_lamp, exp_title_sub in cases:
            with self.subTest(fixture=fname):
                out = self._recognize(fname)
                rec = out["rec"]
                self.assertTrue(rec["success"], rec)
                self.assertTrue(rec["checksum_passed"], rec)
                self.assertEqual(tuple(rec[k] for k in fields), printed[fname], fname)
                self.assertEqual(rec["client_gauge"]["player_side"], "2P", fname)
                self.assertTrue(rec["client_gauge"].get("option_anchor"), fname)
                self.assertTrue(rec.get("is_battle"), f"{fname}: expected is_battle=True, got {rec}")
                self.assertEqual(rec.get("battle_type"), exp_mode, f"{fname}: {rec}")
                self.assertEqual(bool(rec.get("has_ascr")), exp_ascr, f"{fname}: {rec}")
                self.assertEqual(rec.get("true_lamp"), exp_lamp, f"{fname}: {rec}")
                self.assertIn(exp_title_sub.lower(), (rec.get("title") or "").lower(), f"{fname}: {rec}")

    def test_1p_16x9_screenshots_including_failed_checkerboard(self):
        # 1P A-CLEAR -> E-CLEAR
        out_bcs = self._recognize("stream_1p_bcs_aclear.jpg")
        rec_bcs = out_bcs["rec"]
        self.assertEqual(out_bcs["gauge"].get("player_side"), "1P")
        self.assertTrue(rec_bcs.get("is_battle"), f"BCS: {rec_bcs}")
        self.assertEqual(rec_bcs.get("battle_type"), "DBM", f"BCS: {rec_bcs}")
        self.assertEqual(rec_bcs.get("true_lamp"), "E-CLEAR", f"BCS: {rec_bcs}")
        self.assertTrue(rec_bcs.get("success"))
        self.assertTrue(rec_bcs.get("checksum_passed"))
        fields=("ex_score","pgreat","great","good","bad","poor","fast","slow","combo_break")
        self.assertEqual(tuple(rec_bcs[k] for k in fields),(2453,904,645,455,18,56,528,572,46))
        self.assertIn("bitter chocolate striker", (rec_bcs.get("title") or "").lower())

        # 1P FAILED dark-red checkerboard
        out_ec = self._recognize("stream_1p_elemental_failed.jpg")
        rec_ec = out_ec["rec"]
        self.assertEqual(out_ec["gauge"].get("player_side"), "1P")
        self.assertTrue(rec_ec.get("is_battle"), f"Elemental: {rec_ec}")
        self.assertEqual(rec_ec.get("battle_type"), "DBM", f"Elemental: {rec_ec}")
        self.assertEqual(rec_ec.get("true_lamp"), "FAILED", f"Elemental: {rec_ec}")
        self.assertTrue(rec_ec.get("success"))
        self.assertTrue(rec_ec.get("checksum_passed"))
        self.assertEqual(tuple(rec_ec[k] for k in fields),(2868,1089,690,484,28,124,517,657,105))
        self.assertIn("elemental creation", (rec_ec.get("title") or "").lower())

    def test_2p_720p_stream_screenshots(self):
        cases = [
            ("stream_2p_flamingo_aclear.jpg", "DBR", "HYPER",   "E-CLEAR", "flämingo"),
            ("stream_2p_fermi_failed.jpg",    "DBR", "ANOTHER", "FAILED",  "fermi"),
        ]
        printed = {
            "stream_2p_flamingo_aclear.jpg": (2974,1197,580,301,41,81,472,409,78),
            "stream_2p_fermi_failed.jpg": (3392,1458,476,230,61,192,312,394,175),
        }
        fields = ("ex_score","pgreat","great","good","bad","poor","fast","slow","combo_break")
        for fname, exp_mode, exp_diff, exp_lamp, exp_title_sub in cases:
            with self.subTest(fixture=fname):
                out = self._recognize(fname)
                rec = out["rec"]
                self.assertTrue(rec["success"], rec)
                self.assertTrue(rec["checksum_passed"], rec)
                self.assertEqual(tuple(rec[k] for k in fields), printed[fname], fname)
                self.assertEqual(out["gauge"].get("player_side"), "2P")
                self.assertTrue(rec.get("is_battle"), f"{fname}: {rec}")
                self.assertEqual(rec.get("battle_type"), exp_mode, f"{fname}: {rec}")
                self.assertEqual(rec.get("difficulty"), exp_diff, f"{fname}: {rec}")
                self.assertEqual(rec.get("true_lamp"), exp_lamp, f"{fname}: {rec}")
                self.assertGreater(rec.get("ex_score") or 0, 0, f"{fname}: {rec}")
                self.assertIn(exp_title_sub, (rec.get("title") or "").lower(), f"{fname}: {rec}")

    def test_nonbattle_normal_dp_rejected(self):
        out = self._recognize("stream_2p_nonbattle_levelone.jpg")
        rec = out["rec"]
        self.assertFalse(rec.get("is_battle"), f"Normal DP should be rejected as non-battle: {rec}")


if __name__ == "__main__":
    unittest.main()
