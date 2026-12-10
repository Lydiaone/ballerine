"""Service settings, read once from the environment."""
import os
from dataclasses import dataclass
from pathlib import Path


def _float(name: str, default: float) -> float:
    return float(os.environ.get(name, default))


@dataclass(frozen=True)
class Settings:
    models_dir: Path = Path(os.environ.get("MODELS_DIR", "/models"))
    # Shared secret the backend sends as a bearer token. The service refuses to start without it.
    api_token: str = os.environ.get("VERIFICATION_API_TOKEN", "")
    max_image_bytes: int = int(os.environ.get("MAX_IMAGE_BYTES", 12 * 1024 * 1024))
    # Larger images are scaled down to this longest side before analysis.
    max_image_side: int = int(os.environ.get("MAX_IMAGE_SIDE", 2600))
    # Cosine-similarity bands for the face match. These defaults are starting points for an
    # ArcFace-type model and are NOT calibrated on real selfie/document pairs.
    face_pass_threshold: float = _float("FACE_PASS_THRESHOLD", 0.40)
    face_review_threshold: float = _float("FACE_REVIEW_THRESHOLD", 0.25)
    face_thresholds_calibrated: bool = os.environ.get("FACE_THRESHOLDS_CALIBRATED", "false") == "true"


settings = Settings()
