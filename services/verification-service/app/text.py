"""Reading of printed text, and comparison of names against it."""
import re
import threading
import unicodedata
from difflib import SequenceMatcher
from typing import Optional

import numpy as np

_engine = None
_lock = threading.Lock()

# Below this many readable Latin words the printed text is treated as unreadable.
_MIN_WORDS = 3

# Letters that Unicode cannot split into a base letter and an accent, as they are written in an MRZ.
_TRANSLITERATED = {"Ø": "OE", "Æ": "AE", "Œ": "OE", "ẞ": "SS", "Þ": "TH", "Ł": "L", "Đ": "D", "Ð": "D", "Ħ": "H"}
# Some countries write these as two letters in the MRZ (MUELLER), others drop the accent (MULLER).
_EXPANDED = {"Ä": "AE", "Ö": "OE", "Ü": "UE", "Å": "AA"}
# Field labels that the text reader often joins to the value that follows ("SurnameERIKSSON").
_NAME_LABELS = (
    "SURNAME", "NAME", "NAMES", "NOM", "PRENOM", "PRENOMS", "NACHNAME", "VORNAME", "VORNAMEN",
    "APELLIDO", "APELLIDOS", "NOMBRE", "NOMBRES", "COGNOME", "NOME", "SOYADI", "ADI",
)  # fmt: skip


def _get_engine():
    global _engine
    if _engine is None:
        from rapidocr import RapidOCR

        _engine = RapidOCR()
    return _engine


def read_text(image: np.ndarray) -> list[dict]:
    """Returns the printed lines found in the image with their confidence."""
    with _lock:
        output = _get_engine()(image)
    texts = getattr(output, "txts", None) or ()
    scores = getattr(output, "scores", None) or ()
    return [
        {"text": text, "confidence": round(float(score), 3)}
        for text, score in zip(texts, scores)
        if text and text.strip()
    ]


def normalise(value: str, expand: bool = False) -> str:
    """Upper-case Latin letters only: accents removed, everything else turned into spaces.

    With `expand`, umlauts and Å become two letters, as some countries write them in the MRZ.
    """
    text = unicodedata.normalize("NFC", value).upper()
    for letter, replacement in {**_TRANSLITERATED, **(_EXPANDED if expand else {})}.items():
        text = text.replace(letter, replacement)
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"[^A-Z]+", " ", stripped).strip()


def _edits(a: str, b: str) -> int:
    """Edit distance: the number of letters to change, add or remove to turn one into the other."""
    previous = list(range(len(b) + 1))
    for row, letter in enumerate(a, start=1):
        current = [row]
        for column, other in enumerate(b, start=1):
            current.append(
                min(
                    previous[column] + 1,
                    current[column - 1] + 1,
                    previous[column - 1] + (letter != other),
                )
            )
        previous = current
    return previous[-1]


def _is_present(part: str, words: set[str]) -> bool:
    # A misread letter in a longer name must not fail the check, but a different name must:
    # ERIKSEN is two edits from ERIKSSON, and ANNE is not ANNA.
    allowed = 0 if len(part) <= 4 else 1 if len(part) <= 8 else 2
    for word in words:
        if _edits(part, word) <= allowed:
            return True
        # A label and its value read as one word ("SURNAMEERIKSSON"). The rest of the word must
        # be a label: BERG is not on a document just because HEIDELBERG is.
        for length in range(len(part) - allowed, len(part) + allowed + 1):
            label, value = word[:-length], word[-length:]
            if length > 0 and label.endswith(_NAME_LABELS) and _edits(part, value) <= allowed:
                return True
    return False


def _is_mrz_line(text: str, mrz_lines: list[str], on_mrz_side: bool) -> bool:
    """True for a printed line that is the MRZ itself, however the reader spaced or misread it."""
    compact = re.sub(r"\s+", "", text).upper()
    if "<" in compact:
        return True
    for line in mrz_lines:
        content = line.replace("<", "")
        if not content:
            continue
        # Fillers misread as letters: about as long as an MRZ line and made of the same letters.
        # A printed name alone is much shorter than an MRZ line.
        if 0.8 * len(line) <= len(compact) <= 1.2 * len(line):
            blocks = SequenceMatcher(None, content, compact, autojunk=False).get_matching_blocks()
            if sum(block.size for block in blocks) >= 0.8 * len(content):
                return True
        # Fillers dropped altogether: the line is the MRZ line's content, nearly letter for
        # letter. On a passport that content starts with the document and country codes, which
        # a printed name does not. Only lines on the side that carries the MRZ are considered.
        if on_mrz_side and _edits(compact, content) <= 1:
            return True
    return False


def _read_digits_as_letters(text: str) -> str:
    """Undoes the commonest misreadings inside words: 0 for O, and 1 for I."""
    text = re.sub(r"(?<=[A-Z])0|0(?=[A-Z])", "O", text.upper())
    return re.sub(r"(?<=[A-Z])1|1(?=[A-Z])", "I", text)


def names_in_text(
    surname: Optional[str],
    given_names: Optional[str],
    lines: list[dict],
    mrz_text: Optional[str] = None,
    mrz_side: Optional[str] = None,
) -> str:
    """Checks that a name read from the MRZ is also printed elsewhere on the document.

    MRZ check digits do not cover names, so this is the only cross-check on them. Returns
    "found", "not-found", or "unreadable" when there is too little printed Latin text to tell
    (for example a document printed in another script).
    """
    # MRZ lines contain the name too; they must not confirm themselves.
    mrz_lines = (mrz_text or "").split()
    printed = [
        _read_digits_as_letters(line["text"])
        for line in lines
        if not _is_mrz_line(line["text"], mrz_lines, line.get("side") == mrz_side)
    ]
    words = {
        word
        for text in printed
        for form in (normalise(text), normalise(text, expand=True))
        for word in form.split()
        if len(word) >= 2
    }
    plain_words = [word for text in printed for word in normalise(text).split() if len(word) >= 2]
    parts = [
        *normalise(surname or "").split(),
        *normalise(given_names or "").split()[:1],
    ]
    parts = [part for part in parts if len(part) >= 2]
    if not parts or len(plain_words) < _MIN_WORDS:
        return "unreadable"
    return "found" if all(_is_present(part, words) for part in parts) else "not-found"
