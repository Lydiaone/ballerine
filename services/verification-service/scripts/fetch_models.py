"""Downloads the face models at image build time and verifies their checksums.

Only files listed here are fetched. Both are permissively licensed:
  - YuNet face detector: MIT (OpenCV Zoo).
  - AuraFace v1 recognition model: Apache-2.0 (fal). Only `glintr100.onnx` is used; the other
    files in that repository are InsightFace auxiliary models and are deliberately not fetched.
"""
import hashlib
import sys
import urllib.request
from pathlib import Path

MODELS = {
    "face_detection_yunet_2023mar.onnx": (
        "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
        "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    ),
    "auraface_v1.onnx": (
        "https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx",
        "a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60",
    ),
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main(target: str) -> None:
    directory = Path(target)
    directory.mkdir(parents=True, exist_ok=True)
    for name, (url, expected) in MODELS.items():
        path = directory / name
        if not (path.exists() and sha256(path) == expected):
            print(f"downloading {name}", flush=True)
            urllib.request.urlretrieve(url, path)
        actual = sha256(path)
        if actual != expected:
            path.unlink()
            sys.exit(f"{name}: checksum mismatch, expected {expected}, got {actual}")
        print(f"{name}: ok ({path.stat().st_size} bytes)", flush=True)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/models")
