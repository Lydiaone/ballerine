"""Face detection, alignment and 1:1 comparison (selfie against the portrait on a document)."""
import threading
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

from .config import Settings

# This service handles identity data and must not report anything to third parties. Telemetry
# is already switched off by environment variable (app/__init__.py); this is a second guard.
ort.disable_telemetry_events()

DETECTOR_FILE = "face_detection_yunet_2023mar.onnx"
RECOGNISER_FILE = "auraface_v1.onnx"
MODEL_NAME = "auraface-v1"

# Where the eyes, nose tip and mouth corners sit in the 112x112 crop that ArcFace-type models
# are trained on. The order matches the detector's landmarks: the eye and mouth corner on the
# left of the image come first.
ALIGNED_SIZE = 112
ALIGNED_LANDMARKS = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)

# The detector is most reliable for faces of roughly 20 to 300 pixels, so each image is searched
# at several sizes: a selfie's face is found in the small copy, a document portrait in a large one.
_DETECTION_SIDES = (480, 960, 1920)
_DETECTION_SCORE = 0.6
_DUPLICATE_OVERLAP = 0.4

# Faces smaller than this (shorter side of the box, in pixels) are too coarse to compare reliably.
MIN_SELFIE_FACE = 96
MIN_DOCUMENT_FACE = 48
# A second face at least this large relative to the main one makes a selfie ambiguous.
_SECOND_FACE_RATIO = 0.3
# A face found with at least this detector score is taken as real and upright. In tests, faces
# the detector "found" in wrongly oriented or face-less pictures scored 0.60 to 0.87, and real
# upright faces 0.91 to 0.95.
_CONFIDENT_SCORE = 0.9
# A turned copy of the image must also beat the image as given by this much to be used instead.
_TURN_MARGIN = 0.05
# The clockwise turns tried when the face in the image as given is not found with confidence.
_ROTATIONS = (
    (90, cv2.ROTATE_90_CLOCKWISE),
    (180, cv2.ROTATE_180),
    (270, cv2.ROTATE_90_COUNTERCLOCKWISE),
)


@dataclass(frozen=True)
class Face:
    box: tuple[float, float, float, float]  # x, y, width, height in image pixels
    landmarks: np.ndarray  # 5 points, (x, y)
    score: float

    @property
    def size(self) -> float:
        return min(self.box[2], self.box[3])

    @property
    def area(self) -> float:
        return self.box[2] * self.box[3]


def _overlap(a: Face, b: Face) -> float:
    ax, ay, aw, ah = a.box
    bx, by, bw, bh = b.box
    width = min(ax + aw, bx + bw) - max(ax, bx)
    height = min(ay + ah, by + bh) - max(ay, by)
    if width <= 0 or height <= 0:
        return 0.0
    intersection = width * height
    return intersection / (a.area + b.area - intersection)


def merge_faces(faces: list[Face]) -> list[Face]:
    """Drops repeated detections of one face (found at several sizes); largest face first."""
    kept: list[Face] = []
    for face in sorted(faces, key=lambda f: f.score, reverse=True):
        if all(_overlap(face, other) < _DUPLICATE_OVERLAP for other in kept):
            kept.append(face)
    return sorted(kept, key=lambda f: f.area, reverse=True)


def decide(similarity: float, settings: Settings) -> str:
    if similarity >= settings.face_pass_threshold:
        return "match"
    if similarity >= settings.face_review_threshold:
        return "review"
    return "no-match"


