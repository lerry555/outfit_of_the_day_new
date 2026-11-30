#!/usr/bin/env python3
"""Local-only alpha preview for approved catalog photographs.

The input and output directories must live outside the Git repository. This
tool never touches Firebase: it consumes already downloaded local images and
creates transparent PNGs plus before/after review boards for a human review.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
import numpy as np
from rembg import new_session, remove


def parser() -> argparse.ArgumentParser:
    value = argparse.ArgumentParser(description="Local catalog alpha preview")
    value.add_argument("--input-dir", required=True, type=Path)
    value.add_argument("--output-dir", required=True, type=Path)
    value.add_argument("--start-index", type=int, default=0)
    value.add_argument("--count", type=int)
    return value


def checkerboard(size: tuple[int, int], square: int = 24) -> Image.Image:
    image = Image.new("RGBA", size, "#1A2320")
    draw = ImageDraw.Draw(image)
    for y in range(0, size[1], square):
        for x in range(0, size[0], square):
            if (x // square + y // square) % 2:
                draw.rectangle((x, y, x + square, y + square), fill="#24332D")
    return image


def contain(image: Image.Image, size: tuple[int, int]) -> Image.Image:
    copy = image.copy()
    copy.thumbnail(size, Image.Resampling.LANCZOS)
    surface = Image.new("RGBA", size, "#101815")
    offset = ((size[0] - copy.width) // 2, (size[1] - copy.height) // 2)
    surface.alpha_composite(copy, offset)
    return surface


def alpha_metrics(image: Image.Image) -> dict[str, object]:
    alpha = image.getchannel("A")
    values = list(alpha.get_flattened_data())
    transparent = sum(value == 0 for value in values)
    partial = sum(0 < value < 255 for value in values)
    bbox = alpha.point(lambda value: 255 if value > 16 else 0).getbbox()
    width, height = image.size
    touches_edge = bool(bbox and (bbox[0] == 0 or bbox[1] == 0 or bbox[2] == width or bbox[3] == height))
    coverage = 0.0
    if bbox:
        coverage = ((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / float(width * height)
    return {
        "hasAlpha": transparent > 0 or partial > 0,
        "transparentPixels": transparent,
        "partialAlphaPixels": partial,
        "alphaBoundingBox": bbox,
        "foregroundBoundingBoxCoverage": round(coverage, 5),
        "touchesImageEdge": touches_edge,
        "requiresManualReview": not bbox or touches_edge or coverage < 0.08,
    }


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def foreground_rgb_delta(original: Image.Image, result: Image.Image) -> float:
    """Checks that the local matte did not recolour opaque garment pixels."""
    original_rgb = np.asarray(original.convert("RGB"), dtype=np.int16)
    result_rgba = np.asarray(result.convert("RGBA"), dtype=np.int16)
    mask = result_rgba[:, :, 3] >= 240
    if not np.any(mask):
        return float("inf")
    return round(float(np.abs(original_rgb - result_rgba[:, :, :3])[mask].mean()), 4)


def review_board(original: Image.Image, cutout: Image.Image, caption: str) -> Image.Image:
    card_size = (600, 760)
    gap = 28
    title_height = 62
    board = Image.new("RGBA", (card_size[0] * 2 + gap, card_size[1] + title_height), "#07130E")
    original_panel = contain(original.convert("RGBA"), card_size)
    cutout_panel = checkerboard(card_size)
    cutout_copy = cutout.copy()
    cutout_copy.thumbnail(card_size, Image.Resampling.LANCZOS)
    cutout_panel.alpha_composite(cutout_copy, ((card_size[0] - cutout_copy.width) // 2, (card_size[1] - cutout_copy.height) // 2))
    board.alpha_composite(original_panel, (0, title_height))
    board.alpha_composite(cutout_panel, (card_size[0] + gap, title_height))
    draw = ImageDraw.Draw(board)
    font = ImageFont.load_default()
    draw.text((12, 16), f"ORIGINAL CATALOG — {caption}", fill="white", font=font)
    draw.text((card_size[0] + gap + 12, 16), "LOCAL ALPHA PREVIEW", fill="white", font=font)
    return board


def process(source: Path, output: Path, session) -> dict[str, object]:
    original = Image.open(source).convert("RGBA")
    result = remove(
        original,
        session=session,
        alpha_matting=True,
        alpha_matting_foreground_threshold=240,
        alpha_matting_background_threshold=10,
        alpha_matting_erode_size=10,
    ).convert("RGBA")
    if result.size != original.size:
        raise RuntimeError(f"DIMENSIONS_CHANGED:{source.name}")
    transparent_path = output / "transparent" / f"{source.stem}.png"
    preview_path = output / "preview" / f"{source.stem}_before_after.png"
    transparent_path.parent.mkdir(parents=True, exist_ok=True)
    preview_path.parent.mkdir(parents=True, exist_ok=True)
    result.save(transparent_path, format="PNG", optimize=True)
    review_board(original, result, source.stem).save(preview_path, format="PNG", optimize=True)
    metrics = alpha_metrics(result)
    rgb_delta = foreground_rgb_delta(original, result)
    metrics["foregroundMeanRgbDelta"] = rgb_delta
    metrics["dimensionsPreserved"] = result.size == original.size
    metrics["approvedForPublishing"] = bool(
        metrics["hasAlpha"]
        and metrics["transparentPixels"] > 0
        and metrics["dimensionsPreserved"]
        and not metrics["requiresManualReview"]
        and rgb_delta <= 8.0
    )
    return {
        "sourceFile": str(source),
        "sourceSha256": file_sha256(source),
        "transparentPreviewFile": str(transparent_path),
        "transparentSha256": file_sha256(transparent_path),
        "comparisonFile": str(preview_path),
        "sourceSize": list(original.size),
        "resultSize": list(result.size),
        **metrics,
    }


def main() -> None:
    args = parser().parse_args()
    input_dir = args.input_dir.resolve()
    output_dir = args.output_dir.resolve()
    if not input_dir.is_dir():
        raise RuntimeError("INPUT_DIRECTORY_MISSING")
    if output_dir.exists():
        raise RuntimeError("OUTPUT_DIRECTORY_ALREADY_EXISTS")
    files = sorted(
        path for path in input_dir.iterdir()
        if path.is_file() and path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
    )
    if args.start_index < 0 or (args.count is not None and args.count <= 0):
        raise RuntimeError("INVALID_BATCH_RANGE")
    end_index = len(files) if args.count is None else args.start_index + args.count
    files = files[args.start_index:end_index]
    if not files:
        raise RuntimeError("NO_SUPPORTED_INPUT_IMAGES")
    output_dir.mkdir(parents=True)
    session = new_session("isnet-general-use")
    rows = []
    for index, source in enumerate(files, start=1):
        rows.append(process(source, output_dir, session))
        # The operation is deliberately local and sequential so model state is
        # deterministic.  A progress signal makes a long private review
        # observable without treating partial output as publishable.
        print(f"LOCAL_ALPHA_SEGMENTED {index}/{len(files)} {source.stem}", flush=True)
    report = {
        "schemaVersion": "local-catalog-transparency-preview-v1",
        "localOnly": True,
        "sampleCount": len(rows),
        "manualReviewCount": sum(row["requiresManualReview"] for row in rows),
        "rows": rows,
    }
    (output_dir / "segment_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({
        "localOnly": True,
        "sampleCount": report["sampleCount"],
        "manualReviewCount": report["manualReviewCount"],
    }))


if __name__ == "__main__":
    main()
