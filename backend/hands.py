"""Find the fretting hand in RGB frames of a right-handed guitar lesson."""

import hashlib
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np

MODEL = Path(__file__).resolve().parents[1] / ".models" / "hand_landmarker.task"
URL = ("https://storage.googleapis.com/mediapipe-models/hand_landmarker/"
       "hand_landmarker/float16/1/hand_landmarker.task")
DIGEST = "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1"
Tips = dict[int, tuple[float, float, float]]


def _verified(path: Path) -> bool:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == DIGEST


def ensure_model():
    if MODEL.is_file() and _verified(MODEL):
        return
    MODEL.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=MODEL.parent) as temp:
        file = Path(temp) / "download"
        with urllib.request.urlopen(URL, timeout=60) as response, file.open("wb") as target:
            shutil.copyfileobj(response, target, 1024**2)
        if not _verified(file):
            raise ValueError("Empreinte du modèle de suivi des doigts incorrecte.")
        file.replace(MODEL)


def _vision():
    # MediaPipe eagerly imports its optional recorder, which otherwise probes
    # the user's microphones and may block indefinitely on a headless server.
    skip_audio = "sounddevice" not in sys.modules
    if skip_audio:
        sys.modules["sounddevice"] = None
    try:
        import mediapipe as mp
        return mp
    finally:
        if skip_audio:
            sys.modules.pop("sounddevice", None)


class HandTracker:
    """Reusable CPU detector. Supply the entire frame width, including any
    vertical crop used to calibrate the fretboard. Each frame is independent
    so seeking, skipped frames and edits cannot carry stale positions forward.
    """

    def __init__(self):
        ensure_model()
        self.mp = _vision()
        vision = self.mp.tasks.vision
        options = vision.HandLandmarkerOptions(
            base_options=self.mp.tasks.BaseOptions(model_asset_path=str(MODEL)),
            num_hands=2, min_hand_detection_confidence=0.28, min_hand_presence_confidence=0.35,
        )
        self.model = vision.HandLandmarker.create_from_options(options)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.model.close()

    def detect(self, rgb: np.ndarray) -> Tips:
        """Map index=1 through little finger=4 to (x, y, reliability) in pixels.

        Reliability in [0, 1] measures evidence for a visible fingertip on
        the correct hand. It does not assert contact with a particular string.
        """
        height, width = rgb.shape[:2]
        # Prioritise the neck side. The hand over the pickups is often larger,
        # and a wide teaching-video crop can otherwise obscure the smaller hand.
        for left in (round(width * 0.275), 0):
            image = self.mp.Image(
                image_format=self.mp.ImageFormat.SRGB,
                data=np.ascontiguousarray(rgb[:, left:]),
            )
            result = self.model.detect(image)
            candidates = []
            for labels, points in zip(result.handedness, result.hand_landmarks):
                label = labels[0]
                if label.category_name != "Left" or label.score < 0.6:
                    continue
                xy = np.array([(left + p.x * (width - left), p.y * height) for p in points])
                if xy[9, 0] < width * 0.30:
                    continue
                palm = np.linalg.norm(xy[5] - xy[17])
                if not 0.018 * width < palm < 0.30 * width:
                    continue
                tips = {}
                for finger, k in enumerate((8, 12, 16, 20), start=1):
                    x, y = xy[k]
                    if not (left <= x < width and 0 <= y < height):
                        continue
                    # Handedness is a hand-level score. Foreshortened or
                    # implausibly long terminal segments make a tip less useful.
                    ratio = np.linalg.norm(xy[k] - xy[k - 1]) / palm
                    quality = min(1.0, ratio / 0.15, 0.55 / max(ratio, 1e-6))
                    tips[finger] = float(x), float(y), round(float(label.score * quality), 3)
                if tips:
                    candidates.append(tips)
            if candidates:
                return max(candidates, key=lambda tips: sum(tip[2] for tip in tips.values()))
        return {}
