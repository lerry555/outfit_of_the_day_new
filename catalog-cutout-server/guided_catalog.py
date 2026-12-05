"""Automatic GrabCut prompts for measured flat contrasting catalog backdrops."""
import cv2
import numpy as np


def catalog_prompts(rgb, advisory=False):
    height, width = rgb.shape[:2]
    if min(height, width) < 64 or max(height, width) > 1600:
        raise ValueError("unsupported catalog dimensions")
    frame = np.concatenate((rgb[:4].reshape(-1, 3), rgb[-4:].reshape(-1, 3),
                            rgb[:, :4].reshape(-1, 3), rgb[:, -4:].reshape(-1, 3)))
    background = np.median(frame, axis=0)
    distance = np.linalg.norm(rgb.astype(np.float32) - background, axis=2)
    noise = float(np.percentile(np.linalg.norm(frame - background, axis=1), 99))
    if not advisory and (noise > 22 or np.ptp(background) < 45):
        raise ValueError("border does not confirm a flat chromatic backdrop")
    near = max(12, noise * 1.8)
    far = max(58, near * 2.6)
    certain_fg = distance > far
    ys, xs = np.nonzero(certain_fg)
    if not 0.08 < len(xs) / distance.size < 0.82:
        raise ValueError("insufficient foreground evidence")
    if min(xs.min(), ys.min(), width - xs.max() - 1, height - ys.max() - 1) < 5:
        raise ValueError("foreground reaches the frame")
    x0, y0 = int(xs.min()) - 4, int(ys.min()) - 4
    x1, y1 = int(xs.max()) + 5, int(ys.max()) + 5
    negative = distance < near
    safe_fg = cv2.distanceTransform(certain_fg.astype(np.uint8), cv2.DIST_L2, 5)
    safe_bg = cv2.distanceTransform(negative.astype(np.uint8), cv2.DIST_L2, 5)
    positive_points, negative_points = [], []
    for a, b in zip(np.linspace(y0, y1, 7, dtype=int)[:-1], np.linspace(y0, y1, 7, dtype=int)[1:]):
        grid = np.linspace(x0, x1, 7, dtype=int)
        for c, d in zip(grid[:-1], grid[1:]):
            for confidence, points in ((safe_fg, positive_points), (safe_bg, negative_points)):
                region = confidence[a:b, c:d]
                y, x = np.unravel_index(region.argmax(), region.shape)
                if region[y, x] >= 4:
                    points.append([int(c+x), int(a+y)])
    if len(positive_points) < 8 or len(negative_points) < 2:
        raise ValueError("geometry cannot support confident anchors")
    labels = np.full(distance.shape, cv2.GC_BGD, np.uint8)
    labels[y0:y1, x0:x1] = np.where(distance[y0:y1, x0:x1] > near * 2,
                                  cv2.GC_PR_FGD, cv2.GC_PR_BGD)
    # High-confidence background seeds also retain enclosed gaps.
    labels[safe_bg >= 4] = cv2.GC_BGD
    for x, y in positive_points:
        cv2.circle(labels, (x, y), 2, cv2.GC_FGD, -1)
    for x, y in negative_points:
        cv2.circle(labels, (x, y), 2, cv2.GC_BGD, -1)
    return labels, {"bbox": [x0, y0, x1, y1], "positive": positive_points,
                    "negative": negative_points, "backgroundRgb": background.tolist()}


def segment_catalog(rgb, advisory=False):
    try:
        labels, prompts = catalog_prompts(rgb, advisory=advisory)
    except ValueError:
        if not advisory:
            raise
        height, width = rgb.shape[:2]
        # An inset is a bounded generic spatial prior, not a hand-drawn mask.
        # It is used only when reliable colour seeds cannot be obtained.
        margin = max(2, min(width,height)//32)
        labels = np.full((height,width),cv2.GC_BGD,np.uint8)
        labels[margin:height-margin,margin:width-margin]=cv2.GC_PR_FGD
        prompts={"bbox":[margin,margin,width-margin,height-margin],"positive":[],"negative":[],
                 "initialization":"INSET_SPATIAL_PRIOR"}
    else:
        prompts["initialization"]="MEASURED_COLOUR_SEEDS"
    cv2.grabCut(np.ascontiguousarray(rgb[:, :, ::-1]), labels, None,
                np.zeros((1, 65)), np.zeros((1, 65)), 2, cv2.GC_INIT_WITH_MASK)
    alpha = np.isin(labels, [cv2.GC_FGD, cv2.GC_PR_FGD]).astype(np.uint8) * 255
    return alpha, prompts
