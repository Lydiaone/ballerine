import struct
import zlib

import cv2
import numpy as np
import pytest

from app import images
from app.config import Settings
from app.images import ImageError, ImageTooLarge, decode_image, limit_side


def encode(image, extension=".png") -> bytes:
    return cv2.imencode(extension, image)[1].tobytes()


def huge_png(side: int) -> bytes:
    """A valid 1-bit PNG of side x side pixels that is only a few kilobytes long."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    compressor = zlib.compressobj(9)
    row = b"\x00" * (1 + side // 8)
    body = b"".join(compressor.compress(row) for _ in range(side)) + compressor.flush()
    header = struct.pack(">IIBBBBB", side, side, 1, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", body) + chunk(b"IEND", b"")


def test_decodes_jpeg_png_and_webp():
    picture = np.full((60, 80, 3), 120, np.uint8)
    for extension in (".jpg", ".png", ".webp"):
        assert decode_image(encode(picture, extension)).shape == (60, 80, 3)


def test_greyscale_and_transparent_images_become_colour():
    assert decode_image(encode(np.full((40, 40), 90, np.uint8))).shape == (40, 40, 3)
    assert decode_image(encode(np.full((40, 40, 4), 90, np.uint8))).shape == (40, 40, 3)


def test_a_small_file_with_a_huge_pixel_count_is_refused_without_decoding():
    bomb = huge_png(20000)
    assert len(bomb) < 200_000
    with pytest.raises(ImageTooLarge):
        decode_image(bomb)


def test_other_formats_are_refused_before_any_decoder_runs():
    for extension in (".bmp", ".tiff", ".ppm"):
        with pytest.raises(ImageError, match="Only JPEG"):
            decode_image(encode(np.full((40, 40, 3), 90, np.uint8), extension))
    with pytest.raises(ImageError):
        decode_image(b"not an image")
    with pytest.raises(ImageError):
        decode_image(b"")


def test_a_damaged_file_is_refused():
    with pytest.raises(ImageError, match="not a readable image"):
        decode_image(b"\xff\xd8\xff" + b"\x00" * 64)


@pytest.mark.parametrize(
    "shape", [(1, 2600, 3), (2, 5000, 3), (2600, 1, 3), (8, 8, 3), (40, 20000, 3), (9000, 33, 3)]
)
def test_slivers_tiny_and_long_thin_images_are_refused(shape):
    with pytest.raises(ImageError, match="too small"):
        decode_image(encode(np.full(shape, 120, np.uint8)))


def test_files_over_the_byte_limit_are_refused(monkeypatch):
    monkeypatch.setattr(images, "settings", Settings(max_image_bytes=100))
    with pytest.raises(ImageTooLarge):
        decode_image(encode(np.full((60, 80, 3), 120, np.uint8)))


def test_large_images_are_scaled_down_keeping_their_shape():
    assert limit_side(np.zeros((1000, 4000, 3), np.uint8), 2000).shape == (500, 2000, 3)
    assert limit_side(np.zeros((300, 400, 3), np.uint8), 2000).shape == (300, 400, 3)


def test_exif_orientation_is_applied():
    from io import BytesIO

    from PIL import Image

    picture = Image.new("RGB", (80, 40), (200, 30, 30))
    exif = picture.getexif()
    exif[0x0112] = 6  # The camera was held turned; viewers rotate the picture a quarter turn.
    buffer = BytesIO()
    picture.save(buffer, format="JPEG", exif=exif)
    assert decode_image(buffer.getvalue()).shape == (80, 40, 3)
