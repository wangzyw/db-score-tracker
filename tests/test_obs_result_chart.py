"""Native OBS footer geometry: actual 1P/2P frames and independent catalog evidence."""
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "obs-plugin/build/test_iidx_vision"
CATALOG = ROOT / "server/static/ocr/iidx_database.json"
FIXTURES = ROOT / "tests/fixtures"

@unittest.skipUnless(CLI.exists(), "Native OBS CLI not built")
class TestObsResultChart(unittest.TestCase):
    def rows(self, name, ex, diff):
        return subprocess.check_output([str(CLI), "--result-chart-test", str(CATALOG),
            str(FIXTURES / name), str(ex), diff], text=True, timeout=20)

    def match(self, title, artist, diff, notes, ex):
        return subprocess.check_output([str(CLI), "--result-rows-match", str(CATALOG),
            title, artist, diff, str(notes), str(ex)], text=True, timeout=10).strip()

    def test_actual_long_remix_result(self):
        out = self.rows("stream_2p_sss_rrr_long_title.png", 2972, "")
        self.assertIn("MATCH sss_rrr | SOLID STATE SQUAD -RISEN RELIC REMIX- | HYPER | 2354",out)
        self.assertIn("parsed notes=2354",out)
        out = subprocess.check_output([str(CLI),str(CATALOG),
            str(FIXTURES / "stream_2p_sss_rrr_long_title.png")], text=True,timeout=20)
        self.assertIn("SOLID STATE SQUAD -RISEN RELIC REMIX-",out)
        self.assertIn("2972",out)

    def test_short_title_with_artist(self):
        out=self.rows("stream_2p_xlo_short_title.png",2793,"HYPER")
        self.assertIn("MATCH xlo | Xlø | HYPER | 2608",out)

    def test_1p_and_2p_rows(self):
        cases = [("stream_1p_elemental_failed.jpg",2868,"HYPER","Elemental Creation"),
                 ("stream_2p_bang_bang_dance_hclear.jpg",2640,"HYPER","Bang Bang Dance"),
                 ("stream_2p_chaotic_sunbird_hclear.jpg",2638,"HYPER","CHAOTIC SUNBIRD")]
        for name,ex,diff,title in cases:
            with self.subTest(name=name):
                self.assertIn(" | "+title+" | ",self.rows(name,ex,diff))

    def test_remix_full_title_correct_and_metadata_conflict_not_guessed(self):
        title="SOLID STATE SQUAD -RISEN RELIC REMIX-"
        self.assertTrue(self.match(title,"Remixed by xi","HYPER",2354,2972).startswith("MATCH sss_rrr"))
        self.assertEqual("UNMATCHED",self.match(title,"kors k Vs. L.E.D.","HYPER",2376,2972))

    def test_nonresult_no_anchor(self):
        self.assertIn("NO DP ANCHOR",self.rows("stream_black_transition.jpg",0,"HYPER"))


    def test_faded_secondary_judge_rows(self):
        # Original saved OBS frames: the score checksum was correct, but
        # secondary judge rows had no connected glyph at threshold 180.
        for name,raw,timing in [
            ("stream_2p_sky_of_sadness_faded.png","2769/1107/555/465/110/242","247/530/490"),
            ("stream_2p_go_faraway_faded.png","2656/1075/506/420/125/239","261/492/434"),
        ]:
            with self.subTest(name=name):
                out=subprocess.check_output([str(CLI),str(CATALOG),
                    str(FIXTURES/name)],text=True,timeout=20)
                self.assertIn("raw EX/PG/GR/GD/BD/PR="+raw,out)
                self.assertIn("RESULT raw CB/FAST/SLOW="+timing,out)

    def test_mixed_brightness_judge_and_cb_rows(self):
        # Real Dec 24 result frames. Dim segments can coexist with a
        # bright pixel, so the baseline fixed threshold rejects a numeral.
        for name,raw,timing,summary in [
            ("stream_2p_soliton_beam_faded.png","2989/1202/585/416/44/142","141/469/532","SOLITON BEAM EX 2989"),
            ("stream_2p_this_is_love_faded.png","3215/1367/481/334/120/249","246/341/474","This is Love EX 3215"),
            ("stream_2p_vj_army_faded.png","2684/929/826/266/48/229","191/486/606","VJ ARMY EX 2684"),
        ]:
            with self.subTest(name=name):
                out=subprocess.check_output([str(CLI),str(CATALOG),
                    str(FIXTURES/name)],text=True,timeout=20)
                self.assertIn("raw EX/PG/GR/GD/BD/PR="+raw,out)
                self.assertIn("RESULT raw CB/FAST/SLOW="+timing,out)
                self.assertIn(summary,out)

    def test_dark_notes_pixel_template_recovers_unique_chart(self):
        out=self.rows("stream_2p_flowers_faded.png",2543,"")
        self.assertIn("DIFF= | NOTES=2058 NOTES (visual template)",out)
        self.assertIn("parsed notes=2058",out)
        self.assertIn("resolved=ANOTHER | provenance=unique-chart-from-visual-notes",out)
        self.assertIn("MATCH _hranman | 華爛漫 -Flowers- | ANOTHER | 2058",out)
        result=subprocess.check_output([str(CLI),str(CATALOG),
            str(FIXTURES/"stream_2p_flowers_faded.png")],text=True,timeout=20)
        self.assertIn("Waiting for CLEAR TYPE / options",result)
        self.assertIn("raw EX/PG/GR/GD/BD/PR=2543/1035/473/308/76/226",result)
        self.assertIn("RESULT raw CB/FAST/SLOW=242/310/471",result)
