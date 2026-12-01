"""Extract a labelled screenshot observation locally with Tesseract 5."""
import hashlib
import json
import re
import subprocess
import sys
from datetime import date
from decimal import Decimal
from pathlib import Path

FIELDS = {
    "institution": r"DBS|POSB|OCBC",
    "account": r"[A-Za-z0-9_.:-]{1,80}",
    "reference": r"[A-Za-z0-9_.:-]{1,80}",
    "posted": r"\d{4}-\d{2}-\d{2}",
    "currency": r"SGD|USD|CNY",
    "amount": r"-?\d{1,9}\.\d{2}"
}


def parse(text):
    record = {}
    for label, pattern in FIELDS.items():
        candidates = re.findall(rf"(?im)^{label}:\s*({pattern})\s*$", text)
        if len(candidates) != 1:
            raise ValueError(f"Missing or ambiguous {label} in OCR output")
        record[label] = candidates[0]
    date.fromisoformat(record["posted"])
    record["amount"] = str(int(Decimal(record["amount"]) * 100))
    record["locator"] = "I1"
    return record


def main():
    if len(sys.argv) != 2:
        raise ValueError("Usage: python scripts/ocr-evidence.py synthetic.png > observation.json")
    path = Path(sys.argv[1])
    if path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"} or path.stat().st_size > 256 * 1024:
        raise ValueError("Expected a supported synthetic image up to 256 KiB")
    data = path.read_bytes()
    # OCR and hash the same bytes, even if the original file changes.
    result = subprocess.run(["tesseract", "stdin", "stdout", "--psm", "6"],
                            input=data, capture_output=True, check=True, timeout=15)
    record = parse(result.stdout.decode("utf-8"))
    print(json.dumps({"format": "aurum-image-observation-v1", "engine": "tesseract",
                      "imageHash": hashlib.sha256(data).hexdigest(), "observations": [record]}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
