"""Exercise the three DBM tabs in Chromium with a local, read-only API fixture."""
import unittest
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright, expect

from tests.test_web_recognition import _TestStaticServer


def dbm_fixture(level):
    def chart(name, lamp="NO_PLAY", rank=0):
        return dict(song_key=name, song_title=name, level=level, lamp=lamp, rank=rank,
                    availability="AC", difficulty="ANOTHER", version=30)

    return {"tiers": [
        {"tier": "①", "table_name": f"☆{level} DBM 难易度表",
         "charts": [chart("Alpha"), chart("Beta", "FC", 7)]},
        {"tier": "未划分", "table_name": "未划分",
         "charts": [chart(f"Track{i}") for i in range(81)]},
    ]}


class DbmTables(unittest.TestCase):
    def test_independent_tables(self):
        server = _TestStaticServer()
        server.start()
        self.addCleanup(server.stop)
        requests = []

        def api(route):
            url = urlsplit(route.request.url)
            if url.path == "/api/dbm-table":
                query = parse_qs(url.query)
                name = query["table_name"][0]
                requests.append(name)
                route.fulfill(json=dbm_fixture(int(name.split()[0][1:])))
            else:
                route.fulfill(json={"logged_in": False} if url.path == "/api/auth/me" else {})

        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page()
            page.set_default_timeout(4000)
            page.route("**/api/**", api)
            page.goto(f"http://127.0.0.1:{server.port}/", wait_until="domcontentloaded")
            for level in (9, 10, 11):
                prefix = f"dbm{level}"
                page.evaluate("id => switchTab(id)", "tab-" + prefix)
                tier = page.locator(f"#{prefix}-tier-sec-①")
                cards = tier.locator(".dbr-chart-card")
                expect(cards).to_have_count(2)
                expect(tier.locator(".tier-badge")).to_have_class(
                    "tier-badge adv" if level == 9 else "tier-badge kaiden")
                tier.locator(".tier-bingo-btn").click()
                expect(page.locator("#bingo-modal-tier-badge")).to_have_text(f"☆{level} DBM · ①")
                page.evaluate("closeBingoModal()")
                cards.first.click()
                expect(page.locator("#modal-song-title")).to_have_text("Alpha")
                page.evaluate("closeDbrModal()")
                page.locator(f"#{prefix}-sort-select").select_option("lamp_desc")
                expect(cards.first).to_contain_text("Beta")
                page.locator(f"#{prefix}-lamp-select").select_option("fc")
                expect(cards).to_have_count(1)
                page.locator(f"#{prefix}-search-input").fill("alpha")
                expect(cards).to_have_count(0)
                page.locator(f"#{prefix}-clear-search").click()
                expect(cards).to_have_count(1)
                page.locator(f"#{prefix}-lamp-select").select_option("")
                other = page.locator(f"#{prefix}-tier-sec-未划分")
                expect(other.locator(".dbr-chart-card")).to_have_count(80)
                other.locator(".dbr-tier-header").click()
                other.locator("button.btn-secondary").click()
                expect(other.locator(".dbr-chart-card")).to_have_count(81)
                self.assertEqual(page.evaluate("key => getBingoTableData(key).tiers[0].charts[0].level",
                                               f"DBM{level}"), level)
                page.locator(f"#{prefix}-search-input").fill(f"Track{level}")
            for level in (9, 10, 11):
                expect(page.locator(f"#dbm{level}-search-input")).to_have_value(f"Track{level}")
            self.assertEqual(requests, [f"☆{n} DBM 难易度表" for n in (9, 10, 11)])
            browser.close()
