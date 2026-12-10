"""Verification service. Process-wide safety settings are applied before any library loads."""
import os

# Refuse to decode images with more pixels than this, whatever their file size: a few kilobytes
# of PNG can otherwise expand to gigabytes. OpenCV reads the limit when it is first imported.
os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", "25000000")
# The model runtime must not report anything to third parties. Read when it is first imported.
os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")
