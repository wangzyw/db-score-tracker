"""Expose the actual Tesseract v6.0.1 Worker for startup cancellation.

Run after installing the project's vendored runtime; idempotent, and fail
rather than silently modifying a different build.
"""
from pathlib import Path
import hashlib

PATH = Path(__file__).resolve().parents[1] / "server/static/vendor/tesseract/tesseract.min.js"
OLD = b'(D=w(P)).onerror=R,S+=1'
NEW = b'(D=w(P)).onerror=R,"function"==typeof P.onWorkerCreated&&P.onWorkerCreated(D),S+=1'
ORIGINAL_SHA = "10fff78484067759c43028a02a72d76d0b90eb17302bb23b58a9ec5410bc928b"
PATCHED_SHA = "e13a4231e24a9076146e59487529c13f3bf759e929d5215c09fff7d64c0e191e"


def main():
    data = PATH.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest == PATCHED_SHA:
        print("Tesseract Worker hook already installed")
        return
    if digest != ORIGINAL_SHA or data.count(OLD) != 1:
        raise SystemExit("Unexpected Tesseract runtime; expected the deployed 6.0.1 build")
    patched = data.replace(OLD, NEW)
    assert hashlib.sha256(patched).hexdigest() == PATCHED_SHA
    PATH.write_bytes(patched)
    print("Tesseract Worker hook installed")


if __name__ == "__main__":
    main()
