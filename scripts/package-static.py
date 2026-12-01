"""Package the built static PWA after verifying the deployment allowlist."""
from argparse import ArgumentParser
from pathlib import Path
import re
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

STATIC = {
    "index.html", "sw.js", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png",
    "brand/meridian.png", "brand/hallmark.png", "brand/bearing.png", "statement-template.csv",
    "samples/round3-bank.csv", "samples/round3-payroll.json", "samples/round3-balance.json",
    "licenses/pdfjs.txt", "licenses/fflate.txt", "licenses/bank-statement-parser.txt", "licenses/actual-budget.txt",
    "licenses/tesseract-js.txt", "licenses/tesseract-core.txt", "licenses/tesseract-model.txt",
    "licenses/tesseract-worker.txt", "licenses/tesseract-dependencies.txt", "licenses/dexie.txt", "licenses/sql-js.txt", "licenses/zip-js.txt", "licenses/decimal-js.txt", "licenses/fuse-js.txt", "us-securities.json",
}
ASSET = re.compile(r"assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:js|mjs|css)|assets/sql-wasm-browser-[A-Za-z0-9_-]{8,}\.wasm|assets/ocr-eng-v1/eng\.traineddata\.gz")


def create(destination, *, root, private=False):
    required = STATIC - {"sw.js"} if private else STATIC
    files = {}
    for path in root.rglob("*"):
        if path.is_symlink():
            raise ValueError(f"Unexpected link in static build: {path.name}")
        if not path.is_file():
            continue
        name = path.relative_to(root).as_posix()
        if name not in required and not ASSET.fullmatch(name):
            raise ValueError(f"Unexpected file in static build: {name}")
        files[name] = path
    if not required <= files.keys() or any(not any(prefix in name for name in files) for prefix in
            ("pdf.worker", "ocr-script-", "tesseract-core-lstm", "eng.traineddata.gz")):
        raise ValueError("Incomplete build. Run npm run build:incremental for --private, or npm run build.")
    for name in required - {"index.html", "sw.js"}:
        if files[name].read_bytes() != (Path("public") / name).read_bytes():
            raise ValueError(f"Unexpected contents for {name}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "w", ZIP_DEFLATED, compresslevel=9) as archive:
        for name, path in sorted(files.items()):
            info = ZipInfo(name)
            info.external_attr = 0o644 << 16
            archive.writestr(info, path.read_bytes(), ZIP_DEFLATED)
    with ZipFile(destination) as archive:
        if archive.testzip() or set(archive.namelist()) != files.keys():
            raise ValueError("Archive verification failed")
    print(f"{len(files)} static files; index.html at archive root; {destination.stat().st_size} bytes")


if __name__ == "__main__":
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("destination", type=Path)
    cli.add_argument("--private", action="store_true")
    cli.add_argument("--dist", type=Path, default=Path("dist"))
    args = cli.parse_args()
    create(args.destination.resolve(), root=args.dist.resolve(), private=args.private)
