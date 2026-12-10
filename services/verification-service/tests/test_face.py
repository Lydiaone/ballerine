from pathlib import Path

import cv2
import numpy as np
import pytest

from app.config import Settings, settings
from app.face import ALIGNED_SIZE, Face, FaceEngine, decide, merge_faces


@pytest.fixture(scope="module")
def engine():
    return FaceEngine(settings.models_dir)


def face(x, y, size, score):
    return Face(box=(x, y, size, size), landmarks=np.zeros((5, 2), np.float32), score=score)


def test_merge_keeps_one_detection_per_face_largest_first():
    merged = merge_faces([face(10, 10, 100, 0.8), face(12, 11, 98, 0.9), face(300, 40, 50, 0.7)])
    assert [(f.box[0], f.score) for f in merged] == [(12, 0.9), (300, 0.7)]


def test_decision_bands():
    bands = Settings(face_pass_threshold=0.4, face_review_threshold=0.25)
    assert [decide(value, bands) for value in (0.4, 0.39, 0.25, 0.24)] == [
        "match", "review", "review", "no-match",
    ]


def test_detects_and_aligns_a_face(engine, portrait):
    faces = engine.detect(portrait)
    assert len(faces) == 1
    eye_on_left, eye_on_right, nose, mouth_left, mouth_right = faces[0].landmarks
    assert eye_on_left[0] < nose[0] < eye_on_right[0] and mouth_left[0] < mouth_right[0]
    aligned = engine.align(portrait, faces[0])
    assert aligned.shape == (ALIGNED_SIZE, ALIGNED_SIZE, 3)
    # After alignment the same detector finds the eyes where the recogniser expects them.
    again = engine.detect(cv2.resize(aligned, (448, 448)))[0].landmarks / 4
    assert np.abs(again[:2] - [[38.3, 51.7], [73.5, 51.5]]).max() < 6


def test_same_person_matches_across_size_lighting_and_blur(engine, selfie, passport_page):
    result = engine.match(selfie, passport_page, settings)
    assert result["issues"] == []
    assert result["decision"] == "match" and result["similarity"] > 0.6
    assert result["document"]["faces"] == 1 and result["selfie"]["faceSize"] >= 96


def test_embedding_matches_the_reference(engine, portrait):
    # Pins the recogniser's input handling (colour order, scaling, alignment). The reference was
    # produced by this pipeline after its colour order and scaling were checked against the
    # model; swapping red and blue lowers this similarity to about 0.92.
    reference = np.load(Path(__file__).parent / "data" / "astronaut_embedding.npy")
    embedding = engine.embed(engine.align(portrait, engine.detect(portrait)[0]))
    assert float(np.dot(embedding, reference)) > 0.995
    wrong = engine.embed(engine.align(portrait, engine.detect(portrait)[0])[:, :, ::-1].copy())
    assert float(np.dot(wrong, reference)) < 0.97


def test_a_different_person_does_not_match(engine, stranger, passport_page):
    # A pipeline that scores everyone alike would pass the same-person test above.
    result = engine.match(stranger, passport_page, settings)
    assert result["selfie"]["faces"] == 1 and result["issues"] == []
    assert result["decision"] == "no-match" and result["similarity"] < 0.2


@pytest.mark.parametrize("turn", [cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_180, cv2.ROTATE_90_COUNTERCLOCKWISE])
def test_a_sideways_or_upside_down_photo_still_matches(engine, selfie, passport_page, turn):
    upright = engine.match(selfie, passport_page, settings)["similarity"]
    for result in (
        engine.match(selfie, cv2.rotate(passport_page, turn), settings),
        engine.match(cv2.rotate(selfie, turn), passport_page, settings),
    ):
        assert result["decision"] == "match"
        assert abs(result["similarity"] - upright) < 0.05
    turned = engine.match(selfie, cv2.rotate(passport_page, turn), settings)["document"]
    assert turned["rotation"] in (90, 180, 270) and turned["faceSize"] > 100


def test_both_photos_turned_differently_still_match(engine, selfie, passport_page):
    result = engine.match(
        cv2.rotate(selfie, cv2.ROTATE_180), cv2.rotate(passport_page, cv2.ROTATE_90_CLOCKWISE), settings
    )
    assert result["decision"] == "match" and result["similarity"] > 0.9
    assert (result["selfie"]["rotation"], result["document"]["rotation"]) == (180, 270)


