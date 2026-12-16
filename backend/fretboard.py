"""Image-space calibration of a right-handed guitar neck.

Circular inlays anchor fret numbers, metal fret wires verify the scale, and
the two outer edges give the width and taper needed for string positions.
Coordinates are relative to the supplied RGB frame, even when cropped.
"""
from dataclasses import dataclass
import math

import cv2
import numpy as np


# In equal temperament each semitone reduces the remaining length by a factor
# of 2**(1/12). Inlays sit halfway between the metal frets.
MARKERS = np.array([3, 5, 7, 9, 15, 17, 19, 21])
FRACTIONS = 1 - np.exp2((.5 - MARKERS) / 12)
OCTAVE = 1 - 2 ** (-11.5 / 12)
WIRES = 1 - np.exp2(-np.arange(23) / 12)


@dataclass(frozen=True)
class Fretboard:
    nut: np.ndarray
    axis: np.ndarray
    normal: np.ndarray
    width: np.ndarray
    confidence: float

    def point(self, fret: float, string: float) -> tuple[float, float]:
        """Pixels at a fret-space centre. The high E has string index 0."""
        p = 1 - 2 ** ((.5 - fret) / 12)
        spacing = (self.width[0] + p * self.width[1]) / 6
        x, y = self.nut + p * self.axis + (2.5 - string) * spacing * self.normal
        return float(x), float(y)

    def locate(self, x: float, y: float) -> tuple[float, float]:
        """Continuous fret and string indices, including for off-neck fingertips."""
        offset = np.array([x, y]) - self.nut
        p = (offset @ self.axis) / (self.axis @ self.axis)
        fret = .5 - 12 * math.log2(max(1e-4, 1 - p))
        spacing = max(1., (self.width[0] + p * self.width[1]) / 6)
        string = 2.5 - (offset @ self.normal) / spacing
        return float(fret), float(string)


