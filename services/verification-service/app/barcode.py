"""Decoding of barcodes on identity documents, and parsing of AAMVA driving-licence data."""
import re
from datetime import date
from typing import Optional

import numpy as np
import zxingcpp

_FORMATS = (zxingcpp.BarcodeFormat.PDF417, zxingcpp.BarcodeFormat.QRCode)

# AAMVA data element identifiers that are returned, and the name each gets in the response.
_AAMVA_FIELDS = {
    "DCS": "surname",
    "DAC": "givenNames",
    "DAD": "middleNames",
    "DAQ": "documentNumber",
    "DCG": "country",
    "DAJ": "region",
}
_AAMVA_DATES = {"DBB": "birthDate", "DBA": "expiryDate", "DBD": "issueDate"}
_AAMVA_SEX = {"1": "M", "2": "F", "9": "X"}


def _aamva_date(value: str, country: Optional[str]) -> Optional[str]:
    """AAMVA dates are MMDDCCYY in the USA and CCYYMMDD in Canada."""
    digits = re.sub(r"\D", "", value)
    if len(digits) != 8:
        return None
    candidates = [(digits[4:], digits[:2], digits[2:4]), (digits[:4], digits[4:6], digits[6:])]
    if country == "CAN":
        candidates.reverse()
    for year, month, day in candidates:
        try:
            parsed = date(int(year), int(month), int(day))
        except ValueError:
            continue
        if 1900 <= parsed.year <= 2100:
            return parsed.isoformat()
    return None


def parse_aamva(text: str, today: Optional[date] = None) -> Optional[dict]:
    """Parses the PDF417 payload of a North American driving licence or ID card.

    Returns None when the text is not AAMVA data.
    """
    header = re.search(r"A(?:NSI|AMVA) ?(\d{6})(\d{2})", text)
    if not header:
        return None

    elements: dict[str, str] = {}
    for segment in re.split(r"[\n\r\x1e]+", text):
        segment = segment.strip()
        if segment.startswith(("ANSI", "AAMVA")):
            # The first data element follows the header and the subfile type on the same line.
            first = re.search(r"(?:DL|ID|EN)(D[A-Z]{2}.*)$", segment)
            segment = first.group(1) if first else ""
        match = re.match(r"^(D[A-Z]{2})(.+)$", segment)
        if match and match.group(1) not in elements:
            elements[match.group(1)] = match.group(2).strip()

    if "DAQ" not in elements and "DCS" not in elements:
        return None

    result: dict = {"issuerId": header.group(1), "version": header.group(2)}
    for code, name in _AAMVA_FIELDS.items():
        result[name] = elements.get(code) or None
    for code, name in _AAMVA_DATES.items():
        result[name] = _aamva_date(elements.get(code, ""), result["country"])
    result["sex"] = _AAMVA_SEX.get(elements.get("DBC", ""))
    expiry = result["expiryDate"]
    result["expired"] = (date.fromisoformat(expiry) < (today or date.today())) if expiry else None
    return result


def read_barcodes(image: np.ndarray) -> list[dict]:
    """Returns the barcodes found. Raw content is included only when it is not AAMVA data."""
    results = []
    # Plain text mode keeps the control characters that separate AAMVA data elements.
    found = zxingcpp.read_barcodes(image, formats=_FORMATS, text_mode=zxingcpp.TextMode.Plain)
    for barcode in found:
        if not barcode.valid:
            continue
        aamva = parse_aamva(barcode.text)
        results.append(
            {
                "format": str(barcode.format),
                "aamva": aamva,
                "text": None if aamva else barcode.text,
            }
        )
    return results
