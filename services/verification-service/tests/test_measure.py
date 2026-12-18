import json

import cv2
import pytest

from app.measure import (
    error_rates,
    find_people,
    main,
    measure,
    render,
    score_reading,
    suggest_thresholds,
    upper_bound,
)


def test_finds_each_persons_photos_by_name(tmp_path):
    anna = tmp_path / "anna"
    anna.mkdir()
    for name in ("document_front.JPG", "document_back.png", "selfie.jpg", "selfie_2.webp", "notes.txt"):
        (anna / name).write_bytes(b"x")
    (anna / "expected.json").write_text(json.dumps({"surname": "ERIKSSON"}))
    (tmp_path / "empty").mkdir()
    (tmp_path / "stray.jpg").write_bytes(b"x")
    ben = tmp_path / "ben"
    ben.mkdir()
    (ben / "document.jpeg").write_bytes(b"x")

    people = find_people(tmp_path)

    assert [person.name for person in people] == ["anna", "ben"]
    assert people[0].front.name == "document_front.JPG"
    assert people[0].back.name == "document_back.png"
    assert [path.name for path in people[0].selfies] == ["selfie.jpg", "selfie_2.webp"]
    assert people[0].expected == {"surname": "ERIKSSON"}
    assert people[1].front.name == "document.jpeg" and people[1].selfies == []


def test_error_rates_count_both_kinds_of_mistake():
    rates = error_rates([0.2, 0.5, 0.7, 0.9], [0.1, 0.1, 0.3, 0.45], 0.4)

    assert rates == {
        "threshold": 0.4,
        "falseNonMatches": 1,
        "falseNonMatchRate": 0.25,
        "falseMatches": 1,
        "falseMatchRate": 0.25,
    }
    assert error_rates([], [], 0.4)["falseMatchRate"] is None


def test_no_errors_in_a_small_set_do_not_show_a_low_error_rate():
    assert upper_bound(0, 300) == pytest.approx(0.01)
    assert upper_bound(0, 3000) == pytest.approx(0.001)
    assert upper_bound(0, 2) == 1.0
    assert upper_bound(0, 0) is None
    # One error in 100: the true rate may well be several per cent.
    assert 0.04 < upper_bound(1, 100) < 0.07


def test_suggests_the_lowest_pass_threshold_that_meets_the_target():
    genuine = [0.52, 0.61, 0.75]
    impostor = [0.05, 0.12, 0.31]

    suggested = suggest_thresholds(genuine, impostor, target_fmr=0.001)

    # Just above the best score of two different people, and nobody is wrongly told "no match".
    assert suggested["match"] == 0.32
    assert suggested["review"] == 0.32
    assert suggested["falseMatchRateAtMatch"] == 0
    assert suggested["falseNonMatchRateAtMatch"] == 0
    # Three comparisons say nothing about one in a thousand.
    assert suggested["supported"] is False
    assert suggested["reason"] == "too-few-comparisons-for-target"
    assert suggested["comparisonsNeeded"] == 3000


def test_review_threshold_stays_below_the_weakest_pair_of_the_same_person():
    suggested = suggest_thresholds([0.22, 0.6], [0.1, 0.35], target_fmr=0.001)

    assert suggested["match"] == 0.36
    assert suggested["review"] == 0.22
    assert suggested["falseNonMatchRateAtMatch"] == 0.5


def test_a_large_clean_set_backs_the_target():
    suggested = suggest_thresholds([0.6] * 50, [0.1] * 3000, target_fmr=0.001)

    assert suggested["supported"] is True and suggested["reason"] is None


def test_a_target_that_tolerates_some_false_matches_gives_a_lower_threshold():
    impostor = [0.1] * 99 + [0.5]

    assert suggest_thresholds([0.7], impostor, target_fmr=0.001)["match"] == 0.51
    assert suggest_thresholds([0.7], impostor, target_fmr=0.01)["match"] == 0.11