def _dots(gray, bright, zoom, separate=False):
    h, w = gray.shape
    d = max(4, round(zoom * w / 160))
    # Top-hat finds white inlays on rosewood, black-hat finds dark ones on maple.
    kernel = np.ones((d * 2 + 1, d * 2 + 1), np.uint8)
    contrast = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT if bright else cv2.MORPH_BLACKHAT, kernel)
    if contrast.max() < 22:
        return np.empty((0, 2))
    if separate:
        # Hard side lighting can join the dots to string shadows. Split those
        # narrow connections with a disk smaller than the inlay.
        k = max(3, (d // 2) * 2 - 1)
        mask = cv2.morphologyEx((contrast > 100).astype(np.uint8), cv2.MORPH_OPEN,
                                cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    else:
        # Limit the influence of a bright spotlight elsewhere in the image.
        mask = (contrast > max(22, min(64, contrast.max() * .42))).astype(np.uint8)
        # A bright horizontal string can split a marker into two halves.
        vertical = np.ones((max(3, d // 4 * 2 - 1), 1), np.uint8)
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, vertical)
    _, _, stats, centres = cv2.connectedComponentsWithStats(mask)
    x, y, a, b, area = stats.T
    valid = (
        (a >= .55 * d) & (b >= .55 * d) & (a <= 1.85 * d) & (b <= 1.85 * d)
        & (area >= .55 * a * b) & (a >= .65 * b) & (b >= .65 * a)
        & (x > 0) & (x + a < w) & (y > 0) & (y + b < h)
    )
    return centres[valid]


def _axis(dots, w, zoom):
    # A close-up can contain markers from just one side of the octave.
    if not 5 <= len(dots) <= 64:
        return None
    dx, dy = (dots[:, None] - dots[None, :]).transpose(2, 0, 1)
    right, left = np.where((dx > .12 * w) & (np.abs(dy) < .8 * dx))
    if not len(right):
        return None
    i, j = np.triu_indices(len(FRACTIONS), k=2)
    a, b = FRACTIONS[i], FRACTIONS[j]
    scale = ((dots[left] - dots[right])[:, None, :] / (b - a).reshape(-1, 1)).reshape(-1, 2)
    start = (np.repeat(dots[right], a.size, axis=0)
             - np.tile(a.ravel(), len(right))[:, None] * scale)
    ok = (-scale[:, 0] > .35 * w * zoom) & (-scale[:, 0] < 1.3 * w * zoom)
    scale, start = scale[ok], start[ok]
    if not len(scale):
        return None
    predicted = start[:, None, :] + FRACTIONS[:, None] * scale[:, None, :]
    # The optional octave pair disambiguates similar sequences of successive
    # odd frets when a hand obscures several landmarks.
    octave = start + OCTAVE * scale
    shift = np.column_stack((scale[:, 1], -scale[:, 0])) * .0165
    predicted = np.concatenate((predicted, (octave - shift)[:, None], (octave + shift)[:, None]), axis=1)
    # OpenCV computes the nearest centre without building a 4-D residual array.
    dist, nearest = cv2.batchDistance(
        predicted.reshape(-1, 2).astype(np.float32), dots.astype(np.float32),
        cv2.CV_32F, normType=cv2.NORM_L2, K=1,
    )
    dist = dist.reshape(predicted.shape[:2])
    tolerance = np.linalg.norm(scale, axis=1, keepdims=True) * .008
    support = np.maximum(0, 1 - (dist / tolerance) ** 2)
    single = support[:, :-2] > 0
    both_sides = single[:, :4].any(1) & single[:, 4:].any(1)
    pair = (support[:, -2:] > 0).all(1)
    # Successive odd frets alone are ambiguous by multiples of two. Require
    # both octave dots if either half of the single-dot pattern is missing.
    enough = both_sides & (single.sum(1) >= 4) & ((support > 0).sum(1) >= 5)
    enough |= pair & (single.sum(1) >= 3)
    if not enough.any():
        return None
    best = np.argmax(enough * support.sum(1))
    chosen = dots[nearest.reshape(dist.shape)[best]]
    seen = chosen[:-2][single[best]]
    positions = FRACTIONS[single[best]]
    if pair[best]:
        seen = np.vstack((seen, chosen[-2:].mean(0)))
        positions = np.append(positions, OCTAVE)
    axis, nut = np.polyfit(positions, seen, 1)
    return nut, axis, float(support[best].mean())


def _width(rgb, nut, axis, normal):
    # Sample colour gradients along the two long edges. Fit the neck's taper
    # only to edges supported across many points, discarding hands and frets.
    length = np.linalg.norm(axis)
    p = np.linspace(.035, .695, 200)
    centre = nut + p[:, None] * axis
    guess = length * (.033 + .014 * p)
    offsets = np.arange(-8, 9) * length / 900
    distance = guess[:, None] + offsets
    slices = centre[None, :, None, :] + np.array([-1, 1])[:, None, None, None] * distance[:, :, None] * normal
    patch = cv2.remap(rgb, slices.reshape(-1, len(offsets), 2).astype(np.float32), None, cv2.INTER_LINEAR)
    diff = patch[:, 2:].astype(float) - patch[:, :-2]
    strength = np.linalg.norm(diff, axis=-1).reshape(2, len(p), -1)
    which = strength.argmax(2)
    in_frame = ((slices >= 1) & (slices < np.array(rgb.shape[1::-1]) - 1)).all((2, 3))
    valid = in_frame & (strength.max(2) > 24) & (which > 0) & (which < len(offsets) - 3)
    if valid.sum() < 70:
        return None
    targets = guess + offsets[which + 1]
    inds = np.broadcast_to(p, targets.shape)
    # Reject edge fragments unrelated to the two near-parallel board edges.
    for _ in range(2):
        fit = np.polyfit(inds[valid], targets[valid], 1)
        valid &= np.abs(targets - np.polyval(fit, inds)) < length * .0035
        if valid.sum() < 60 or min(valid.sum(1)) < 15:
            return None
    return fit[::-1] * 2, valid.sum() / in_frame.sum()


def _wire_support(gray, board):
    # Rectify narrow slices around the predicted wire positions. Across the
    # strings, a metal fret forms a ridge or trough relative to BOTH flanks.
    # Ignore areas outside the camera frame instead of treating padding as wood.
    p = WIRES[1:]
    centres = board.nut + p[:, None] * board.axis
    across = (board.width[0] + board.width[1] * p)[:, None] * np.linspace(-.36, .36, 15)
    along = np.diff(WIRES)[:, None] * np.linspace(-.4, .4, 25)
    grid = (centres[:, None, None] + across[:, :, None, None] * board.normal
            + along[:, None, :, None] * board.axis)
    visible = ((grid >= 1) & (grid < np.array(gray.shape[::-1]) - 1)).all((1, 2, 3))
    if visible.sum() < 5:
        return 0.
    strip = cv2.remap(gray, grid[visible].astype(np.float32).reshape(-1, 25, 2),
                      None, cv2.INTER_LINEAR).reshape(-1, 15, 25)
    profile = np.median(strip, axis=1)
    left, centre, right = profile[:, :4].mean(1), profile[:, 5:-5], profile[:, -4:].mean(1)
    bright = centre.max(1) - np.maximum(left, right)
    dark = np.minimum(left, right) - centre.min(1)
    hits = np.maximum(bright, dark) > 14
    return float(hits.mean()) if hits.sum() >= 4 else 0.


def _wire_scale(gray, origin, axis, across, size):
    """Find a scale length that explains a run of contracting fret spacings."""
    # Sample along the strings, using the observed angle of the nut to
    # compensate for a camera that isn't square to the face of the neck.
    x = np.arange(int(size * 12))
    strip = (origin + x[:, None, None] * axis
             + np.linspace(-.37, .37, 21)[None, :, None] * size * across)
    samples = cv2.remap(gray, strip.astype(np.float32), None, cv2.INTER_LINEAR).astype(float)
    radius = max(3, round(size * .065))
    left = np.roll(samples, radius, axis=0)
    right = np.roll(samples, -radius, axis=0)
    contrast = np.maximum(samples - np.maximum(left, right), np.minimum(left, right) - samples)
    # Use the median so strings and decorative inlays cannot pass as wires.
    profile = np.median(contrast, axis=1)
    peaks = np.flatnonzero((profile > 15) & (profile > np.roll(profile, 1))
                           & (profile >= np.roll(profile, -1)) & (x > size * .4))
    if not 8 <= len(peaks) <= 80:
        return None
    lengths = np.arange(round(size * 10), round(size * 18), 2)
    predicted = lengths[:, None] * WIRES[None, 1:15]
    distance = np.abs(predicted[..., None] - peaks).min(axis=2)
    weights = np.maximum(0, 1 - (distance / max(4, size * .07)) ** 2)
    best = weights.sum(axis=1).argmax()
    hits = weights[best] > 0
    if hits.sum() < 8 or hits[:5].sum() < 2 or weights[best].sum() < 6.5:
        return None
    return lengths[best], float(weights[best].mean())


def _from_nut(gray):
    """Close-ups with ornate inlays can instead be anchored by the nut."""
    h, w = gray.shape
    scale = 640 / w
    small = cv2.resize(gray, (640, round(h * scale)), interpolation=cv2.INTER_AREA)
    segments = cv2.createLineSegmentDetector(0).detect(small)[0]
    if segments is None:
        return None
    lines = segments.reshape(-1, 2, 2) / scale
    dx, dy = (lines[:, 1] - lines[:, 0]).T
    long = (np.abs(dx) > .17 * w) & (np.abs(dy) < .7 * np.abs(dx))
    if long.sum() < 2:
        return None
    slope = dy[long] / dx[long]
    x, y = lines[long, 0].T
    lengths = np.hypot(dx, dy)
    nuts = ((lengths > .042 * w) & (lengths < .14 * w) & (np.abs(dx) < .8 * np.abs(dy))
            & (lines[:, :, 0].min(axis=1) > .55 * w))
    for edge in lines[nuts]:
        a, b = sorted(edge, key=lambda p: p[1])
        center = (a + b) / 2
        size = np.linalg.norm(b - a)
        across = (b - a) / size
        # Both long edges must meet the ends of the nut and diverge
        # slightly toward the body. The headstock diverges the other way.
        height = y + (center[0] - x) * slope - center[1]
        top = np.argmin(abs(height + size / 2))
        bottom = np.argmin(abs(height - size / 2))
        taper = slope[top] - slope[bottom]
        if (abs(height[top] + size / 2) > .18 * size or abs(height[bottom] - size / 2) > .18 * size
                or not .008 < taper < .085):
            continue
        axis = np.array([-1., -.5 * (slope[bottom] + slope[top])])
        axis /= np.linalg.norm(axis)
        if abs(axis @ across) > .28:
            continue
        # Locate the fretboard side of a bright nut, regardless of which
        # edge the line detector returned. A thin fret is not a nut.
        offsets = np.arange(-round(.15 * size), round(.15 * size) + 1)
        strip = center + np.linspace(-.4, .4, 21)[:, None, None] * size * across + offsets[:, None] * axis
        profile = np.median(cv2.remap(gray, strip.astype(np.float32), None, cv2.INTER_LINEAR), axis=0)
        bright = offsets[profile >= profile.max() - 42]
        if profile.max() < 155 or len(bright) < 3 or bright[-1] - bright[0] > .14 * size:
            continue
        nut = center + axis * bright[-1]
        match = _wire_scale(gray, nut, axis, across, size)
        if match:
            length, support = match
            normal = np.array([axis[1], -axis[0]])
            width = np.array([size, taper * length * axis[0] ** 2])
            return Fretboard(nut, axis * length, normal, width, .4 + .55 * support)
    return None


def detect_fretboard(rgb: np.ndarray) -> Fretboard | None:
    """Return a frame-specific calibration, or None without adequate landmarks."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    if gray.max() - gray.min() < 22:
        return None
    for zoom, bright, separate in ((1, False, False), (1, True, False), (1, False, True),
                                   (2.25, False, False), (2.25, True, False)):
        dots = _dots(gray, bright, zoom, separate)
        result = _axis(dots, rgb.shape[1], zoom)
        if result is None:
            continue
        nut, axis, support = result
        normal = np.array([axis[1], -axis[0]]) / np.linalg.norm(axis)
        edges = _width(rgb, nut, axis, normal)
        if edges is None:
            continue
        width, strength = edges
        if separate and (support < .55 or strength < .5):
            continue
        board = Fretboard(nut, axis, normal, width, 0.)
        wires = _wire_support(gray, board)
        confidence = .65 * support + .20 * min(1., strength * 2) + .15 * wires
        if wires >= .4 and confidence >= .55:
            return Fretboard(nut, axis, normal, width, float(confidence))
    return _from_nut(gray)
