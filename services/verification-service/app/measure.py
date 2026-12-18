"""Measures the face match and the document reader on a folder of test photos.

    python -m app.measure <folder> [--target-fmr 0.001] [--json report.json]

One folder per person:

    <folder>/<person>/document.jpg        the front, or the only page (also: document_front.*)
    <folder>/<person>/document_back.jpg   the back, if the document has one
    <folder>/<person>/selfie.jpg          one or more, any name that starts with "selfie"
    <folder>/<person>/expected.json       optional: what the document says, to score the reading

JPEG, PNG and WebP are read. `expected.json` may hold any of surname, givenNames, birthDate,
expiryDate (YYYY-MM-DD), documentNumber, sex, nationality, issuingCountry.

Every selfie is compared with the same person's document (these should match) and with every
other person's document (these should not). From the two sets of scores the report gives the
error rates at each threshold and the thresholds that meet the target.

Nothing is sent anywhere and nothing is written except the optional report, which holds scores
and folder names, no images and nothing read from a document.
"""
import argparse
import json
import math
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Optional

IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
EXPECTED_FIELDS = (
    "surname",
    "givenNames",
    "birthDate",
    "expiryDate",
    "documentNumber",
    "sex",
    "nationality",
    "issuingCountry",
)
# Thresholds are compared at this precision.
STEP = 0.01


@dataclass
class Person:
    name: str
    front: Optional[Path] = None
    back: Optional[Path] = None
    selfies: list[Path] = field(default_factory=list)
    expected: dict = field(default_factory=dict)


def find_people(folder: Path) -> list[Person]:
    """The people of a test folder, by sub-folder. A sub-folder without photos is left out."""
    people = []
    for directory in sorted(path for path in folder.iterdir() if path.is_dir()):
        person = Person(name=directory.name)
        for path in sorted(directory.iterdir()):
            stem, suffix = path.stem.lower(), path.suffix.lower()
            if path.name == "expected.json":
                person.expected = json.loads(path.read_text(encoding="utf-8"))
            elif suffix not in IMAGE_SUFFIXES:
                continue
            elif stem.startswith("selfie"):
                person.selfies.append(path)
            elif stem == "document_back":
                person.back = path
            elif stem in ("document", "document_front"):
                person.front = path
        if person.front or person.selfies:
            people.append(person)
    return people


def error_rates(genuine: list[float], impostor: list[float], threshold: float) -> dict:
    """How often the same person is not matched, and a different person is, at a threshold."""
    missed = sum(score < threshold for score in genuine)
    accepted = sum(score >= threshold for score in impostor)
    return {
        "threshold": round(threshold, 2),
        "falseNonMatches": missed,
        "falseNonMatchRate": missed / len(genuine) if genuine else None,
        "falseMatches": accepted,
        "falseMatchRate": accepted / len(impostor) if impostor else None,
    }


def upper_bound(errors: int, trials: int, z: float = 1.96) -> Optional[float]:
    """The highest true error rate that the observed count is still compatible with (95 %).

    With no errors this is the "rule of three", 3 / trials; otherwise the Wilson score bound.
    Zero errors in 300 comparisons do not show a rate below 1 %, only one below 3 / 300.
    """
    if trials <= 0:
        return None
    if errors == 0:
        return min(1.0, 3 / trials)
    rate = errors / trials
    centre = rate + z * z / (2 * trials)
    spread = z * math.sqrt(rate * (1 - rate) / trials + z * z / (4 * trials * trials))
    return min(1.0, (centre + spread) / (1 + z * z / trials))


def _steps(low: float, high: float) -> Iterable[float]:
    for index in range(round(low / STEP), round(high / STEP) + 1):
        yield round(index * STEP, 2)


