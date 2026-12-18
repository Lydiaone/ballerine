"""HTTP API of the verification service: document reading and face matching.

The service keeps nothing: images are analysed and discarded, and nothing about them is logged.
Uploads over 1 MB pass through a temporary file under /tmp while a request is handled, so /tmp
must be a memory-backed tmpfs (see README).
"""
import hmac
import logging
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from .config import settings
from .document import read_document
from .face import MODEL_NAME, FaceEngine
from .images import ImageError, ImageTooLarge, decode_image

state: dict = {}


@asynccontextmanager
async def lifespan(_: FastAPI):
    if not settings.api_token:
        raise RuntimeError("VERIFICATION_API_TOKEN must be set.")
    state["faces"] = FaceEngine(settings.models_dir)
    yield
    state.clear()


def _route_path(scope) -> str:
    """The request path as routes see it, without a deployment's root path."""
    path, root = scope["path"], scope.get("root_path", "")
    return path[len(root) :] if root and path.startswith(root) else path


class TokenMiddleware:
    """Rejects requests without the shared token before any of the request body is read.

    Everything except the health probe is protected, including routes added later.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and _route_path(scope) != "/health":
            sent = dict(scope["headers"]).get(b"authorization", b"")
            expected = f"Bearer {settings.api_token}".encode()
            if not settings.api_token or not hmac.compare_digest(sent, expected):
                response = JSONResponse({"detail": "Invalid or missing token."}, status_code=401)
                return await response(scope, receive, send)
        await self.app(scope, receive, send)


app = FastAPI(
    title="Verification service",
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    # Two images and the multipart framing; larger bodies are refused with 413.
    max_body_size=2 * settings.max_image_bytes + 64 * 1024,
)
class ErrorMiddleware:
    """Answers an unexpected error with 500 and logs only what kind of error it was.

    The default handler logs the whole traceback, and a library's message can quote what it
    decoded from a document.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        started = False

        async def tracking_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception as error:  # noqa: BLE001 - any error ends here, by its kind only
            logging.getLogger("verification").error(
                "Request failed: %s", type(error).__name__
            )
            if not started:
                response = JSONResponse({"detail": "Internal error."}, status_code=500)
                await response(scope, receive, send)


app.add_middleware(TokenMiddleware)
# Added last, so it is outside the others and sees every error.
app.add_middleware(ErrorMiddleware)


def _image(upload: UploadFile, field: str):
    # One byte more than the limit is enough to know the upload is too large.
    data = upload.file.read(settings.max_image_bytes + 1)
    try:
        return decode_image(data)
    except ImageTooLarge as error:
        raise HTTPException(status_code=413, detail=f"{field}: {error}") from None
    except ImageError as error:
        raise HTTPException(status_code=422, detail=f"{field}: {error}") from None


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "faceModel": MODEL_NAME}


@app.post("/v1/documents/read")
def documents_read(image: UploadFile = File(...), back: Optional[UploadFile] = File(None)) -> dict:
    """Reads the MRZ, barcodes and printed text of an identity document.

    `image` is the front (or the only page); `back` is the other side of a card, if any.
    """
    faces: FaceEngine = state["faces"]
    front = _image(image, "image")
    other = _image(back, "back") if back is not None else None
    return read_document(front, other, lambda picture: faces.describe(picture)[0])


@app.post("/v1/faces/match")
def faces_match(selfie: UploadFile = File(...), document: UploadFile = File(...)) -> dict:
    """Compares the face in a selfie with the portrait on a document photo."""
    faces: FaceEngine = state["faces"]
    return faces.match(_image(selfie, "selfie"), _image(document, "document"), settings)
