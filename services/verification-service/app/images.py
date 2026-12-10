"""Decoding of uploaded images."""
import cv2
import numpy as np

from .config import settings

# Images with a shorter side below this cannot hold a readable document or face.
MIN_IMAGE_SIDE = 32


class ImageError(ValueError):
    """The upload is not a usable image."""


class ImageTooLarge(ImageError):
    """The upload is over the size limit."""


def _is_accepted_format(data: bytes) -> bool:
    """JPEG, PNG or WebP, by file signature. Other decoders are never reached."""
    return (
        data.startswith(b"\xff\xd8\xff")
        or data.startswith(b"\x89PNG\r\n\x1a\n")
        or (data[:4] == b"RIFF" and data[8:12] == b"WEBP")
    )


def decode_image(data: bytes) -> np.ndarray:
    """Decodes a JPEG, PNG or WebP image to BGR, honouring EXIF orientation."""
    if not data:
        raise ImageError("The image is empty.")
    if len(data) > settings.max_image_bytes:
        raise ImageTooLarge("The image file is too large.")
    if not _is_accepted_format(data):
        raise ImageError("Only JPEG, PNG and WebP images are accepted.")
    try:
        image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    except cv2.error:
        # Raised when the pixel count is over OPENCV_IO_MAX_IMAGE_PIXELS (see app/__init__.py).
        raise ImageTooLarge("The image could not be decoded; it may have too many pixels.") from None
    if image is None:
        raise ImageError("The file is not a readable image.")
    image = limit_side(image, settings.max_image_side)
    # Checked after scaling: a long, thin image passes before it and is a sliver after it.
    if min(image.shape[:2]) < MIN_IMAGE_SIDE:
        raise ImageError("The image is too small or too narrow.")
    return image


def limit_side(image: np.ndarray, longest: int) -> np.ndarray:
    height, width = image.shape[:2]
    scale = longest / max(height, width)
    if scale >= 1:
        return image
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    return cv2.resize(image, size, interpolation=cv2.INTER_AREA)