def suggest_thresholds(genuine: list[float], impostor: list[float], target_fmr: float) -> dict:
    """Thresholds for the three bands of the face match, from the scores of a test set.

    `match`: the lowest threshold at which different people are matched no more often than
    the target. `review`: the highest threshold, not above `match`, at which no pair of the
    same person falls below it, so nobody in the test set would be told "no match" wrongly.

    `supported` says whether the test set is large enough to back the target: the upper bound
    of the false match rate, not the observed rate, has to be within it.
    """
    if not genuine or not impostor:
        return {"match": None, "review": None, "supported": False, "reason": "not-enough-pairs"}

    match = next(
        threshold
        for threshold in _steps(-1.0, 1.01)
        if sum(score >= threshold for score in impostor) / len(impostor) <= target_fmr
    )
    review = max(
        (threshold for threshold in _steps(-1.0, match) if all(score >= threshold for score in genuine)),
        default=-1.0,
    )
    at_match = error_rates(genuine, impostor, match)
    bound = upper_bound(at_match["falseMatches"], len(impostor))
    supported = bound is not None and bound <= target_fmr
    return {
        "match": match,
        "review": review,
        "falseNonMatchRateAtMatch": at_match["falseNonMatchRate"],
        "falseMatchRateAtMatch": at_match["falseMatchRate"],
        "falseMatchRateUpperBound": bound,
        "supported": supported,
        "reason": None if supported else "too-few-comparisons-for-target",
        # Comparisons without a false match that the target needs before it is shown.
        "comparisonsNeeded": math.ceil(3 / target_fmr),
    }


def _normalise(value) -> str:
    return " ".join(str(value or "").upper().split())


def score_reading(identity: dict, expected: dict) -> dict:
    """Per expected field: whether the reading says the same, ignoring case and spacing."""
    return {
        name: _normalise(identity.get(name)) == _normalise(expected[name])
        for name in EXPECTED_FIELDS
        if name in expected
    }


def measure(folder: Path, target_fmr: float = 0.001) -> dict:
    """Runs every photo of a test folder through the readers and summarises the outcome."""
    # Imported here so that the functions above can be used without the models.
    import numpy as np

    from .config import settings
    from .document import read_document
    from .face import MODEL_NAME, FaceEngine
    from .images import ImageError, decode_image

    engine = FaceEngine(settings.models_dir)
    people = find_people(folder)

    def load(path: Optional[Path]):
        if path is None:
            return None
        try:
            return decode_image(path.read_bytes())
        except ImageError:
            return None

    problems: list[dict] = []
    documents: dict[str, np.ndarray] = {}
    selfies: list[tuple[str, np.ndarray]] = []
    reading = {"documents": 0, "mrzFound": 0, "mrzValid": 0, "barcode": 0, "noIdentity": 0}
    fields: dict[str, list[bool]] = {name: [] for name in EXPECTED_FIELDS}

    for person in people:
        front, back = load(person.front), load(person.back)
        # A person with selfies only still counts: as a different person for everyone else.
        if front is None and person.front is not None:
            problems.append({"person": person.name, "problem": "document-photo-not-readable"})
        elif front is not None:
            result = read_document(front, back, lambda picture: engine.describe(picture)[0])
            source = result["identity"]["source"]
            reading["documents"] += 1
            reading["mrzFound"] += bool(result["mrz"]["found"])
            reading["mrzValid"] += bool(result["mrz"]["found"] and result["mrz"]["valid"])
            reading["barcode"] += source == "barcode"
            reading["noIdentity"] += source is None
            for name, correct in score_reading(result["identity"], person.expected).items():
                fields[name].append(correct)
                if not correct:
                    problems.append({"person": person.name, "problem": f"misread-{name}"})
            _, embedding = engine.describe(front)
            if embedding is None:
                problems.append({"person": person.name, "problem": "no-face-on-document"})
            else:
                documents[person.name] = embedding
        for path in person.selfies:
            picture = load(path)
            embedding = engine.describe(picture)[1] if picture is not None else None
            if embedding is None:
                problems.append({"person": person.name, "problem": f"no-face-in-{path.name}"})
            else:
                selfies.append((person.name, embedding))

    genuine: list[float] = []
    impostor: list[float] = []
    for owner, selfie in selfies:
        for name, document in documents.items():
            (genuine if name == owner else impostor).append(float(np.dot(selfie, document)))

    current = error_rates(genuine, impostor, settings.face_pass_threshold)
    return {
        "people": len(people),
        "face": {
            "model": MODEL_NAME,
            "genuineComparisons": len(genuine),
            "impostorComparisons": len(impostor),
            "genuineScores": summarise(genuine),
            "impostorScores": summarise(impostor),
            "atCurrentThresholds": {
                **current,
                "review": settings.face_review_threshold,
                "wronglyNoMatch": sum(score < settings.face_review_threshold for score in genuine),
            },
            "suggested": suggest_thresholds(genuine, impostor, target_fmr),
            "targetFalseMatchRate": target_fmr,
            "table": [
                error_rates(genuine, impostor, threshold) for threshold in _steps(0.10, 0.70)
                if round(threshold * 100) % 5 == 0
            ],
        },
        "reading": {
            **reading,
            "fields": {
                name: {"correct": sum(results), "of": len(results)}
                for name, results in fields.items()
                if results
            },
        },
        "problems": problems,
    }


