"""Private CPU-only catalogue segmentation. Cloud Run IAM authorizes callers."""
import io
import warnings

import numpy as np
from flask import Flask, request, send_file
from PIL import Image, UnidentifiedImageError

from guided_catalog import segment_catalog

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 9 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 1600 * 1600


@app.post("/cutout")
def cutout():
    if request.mimetype != "application/octet-stream":
        return "", 415
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(request.get_data(cache=False))) as src:
                if (src.format not in ("JPEG", "PNG")
                        or getattr(src, "n_frames", 1) != 1
                        or not (64 <= min(src.size) <= max(src.size) <= 1600)
                        or src.getexif().get(274, 1) != 1):
                    return "", 422
                rgb = src.convert("RGB")
                alpha, _ = segment_catalog(np.asarray(rgb), advisory=True)
        rgb.putalpha(Image.fromarray(alpha))
        out = io.BytesIO()
        rgb.save(out, format="PNG")
        out.seek(0)
        return send_file(out, mimetype="image/png", max_age=0)
    except (ValueError, Image.DecompressionBombError,
            Image.DecompressionBombWarning, OSError, UnidentifiedImageError):
        return "", 422
