import cv2
import pytest
from fastapi.testclient import TestClient

from app.main import app

AUTH = {"Authorization": "Bearer test-token"}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as test_client:
        yield test_client


def jpeg(image) -> bytes:
    return cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tobytes()


def test_health_needs_no_token(client):
    assert client.get("/health").json()["status"] == "ok"


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}, {"Authorization": "test-token"}])
@pytest.mark.parametrize(
    ("path", "fields"), [("/v1/documents/read", ("image",)), ("/v1/faces/match", ("selfie", "document"))]
)
def test_endpoints_reject_missing_or_wrong_tokens(client, headers, path, fields, portrait):
    files = {field: ("a.jpg", jpeg(portrait), "image/jpeg") for field in fields}
    assert client.post(path, files=files, headers=headers).status_code == 401


def call_middleware(path, root_path="", headers=()):
    """Runs the token check alone. Returns the status it answered with, or "passed"."""
    import asyncio

    from app.main import TokenMiddleware

    sent = []

    async def receive():
        raise AssertionError("the request body was read")

    async def send(message):
        sent.append(message)

    async def application(scope, receive, send):
        sent.append({"status": "passed"})

    scope = {"type": "http", "method": "POST", "path": path, "root_path": root_path, "headers": list(headers)}
    asyncio.run(TokenMiddleware(application)(scope, receive, send))
    return sent[0]["status"]


def test_the_token_is_checked_before_any_of_the_body_is_read():
    assert call_middleware("/v1/faces/match") == 401
    good = [(b"authorization", b"Bearer test-token")]
    assert call_middleware("/v1/faces/match", headers=good) == "passed"


def test_everything_but_the_health_probe_needs_the_token_also_behind_a_root_path():
    assert call_middleware("/health") == "passed"
    assert call_middleware("/api/health", root_path="/api") == "passed"
    for path, root in [("/api/v1/documents/read", "/api"), ("/anything/else", ""), ("/health/x", ""), ("/api/health", "")]:
        assert call_middleware(path, root_path=root) == 401


def test_an_oversized_body_is_refused_even_when_each_image_is_within_its_limit(client):
    image = b"\xff\xd8\xff" + b"0" * (11 * 1024 * 1024)
    files = {
        "image": ("a.jpg", image, "image/jpeg"),
        "back": ("b.jpg", image, "image/jpeg"),
        "extra": ("c.bin", b"0" * (5 * 1024 * 1024), "application/octet-stream"),
    }
    assert client.post("/v1/documents/read", files=files, headers=AUTH).status_code == 413


def test_a_long_thin_image_is_refused_not_an_error(client):
    import numpy as np

    strip = cv2.imencode(".png", np.full((40, 20000, 3), 120, np.uint8))[1].tobytes()
    files = {"image": ("s.png", strip, "image/png")}
    assert client.post("/v1/documents/read", files=files, headers=AUTH).status_code == 422


def test_reads_an_id_card_from_both_sides(client, passport_page):
    front = passport_page.copy()
    front[760:] = front[0, 0]  # Hide the MRZ on the front...
    back = passport_page.copy()
    back[:760] = back[0, 0]  # ...and everything but the MRZ on the back.
    files = {"image": ("f.jpg", jpeg(front), "image/jpeg"), "back": ("b.jpg", jpeg(back), "image/jpeg")}
    body = client.post("/v1/documents/read", files=files, headers=AUTH).json()
    assert body["mrz"]["side"] == "back" and body["identity"]["documentNumber"] == "L898902C3"
    assert body["portrait"]["faces"] == 1
    assert {line["side"] for line in body["text"]} == {"front", "back"}


def test_reads_a_document(client, passport_page):
    files = {"image": ("page.jpg", jpeg(passport_page), "image/jpeg")}
    body = client.post("/v1/documents/read", files=files, headers=AUTH).json()
    assert body["identity"]["source"] == "mrz"
    assert body["identity"]["documentNumber"] == "L898902C3"
    assert body["portrait"]["faces"] == 1
    checks = {check["name"]: check["result"] for check in body["checks"]}
    assert checks["mrz-check-digits"] == "pass" and checks["not-expired"] == "fail"


def test_matches_faces(client, selfie, passport_page):
    files = {
        "selfie": ("selfie.jpg", jpeg(selfie), "image/jpeg"),
        "document": ("page.jpg", jpeg(passport_page), "image/jpeg"),
    }
    body = client.post("/v1/faces/match", files=files, headers=AUTH).json()
    assert body["decision"] == "match"
    assert body["thresholds"]["calibrated"] is False


def test_rejects_files_that_are_not_images_and_names_the_field(client, portrait):
    files = {"image": ("x.jpg", b"not an image", "image/jpeg")}
    response = client.post("/v1/documents/read", files=files, headers=AUTH)
    assert response.status_code == 422 and response.json()["detail"].startswith("image:")
    files = {"selfie": ("s.jpg", jpeg(portrait), "image/jpeg"), "document": ("d.jpg", b"x", "image/jpeg")}
    response = client.post("/v1/faces/match", files=files, headers=AUTH)
    assert response.status_code == 422 and response.json()["detail"].startswith("document:")


def test_a_sliver_image_is_refused_not_an_error(client):
    import numpy as np

    sliver = cv2.imencode(".png", np.full((1, 2600, 3), 120, np.uint8))[1].tobytes()
    files = {"selfie": ("s.png", sliver, "image/png"), "document": ("d.png", sliver, "image/png")}
    assert client.post("/v1/faces/match", files=files, headers=AUTH).status_code == 422


def test_the_service_refuses_to_start_without_a_token(monkeypatch):
    from app import main

    monkeypatch.setattr(main, "settings", type(main.settings)(api_token=""))
    with pytest.raises(RuntimeError):
        with TestClient(main.app):
            pass


def test_an_unexpected_error_is_answered_and_logged_by_its_kind_only(client, portrait, monkeypatch, caplog):
    import app.main as main

    def fail(*_args, **_kwargs):
        raise ValueError("decoded text: ERIKSSON ANNA MARIA L898902C3")

    monkeypatch.setattr(main, "read_document", fail)
    with caplog.at_level("ERROR"):
        response = client.post(
            "/v1/documents/read", files={"image": ("a.jpg", jpeg(portrait), "image/jpeg")}, headers=AUTH
        )

    assert response.status_code == 500
    assert response.json() == {"detail": "Internal error."}
    assert "ValueError" in caplog.text
    assert "ERIKSSON" not in caplog.text and "ERIKSSON" not in response.text