def summarise(scores: list[float]) -> Optional[dict]:
    if not scores:
        return None
    ordered = sorted(scores)
    return {
        "lowest": round(ordered[0], 4),
        "median": round(ordered[len(ordered) // 2], 4),
        "highest": round(ordered[-1], 4),
    }


def _percent(value: Optional[float]) -> str:
    return "n/a" if value is None else f"{value * 100:.2f} %"


def render(report: dict) -> str:
    """The report as text for a person to read."""
    face, reading, suggested = report["face"], report["reading"], report["face"]["suggested"]
    lines = [
        f"People: {report['people']}",
        "",
        "Face match",
        f"  same person:      {face['genuineComparisons']} comparisons, scores {face['genuineScores']}",
        f"  different people: {face['impostorComparisons']} comparisons, scores {face['impostorScores']}",
        "",
        "  threshold   same person not matched   different people matched",
    ]
    for row in face["table"]:
        lines.append(
            f"  {row['threshold']:<9.2f}   {_percent(row['falseNonMatchRate']):>21}   {_percent(row['falseMatchRate']):>24}"
        )
    lines += ["", f"  Target: different people matched in at most {_percent(face['targetFalseMatchRate'])} of comparisons."]
    if suggested["match"] is None:
        lines.append("  No thresholds can be suggested: the folder needs at least two people with a selfie and a document each.")
    else:
        outcome = (
            f"same person not matched {_percent(suggested['falseNonMatchRateAtMatch'])},"
            f" different people matched {_percent(suggested['falseMatchRateAtMatch'])}"
            f" (could be as high as {_percent(suggested['falseMatchRateUpperBound'])} given the number of comparisons)"
        )
        if suggested["supported"]:
            lines += [
                f"  Suggested: FACE_PASS_THRESHOLD={suggested['match']:.2f}  FACE_REVIEW_THRESHOLD={suggested['review']:.2f}",
                f"  At that pass threshold: {outcome}.",
                "  The test set is large enough to back the target: FACE_THRESHOLDS_CALIBRATED=true can be set with these values.",
            ]
        else:
            # No values to copy: thresholds taken from a handful of photos would be a guess.
            lines += [
                f"  The test set is too small to suggest thresholds: backing the target takes about {suggested['comparisonsNeeded']}"
                " comparisons of different people without a false match.",
                f"  In this set the target is first met at {suggested['match']:.2f}: {outcome}.",
                "  Keep the current thresholds and FACE_THRESHOLDS_CALIBRATED=false.",
            ]
    lines += [
        "",
        "Document reading",
        f"  documents read: {reading['documents']}; machine-readable zone found on {reading['mrzFound']},"
        f" valid on {reading['mrzValid']}; identity from a barcode on {reading['barcode']}; no identity data on {reading['noIdentity']}",
    ]
    for name, result in reading["fields"].items():
        lines.append(f"  {name:<15} correct on {result['correct']} of {result['of']}")
    if not reading["fields"]:
        lines.append("  No expected.json files: the correctness of what was read is not scored.")
    if report["problems"]:
        lines += ["", "Problems"]
        lines += [f"  {entry['person']}: {entry['problem']}" for entry in report["problems"]]
    return "\n".join(lines)


def main(arguments: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Measure the face match and document reader on test photos.")
    parser.add_argument("folder", type=Path)
    parser.add_argument("--target-fmr", type=float, default=0.001)
    parser.add_argument("--json", type=Path, default=None, help="Also write the report as JSON to this file.")
    options = parser.parse_args(arguments)
    if not options.folder.is_dir():
        print(f"Not a folder: {options.folder}", file=sys.stderr)
        return 2
    report = measure(options.folder, options.target_fmr)
    print(render(report))
    if options.json:
        options.json.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