def test_nothing_is_suggested_without_both_kinds_of_pairs():
    assert suggest_thresholds([0.6], [], 0.001)["match"] is None
    assert suggest_thresholds([], [0.1], 0.001)["reason"] == "not-enough-pairs"


def test_reading_is_scored_on_the_expected_fields_only():
    identity = {"surname": "Eriksson", "givenNames": "ANNA  MARIA", "birthDate": "1974-08-12", "sex": "F"}
    expected = {"surname": "ERIKSSON", "givenNames": "Anna Maria", "birthDate": "1974-08-21", "documentNumber": "L898902C3"}

    assert score_reading(identity, expected) == {
        "surname": True,
        "givenNames": True,
        "birthDate": False,
        "documentNumber": False,
    }


@pytest.fixture()
def test_folder(tmp_path, passport_page, selfie, stranger):
    anna = tmp_path / "anna"
    anna.mkdir()
    cv2.imwrite(str(anna / "document.png"), passport_page)
    cv2.imwrite(str(anna / "selfie.png"), selfie)
    (anna / "expected.json").write_text(
        json.dumps({"surname": "ERIKSSON", "documentNumber": "L898902C3", "birthDate": "1974-08-12"})
    )
    other = tmp_path / "other"
    other.mkdir()
    cv2.imwrite(str(other / "selfie.png"), stranger)
    (other / "selfie_broken.jpg").write_bytes(b"not an image")
    return tmp_path


def test_measures_a_folder_end_to_end(test_folder):
    report = measure(test_folder)

    face = report["face"]
    assert report["people"] == 2
    assert face["genuineComparisons"] == 1 and face["impostorComparisons"] == 1
    assert face["genuineScores"]["lowest"] > 0.6 > face["impostorScores"]["highest"]
    assert face["suggested"]["supported"] is False
    assert report["reading"]["documents"] == 1 and report["reading"]["mrzValid"] == 1
    assert report["reading"]["fields"]["documentNumber"] == {"correct": 1, "of": 1}
    assert {"person": "other", "problem": "no-face-in-selfie_broken.jpg"} in report["problems"]

    assert all(entry["problem"] != "document-photo-not-readable" for entry in report["problems"])

    text = render(report)
    # Two people are no basis for thresholds, so none are offered to copy.
    assert "FACE_PASS_THRESHOLD=" not in text
    assert "FACE_THRESHOLDS_CALIBRATED=false" in text
    # Scores and names of folders, nothing read from a document.
    assert "ERIKSSON" not in json.dumps(report) and "L898902C3" not in text


def test_thresholds_are_offered_only_when_the_test_set_backs_them():
    report = {
        "people": 60,
        "face": {
            "genuineComparisons": 60,
            "impostorComparisons": 3540,
            "genuineScores": None,
            "impostorScores": None,
            "table": [],
            "targetFalseMatchRate": 0.001,
            "suggested": suggest_thresholds([0.6] * 60, [0.1] * 3540, 0.001),
        },
        "reading": {"documents": 0, "mrzFound": 0, "mrzValid": 0, "barcode": 0, "noIdentity": 0, "fields": {}},
        "problems": [],
    }

    text = render(report)

    assert "Suggested: FACE_PASS_THRESHOLD=0.11  FACE_REVIEW_THRESHOLD=0.11" in text
    assert "FACE_THRESHOLDS_CALIBRATED=true" in text


def test_a_document_that_cannot_be_read_is_reported(tmp_path):
    person = tmp_path / "carl"
    person.mkdir()
    (person / "document.jpg").write_bytes(b"not an image")

    assert measure(tmp_path)["problems"] == [
        {"person": "carl", "problem": "document-photo-not-readable"}
    ]


def test_command_writes_the_report(test_folder, tmp_path_factory, capsys):
    target = tmp_path_factory.mktemp("out") / "report.json"

    assert main([str(test_folder), "--json", str(target)]) == 0
    assert "Face match" in capsys.readouterr().out
    assert json.loads(target.read_text())["people"] == 2
    assert main([str(test_folder / "missing")]) == 2