@pytest.mark.parametrize("turn", [cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_180, cv2.ROTATE_90_COUNTERCLOCKWISE])
def test_a_turned_photo_of_a_different_person_scores_as_low_as_an_upright_one(
    engine, stranger, passport_page, turn
):
    # Wrongly oriented crops of two people can resemble each other; orientation must be settled
    # per image, not by taking the best-scoring combination.
    upright = engine.match(stranger, passport_page, settings)["similarity"]
    for result in (
        engine.match(cv2.rotate(stranger, turn), passport_page, settings),
        engine.match(cv2.rotate(stranger, turn), cv2.rotate(passport_page, turn), settings),
    ):
        assert result["decision"] == "no-match"
        assert abs(result["similarity"] - upright) < 0.05


def test_no_face_is_imagined_in_a_turned_copy_of_a_picture_without_one(engine, passport_page):
    from skimage import data

    cat = cv2.cvtColor(data.cat(), cv2.COLOR_RGB2BGR)
    for scale in (1, 2):
        picture = cv2.resize(cat, None, fx=scale, fy=scale)
        # The detector does report a weak "face" in turned copies of this picture.
        turned = [engine.detect(cv2.rotate(picture, code)) for code in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_180)]
        assert scale != 1 or any(turned)
        result = engine.match(picture, passport_page, settings)
        assert result["decision"] == "unusable" and result["issues"] == ["no-face-in-selfie"]


def test_a_face_cut_out_of_the_frame_is_unusable_not_a_rejection(engine, selfie, passport_page):
    cut = selfie[int(selfie.shape[0] * 0.35) :]
    result = engine.match(cut, passport_page, settings)
    assert result["decision"] == "unusable" and result["similarity"] is None


def test_an_uncertain_face_is_kept_upright_and_sent_to_a_person(engine, selfie, passport_page):
    cut = selfie[int(selfie.shape[0] * 0.25) :]
    result = engine.match(cut, passport_page, settings)
    assert result["selfie"]["rotation"] == 0 and result["selfie"]["confident"] is False
    assert "uncertain-face-in-selfie" in result["issues"]
    # The same person, but a cut-off face compares badly. That must not read as a rejection.
    assert result["similarity"] < settings.face_review_threshold and result["decision"] == "review"


def test_nobody_is_rejected_on_an_uncertain_face(engine, selfie, stranger):
    cut = selfie[int(selfie.shape[0] * 0.25) :]
    result = engine.match(cut, stranger, settings)
    assert result["similarity"] < settings.face_review_threshold and result["decision"] == "review"


def test_two_people_in_the_selfie_is_never_passed_automatically(engine, selfie, passport_page):
    both = np.hstack([selfie, selfie])
    result = engine.match(both, passport_page, settings)
    assert result["selfie"]["faces"] == 2 and result["issues"] == ["several-faces-in-selfie"]
    assert result["decision"] == "review"


def test_a_tiny_document_portrait_is_never_passed_automatically(engine, selfie, portrait):
    card = np.full((600, 900, 3), 235, np.uint8)
    card[60:260, 60:260] = cv2.resize(portrait, (200, 200), interpolation=cv2.INTER_AREA)
    result = engine.match(selfie, card, settings)
    assert result["document"]["faces"] == 1 and result["document"]["faceSize"] < 48
    assert "document-face-too-small" in result["issues"] and result["decision"] != "match"


def test_images_without_a_face_are_unusable(engine, portrait):
    blank = np.full((400, 400, 3), 200, np.uint8)
    result = engine.match(blank, portrait, settings)
    assert result["decision"] == "unusable" and result["issues"] == ["no-face-in-selfie"]
    assert result["similarity"] is None


def test_a_small_selfie_face_is_never_passed_automatically(engine, portrait, passport_page):
    # The same picture on both sides, so the similarity is high, but the selfie face is under
    # the minimum size.
    result = engine.match(portrait, passport_page, settings)
    assert result["issues"] == ["selfie-face-too-small"]
    assert result["similarity"] > settings.face_pass_threshold and result["decision"] == "review"
