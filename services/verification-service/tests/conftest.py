import os

os.environ.setdefault("VERIFICATION_API_TOKEN", "test-token")

import app  # noqa: F401  Sets the decoder's pixel limit; must come before OpenCV is imported.
import cv2
import numpy as np
import pytest

# ICAO 9303 specimen documents (fictional "Utopia").
TD3 = "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10"
TD1 = "I<UTOD231458907<<<<<<<<<<<<<<<\n7408122F1204159UTO<<<<<<<<<<<6\nERIKSSON<<ANNA<MARIA<<<<<<<<<<"


@pytest.fixture(scope="session")
def portrait() -> np.ndarray:
    """A public-domain NASA portrait bundled with scikit-image, as BGR."""
    from skimage import data

    return cv2.cvtColor(data.astronaut(), cv2.COLOR_RGB2BGR)


@pytest.fixture(scope="session")
def selfie(portrait) -> np.ndarray:
    """The portrait at a size closer to a real selfie, slightly blurred and darkened."""
    larger = cv2.resize(portrait, None, fx=2.5, fy=2.5, interpolation=cv2.INTER_CUBIC)
    return cv2.convertScaleAbs(cv2.GaussianBlur(larger, (7, 7), 0), alpha=0.75, beta=-10)


@pytest.fixture(scope="session")
def stranger() -> np.ndarray:
    """A different person: the public-domain "cameraman" picture bundled with scikit-image."""
    from skimage import data

    picture = cv2.cvtColor(data.camera(), cv2.COLOR_GRAY2BGR)
    return cv2.resize(picture, None, fx=2.5, fy=2.5, interpolation=cv2.INTER_CUBIC)


@pytest.fixture(scope="session")
def passport_page(portrait) -> np.ndarray:
    """A mock passport data page: printed name, portrait and the specimen MRZ."""
    from PIL import Image, ImageDraw, ImageFont

    page = Image.new("RGB", (1400, 950), (236, 234, 226))
    draw = ImageDraw.Draw(page)
    label = ImageFont.load_default(size=34)
    draw.text((520, 120), "PASSPORT   UTOPIA", fill=(30, 30, 30), font=label)
    draw.text((520, 220), "Surname  ERIKSSON", fill=(30, 30, 30), font=label)
    draw.text((520, 290), "Given names  ANNA MARIA", fill=(30, 30, 30), font=label)
    draw.text((520, 360), "Date of birth  12 AUG 1974", fill=(30, 30, 30), font=label)
    mono = ImageFont.load_default(size=30)
    for row, line in enumerate(TD3.split("\n")):
        for column, character in enumerate(line):
            draw.text((60 + column * 29, 780 + row * 52), character, fill=(20, 20, 20), font=mono)
    image = cv2.cvtColor(np.array(page), cv2.COLOR_RGB2BGR)
    face = cv2.resize(portrait[0:300, 100:360], (364, 420))
    image[150:570, 80:444] = face
    return image