class FaceEngine:
    def __init__(self, models_dir: Path):
        self._detector = cv2.FaceDetectorYN.create(
            str(models_dir / DETECTOR_FILE), "", (320, 320), _DETECTION_SCORE, 0.3, 5000
        )
        self._recogniser = ort.InferenceSession(
            str(models_dir / RECOGNISER_FILE), providers=["CPUExecutionProvider"]
        )
        self._input_name = self._recogniser.get_inputs()[0].name
        # The detector keeps per-call state, so calls are serialised.
        self._lock = threading.Lock()

    def detect(self, image: np.ndarray) -> list[Face]:
        height, width = image.shape[:2]
        longest = max(height, width)
        sides = sorted({min(side, longest) for side in _DETECTION_SIDES})
        faces: list[Face] = []
        for side in sides:
            scale = side / longest
            size = (max(1, round(width * scale)), max(1, round(height * scale)))
            resized = image if scale == 1 else cv2.resize(image, size, interpolation=cv2.INTER_AREA)
            with self._lock:
                self._detector.setInputSize((resized.shape[1], resized.shape[0]))
                _, found = self._detector.detect(resized)
            for row in found if found is not None else []:
                values = row.astype(np.float32) / scale
                faces.append(
                    Face(
                        box=tuple(float(v) for v in values[:4]),
                        landmarks=values[4:14].reshape(5, 2),
                        score=float(row[14]),
                    )
                )
        return merge_faces(faces)

    def align(self, image: np.ndarray, face: Face) -> np.ndarray | None:
        """Rotates, scales and crops the face to the layout the recogniser expects."""
        matrix, _ = cv2.estimateAffinePartial2D(face.landmarks, ALIGNED_LANDMARKS, method=cv2.LMEDS)
        if matrix is None:
            return None
        return cv2.warpAffine(image, matrix, (ALIGNED_SIZE, ALIGNED_SIZE), borderValue=0)

    def embed(self, aligned: np.ndarray) -> np.ndarray:
        blob = cv2.dnn.blobFromImage(
            aligned,
            scalefactor=1 / 127.5,
            size=(ALIGNED_SIZE, ALIGNED_SIZE),
            mean=(127.5, 127.5, 127.5),
            swapRB=True,
        )
        embedding = self._recogniser.run(None, {self._input_name: blob})[0][0]
        return embedding / np.linalg.norm(embedding)

    def _view(self, image: np.ndarray, rotation: int) -> tuple[dict, np.ndarray | None]:
        """Summary and aligned crop of the main face of an image already turned by `rotation`."""
        faces = self.detect(image)
        aligned = self.align(image, faces[0]) if faces else None
        if aligned is None:
            return {"faces": 0}, None
        main = faces[0]
        sharpness = cv2.Laplacian(cv2.cvtColor(aligned, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
        summary = {
            "faces": len(faces),
            "faceSize": round(main.size),
            "detectionScore": round(main.score, 3),
            "confident": main.score >= _CONFIDENT_SCORE,
            "sharpness": round(float(sharpness), 1),
            # Clockwise turn, in degrees, that was applied to see the face upright.
            "rotation": rotation,
            # A second face of comparable size: the picture shows more than one person.
            "severalFaces": len(faces) > 1 and faces[1].area >= main.area * _SECOND_FACE_RATIO,
        }
        return summary, aligned

    def _best_view(self, image: np.ndarray) -> tuple[dict, np.ndarray | None]:
        """The main face in the orientation in which the detector is most confident.

        A photo can arrive sideways or upside down. The detector still reports a face then, with
        a lower score and meaningless landmarks, and comparing such a crop gives a confident but
        wrong result. Two wrongly oriented crops can even resemble each other, so the orientation
        is settled here, per image and before any comparison, never by picking the best match.
        """
        best = self._view(image, 0)
        score = best[0].get("detectionScore", 0.0)
        if score >= _CONFIDENT_SCORE:
            return best
        # A turned copy is used only when the detector is confident in it and it is clearly
        # better than the image as given. Otherwise the image as given stands: a weak face in a
        # turned copy is more likely imagined than real.
        bar = max(_CONFIDENT_SCORE, score + _TURN_MARGIN)
        for degrees, code in _ROTATIONS:
            view = self._view(cv2.rotate(image, code), degrees)
            if view[1] is not None and view[0]["detectionScore"] >= bar:
                best, bar = view, view[0]["detectionScore"]
        return best

    def describe(self, image: np.ndarray) -> tuple[dict, np.ndarray | None]:
        """Finds the main face of an image. Returns its summary and its embedding (or None)."""
        summary, aligned = self._best_view(image)
        return summary, (self.embed(aligned) if aligned is not None else None)

    def match(self, selfie: np.ndarray, document: np.ndarray, settings: Settings) -> dict:
        selfie_summary, selfie_embedding = self.describe(selfie)
        document_summary, document_embedding = self.describe(document)

        result = {
            "decision": "unusable",
            "similarity": None,
            "issues": [],
            "thresholds": {
                "match": settings.face_pass_threshold,
                "review": settings.face_review_threshold,
                "calibrated": settings.face_thresholds_calibrated,
            },
            "model": MODEL_NAME,
            "selfie": selfie_summary,
            "document": document_summary,
        }
        if selfie_embedding is None:
            result["issues"].append("no-face-in-selfie")
        if document_embedding is None:
            result["issues"].append("no-face-in-document")
        if selfie_embedding is None or document_embedding is None:
            return result

        similarity = float(np.dot(selfie_embedding, document_embedding))
        decision = decide(similarity, settings)
        # A document often shows the portrait twice (main and ghost image); only a selfie with
        # two people is ambiguous.
        if selfie_summary["severalFaces"]:
            result["issues"].append("several-faces-in-selfie")
        if selfie_summary["faceSize"] < MIN_SELFIE_FACE:
            result["issues"].append("selfie-face-too-small")
        if document_summary["faceSize"] < MIN_DOCUMENT_FACE:
            result["issues"].append("document-face-too-small")
        uncertain = [
            f"uncertain-face-in-{name}"
            for name, summary in (("selfie", selfie_summary), ("document", document_summary))
            if not summary["confident"]
        ]
        result["issues"] += uncertain
        # An automatic pass is only given on clean inputs, and nobody is rejected on a face the
        # detector was unsure of (it may be turned, cut off or not a face): those go to a person.
        if (result["issues"] and decision == "match") or (uncertain and decision == "no-match"):
            decision = "review"
        result["similarity"] = round(similarity, 4)
        result["decision"] = decision
        return result
