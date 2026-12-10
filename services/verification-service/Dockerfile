FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    MODELS_DIR=/models \
    # Both are read when the libraries load. app/__init__.py sets the same defaults.
    OPENCV_IO_MAX_IMAGE_PIXELS=25000000 \
    ORT_DISABLE_TELEMETRY=1

WORKDIR /srv

COPY requirements.txt requirements-nodeps.txt ./
# FastMRZ lists PyMuPDF (AGPL-3.0) as a dependency but only imports it for PDF input, which this
# service does not accept. It is installed without dependencies so that PyMuPDF never ships.
RUN pip install -r requirements.txt \
    && pip install --no-deps -r requirements-nodeps.txt \
    && ! pip show pymupdf >/dev/null 2>&1

COPY scripts/fetch_models.py scripts/fetch_models.py
RUN python scripts/fetch_models.py /models

RUN useradd --system --uid 10001 --no-create-home verifier

FROM base AS dev
COPY requirements-dev.txt .
RUN pip install -r requirements-dev.txt
COPY app app
COPY tests tests
USER verifier
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]

FROM base AS prod
COPY app app
USER verifier
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4)"
# Requests are CPU-heavy and each holds its images in memory, so concurrency is capped.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--limit-concurrency", "16"]
