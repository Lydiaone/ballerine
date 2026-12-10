"""Combines the document readers into one result with cross-checks."""
from typing import Callable, Optional

import numpy as np

from .barcode import read_barcodes
from .mrz import read_mrz
from .text import names_in_text, read_text

_IDENTITY_FIELDS = (
    "surname",
    "givenNames",
    "birthDate",
    "sex",
    "documentNumber",
    "expiryDate",
    "issuingCountry",
    "nationality",
)

_NAME_CHECK_DETAIL = (
    "MRZ check digits protect the document number, birth date and expiry date only. The names "
    "are compared with the printed text; issuing country, nationality and sex are not checked."
)


def _check(name: str, result: str, detail: Optional[str] = None) -> dict:
    return {"name": name, "result": result, "detail": detail}


def read_side(image: np.ndarray) -> dict:
    return {"mrz": read_mrz(image), "barcodes": read_barcodes(image), "text": read_text(image)}


def build_result(sides: dict[str, dict], portrait: dict) -> dict:
    """Pure assembly of the response from the readings of each side ("front", "back")."""
    # The MRZ of an ID card is usually on the back while the name is printed on the front, so
    # the readings of both sides are combined before anything is cross-checked.
    readings = [(side, reading["mrz"]) for side, reading in sides.items()]
    side, mrz = next(
        (item for item in readings if item[1]["found"] and item[1]["valid"]),
        next((item for item in readings if item[1]["found"]), readings[0]),
    )
    mrz = {**mrz, "side": side if mrz["found"] else None}
    barcodes = [
        {"side": name, **barcode} for name, reading in sides.items() for barcode in reading["barcodes"]
    ]
    lines = [{"side": name, **line} for name, reading in sides.items() for line in reading["text"]]
    aamva = next((barcode["aamva"] for barcode in barcodes if barcode.get("aamva")), None)

    identity: dict = {"source": None}
    expired = None
    if mrz["found"] and mrz["valid"]:
        identity = {"source": "mrz", **{field: mrz.get(field) for field in _IDENTITY_FIELDS}}
        expired = mrz.get("expired")
    elif aamva:
        identity = {"source": "barcode", **{field: aamva.get(field) for field in _IDENTITY_FIELDS}}
        identity["issuingCountry"] = aamva.get("country")
        expired = aamva.get("expired")

    checks = []
    if mrz["found"]:
        checks.append(
            _check("mrz-check-digits", "pass" if mrz["valid"] else "fail", mrz.get("problem"))
        )
    if expired is not None:
        checks.append(_check("not-expired", "fail" if expired else "pass"))
    # Two sides that each carry a valid MRZ must be the same document.
    numbers = {reading["documentNumber"] for _, reading in readings if reading["found"] and reading["valid"]}
    if len(numbers) > 1:
        checks.append(_check("sides-belong-together", "fail", "The two sides have different document numbers."))
    if identity["source"] == "mrz":
        names = names_in_text(
            mrz.get("surname"), mrz.get("givenNames"), lines, mrz.get("text"), mrz["side"]
        )
        result = {"found": "pass", "not-found": "fail", "unreadable": "unknown"}[names]
        checks.append(_check("name-printed-on-document", result, _NAME_CHECK_DETAIL))
    checks.append(_check("portrait-found", "pass" if portrait.get("faces") else "fail"))

    return {
        "identity": identity,
        "checks": checks,
        "mrz": mrz,
        "barcodes": barcodes,
        "text": lines,
        "portrait": portrait,
    }


def read_document(
    front: np.ndarray,
    back: Optional[np.ndarray],
    describe_face: Callable[[np.ndarray], dict],
) -> dict:
    sides = {"front": read_side(front)}
    if back is not None:
        sides["back"] = read_side(back)
    portrait = describe_face(front)
    if not portrait.get("faces") and back is not None:
        portrait = describe_face(back)
    return build_result(sides, portrait)
