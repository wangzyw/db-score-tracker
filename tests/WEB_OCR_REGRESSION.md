# Required browser photo OCR regression

Before shipping or merging any web photo-recognition change:

```sh
python -m unittest -v tests.test_web_recognition
```

Requires Playwright Chromium and the project-local English/Japanese OCR assets. Restore
the eight exact inputs (seven original JPEGs and one derived PNG) named by `web_ocr_private_cases.json` under
`scratch/ocr-regression/` from the owner-approved private source. Do not commit or
publish these images. Missing or changed inputs fail the test. Digests pin
fixture bytes, not resized copies. Values are read from the original result
pictures, never copied from recognizer output. Camera/display lamp is asserted separately
from derived lamp. Only Harmony has an on-screen MISS count; the others show a dash.
The added 1P cases are `Bitter-Chocolate-Striker-1P.jpg` and `Hype-The-Core-1P.jpg`; both pin full judgments, FAST/SLOW/CB, options, and the shown and derived lamps.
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
