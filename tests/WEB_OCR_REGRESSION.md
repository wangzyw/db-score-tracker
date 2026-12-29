# Required browser photo OCR regression

Before shipping or merging any web photo-recognition change:

```sh
python -m unittest -v tests.test_web_recognition
```

Requires Playwright Chromium and the project-local English/Japanese OCR assets. Restore
all exact inputs named by `web_ocr_private_cases.json` and `web_ocr_resize_cases.json` under
`scratch/ocr-regression/` from the owner-approved private source. Do not commit or
publish these images. Missing or changed inputs fail the test. Digests pin
fixture bytes, not resized copies. Values are read from the original result
pictures, never copied from recognizer output. Camera/display lamp is asserted separately
from derived lamp. Only Harmony has an on-screen MISS count; the others show a dash.
The added 1P cases are `Bitter-Chocolate-Striker-1P.jpg` and `Hype-The-Core-1P.jpg`; both pin full judgments, FAST/SLOW/CB, options, and the shown and derived lamps.

The tier badge placement test also needs the private export `IMG_2171.jpeg`
in `scratch/ocr-regression/`. Its digest is pinned in `test_web_recognition.py`.
It verifies the artist row on The Best of Both Worlds. The batch export test
uses synthetic images to check DBR/DBM filtering, ZIP downloads and sharing.

Fixture OCR uses the same 1440 px / JPEG 0.85 browser compression as batch upload,
a local static server and mock API; no score is written.

`Go-Ahead-Web-Result-Crop.png` is the lossless 826×622 crop of a web screenshot,
not an original camera photo. It asserts the displayed A-CLEAR separately from
the expected inferred E-CLEAR, along with the chart, options and full score fields.

`NPC-World-1P.jpg` is the exact original attachment `IMG_1656.jpg`. It asserts
shown A-CLEAR and inferred A-CLEAR separately (gauge 78%, below the red zone),
with exact chart, options, score, judgments, FAST/SLOW and CB.

The main suite verifies the shipped recognizer, including the Go Ahead positive
and masked-rim rejection and the Cosmic ERA projected crops. The unreleased
raw-photo retry and independent EX fallback experiments and their two original
tests are preserved on the local `checkpoint/web-ocr-retry-experiment` branch;
they exercise functions not shipped on the main branch.

The right-panel photo regression uses the original private `Next-stAge-2P.jpeg`
and 1200/1080-pixel JPEG variants. It asserts 2P, right-side tab and sloped text
crop, both lamps, chart, EX, judgments, FAST 161, SLOW 258 and CB 6. The separate
single-upload test covers the actual browser handler and rejects a copy with only
the printed BATTLE word obscured. The original four cabinet photos must use the
2P option anchor; their existing gauge/lamp rules are not mirrored from 1P.

Two additional right-panel originals, `IMG_2101.jpeg` (See You Again) and
`IMG_2102.jpeg` (frequent), pin all recognized fields at the original size
and after 1200/1080-pixel browser JPEG resizes. Assertions include independent
cyan SCORE reads (2701 and 3346) and four actual glyph polygons on the
measured row rails when the gauge-only projection fails. FAST/SLOW (213/168,
431/371) are measured against the timing frame; the 1200-pixel phase-retry
case must not substitute the clipped two-digit legacy read.

`IMG_2108.jpeg` (Shapeshifter) checks the same full fields on the original
and 1200/1080-pixel JPEG variants. The small 2P crop must match the actual
orange USE OPTION template at NCC >= .77 even when the height and width
require independent scale refinement; the BATTLE word is still separately
validated. Its expected independent EX is 2568, FAST/SLOW 207/273 and CB 28.

`IMG_2109.jpeg` (Damage Per Second) is an original 2P FAILED photo. It is
checked before and after 1200/1080 JPEG resizing: independent EX 3070,
PGREAT/GREAT/GOOD/BAD/POOR 1280/510/222/74/151, FAST/SLOW 321/411, CB 173,
and distinct title/artist/printed LEGGENDARIA geometry. The five judgment
rows are localized from the cabinet label column when gauge projection
cannot independently verify the rows. Nearby crops are ranked solely by
their actual digit evidence, never by the EX checksum. The masked-score
negative must reject rather than reconstructing EX from the judgments.

The four original small 2P photographs and both 720p 2P livestream screenshots
now assert success, checksum, EX, all five judgements, FAST/SLOW and CB against
their printed values, not merely song/mode/lamp. Small photos can locate rows by
actual coloured labels and timing bars before interpolating the glyphs; CB is
read from its actual diagonal stripe geometry. Direct screenshots use the
gauge-corroborated native 16:9 pixel projection. All 2P photographs use the
independently detected DP emblem for separate title, artist and chart-type rows;
`IMG_2036/2037/2039.jpeg` additionally assert the original and 1200/1080 variants.

For strongly visible right-panel option strips the confirmed candidate is
rectified using the full orange/green upper border and the bottom orange
border, avoiding extrapolation of slope from the short left orange label.
The Shapeshifter and Damage Per Second tests require the long crop OCR itself
to confirm all three printed tokens, plus strong measured border coverage.
