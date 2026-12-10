"""Reading of the machine-readable zone (ICAO 9303) from a document photo."""
import threading
from datetime import date
from typing import Optional

import numpy as np
from fastmrz import FastMRZ

_reader: Optional[FastMRZ] = None
_lock = threading.Lock()


def _get_reader() -> FastMRZ:
    global _reader
    if _reader is None:
        _reader = FastMRZ()
    return _reader


def _date(value: Optional[str]) -> Optional[str]:
    """Keeps only well-formed ISO dates; the reader returns other text for unreadable dates."""
    try:
        return date.fromisoformat(value).isoformat() if value else None
    except ValueError:
        return None


def to_result(details: dict, today: Optional[date] = None) -> dict:
    """Maps the reader's output to this service's response shape."""
    if "mrz_text" not in details:
        return {"found": False, "valid": False, "problem": details.get("status_message")}

    expiry = _date(details.get("expiry_date"))
    return {
        "found": True,
        # True only when the format and every check digit are correct.
        "valid": details.get("status") == "SUCCESS",
        "problem": details.get("status_message"),
        "format": details.get("mrz_type"),
        "documentCode": details.get("document_code") or None,
        "issuingCountry": details.get("issuer_code") or None,
        "documentNumber": details.get("document_number") or None,
        "surname": details.get("surname") or None,
        "givenNames": details.get("given_name") or None,
        "nationality": details.get("nationality_code") or None,
        "birthDate": _date(details.get("birth_date")),
        "sex": details.get("sex") or None,
        "expiryDate": expiry,
        "expired": (date.fromisoformat(expiry) < (today or date.today())) if expiry else None,
        "text": details.get("mrz_text"),
    }


def read_mrz(image: np.ndarray) -> dict:
    with _lock:
        details = _get_reader().get_details(image, input_type="numpy")
    return to_result(details)
