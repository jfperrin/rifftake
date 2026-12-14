"""Locate candidate frets in videos that have no legible tab overlay."""
import json
from pathlib import Path
import subprocess
import sys
from contextlib import ExitStack

import cv2
import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

from backend.fretboard import detect_fretboard
from backend.visual_tab import FORMATS, MAX_SECONDS

WIDTH, HEIGHT, FPS = 1280, 720, 12


def observe(board, tips, time):
    """Only keep fingertips on the neck. Pixel Y is a weak clue during bends."""
    candidates = []
    for x, y, score in tips.values():
        fret, string = board.locate(x, y)
        if .5 <= fret <= 24.5 and -1 <= string <= 6.25 and .4 <= score <= 1:
            candidates.append([round(fret, 2), round(string, 2), round(float(score), 2)])
    # Allow a margin for a vibrating or bent string, but reject a hand
    # entirely outside the fretboard, even if a single tip grazes the edge.
    if not any(-.5 <= s <= 5.5 for _, s, _ in candidates) or board.confidence < .55:
        return None
    return dict(time=round(time, 3), confidence=round(board.confidence, 2), points=candidates)


def frames(path):
    # Decode once and stream RGB frames through a pipe. Never let the decoder
    # resolve playlists, arbitrary protocols or external references.
    command = [
        get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
        '-format_whitelist', FORMATS, '-i', str(Path(path).resolve()), '-map', '0:v:0',
        '-an', '-t', str(MAX_SECONDS), '-vf',
        f'fps={FPS},scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease,'
        f'pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2',
        '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
    ]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            while data := proc.stdout.read(WIDTH * HEIGHT * 3):
                yield np.frombuffer(data, np.uint8).reshape(HEIGHT, WIDTH, 3)
            if proc.wait():
                raise ValueError('Impossible de lire la vidéo.')
        finally:
            if proc.poll() is None:
                proc.kill()


def scan(path):
    observations = []
    previous = None
    next_check = 0
    cv2.setNumThreads(1)
    with ExitStack() as context:
        tracker = None
        for index, frame in enumerate(frames(path)):
            # Search at 6 Hz while the neck is out of shot. Double the rate
            # after a match to resolve quick changes of hand position.
            if index < next_check:
                continue
            board = detect_fretboard(frame)
            if board is None or board.confidence < .55:
                if previous is None or index - previous[0] > 3:
                    next_check = index + 2
                continue
            if tracker is None:
                from backend.hands import HandTracker
                tracker = context.enter_context(HandTracker())
            # Keep the whole neck and a margin for the wrist. The region
            # follows the neck, including when a lesson overlay is absent.
            # A steeply angled neck can put the wrist well outside this
            # horizontal crop. Preserve the full hand context in that case.
            top, bottom = 0, HEIGHT
            if abs(board.axis[1]) < .4 * abs(board.axis[0]):
                ys = [board.point(fret, 2.5)[1] for fret in (1, 21)]
                top = max(0, round(min(ys)) - 175)
                bottom = min(HEIGHT, round(max(ys)) + 215)
            if bottom <= top:
                continue
            tips = tracker.detect(frame[top:bottom])
            translated = {i: (x, y + top, score) for i, (x, y, score) in tips.items()}
            observation = observe(board, translated, (index + .5) / FPS)
            if not observation:
                continue
            # Require a nearby frame with matching neck geometry. Keep the
            # measured timestamps, without inventing points in occluded frames.
            anchors = np.array([board.point(fret, 2.5) for fret in (5, 17)])
            if previous is not None:
                last, positions, candidate = previous
                if index - last <= 3 and np.linalg.norm(anchors - positions, axis=1).max() < WIDTH * .055:
                    if not observations or observations[-1] is not candidate:
                        observations.append(candidate)
                    observations.append(observation)
            previous = index, anchors, observation
    return observations if len(observations) >= 3 else []


if __name__ == '__main__':
    json.dump(scan(sys.argv[1]), sys.stdout, allow_nan=False)
