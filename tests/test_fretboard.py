"""Geometric tests with a synthetic neck, no guitar video or hand model needed."""

import unittest

import cv2
import numpy as np

from backend.fretboard import detect_fretboard


def neck(angle, occluded=False, draw_edges=True, wires=True, octave=True, nut=False):
    """Draw independent fret wire positions and halfway inlays on a tapered neck."""
    frame = np.full((450, 1280, 3), 38, np.uint8)
    origin = np.array([1080., 160.])
    unit = np.array([-np.cos(angle), np.sin(angle)])
    across = np.array([unit[1], -unit[0]])
    distances = 900 * (1 - 2 ** (-np.arange(23) / 12))

    def point(distance, offset):
        result = origin + distance * unit + (60 + .026 * distance) * offset * across
        return tuple(np.rint(result).astype(int))

    if draw_edges:
        corners = np.array([point(0, -.5), point(distances[-1], -.5),
                            point(distances[-1], .5), point(0, .5)])
        cv2.fillConvexPoly(frame, corners, (210, 178, 95))
        if wires:
            for d in distances:
                cv2.line(frame, point(d, -.5), point(d, .5), (95, 80, 65), 2)
    else:
        frame[:] = 190
    if nut:
        cv2.line(frame, point(-4, -.5), point(-4, .5), (255, 255, 255), 8)
    for fret in (() if nut else (3, 5, 7, 9, 12, 15, 17, 19, 21)):
        if (occluded and fret in (7, 9, 15)) or (not octave and fret == 12):
            continue
        mid = np.mean(distances[fret-1:fret+1])
        for offset in ((-.2, .2) if fret == 12 else (0.,)):
            cv2.circle(frame, point(mid, offset), 4, (22, 12, 5), -1)
    if occluded:
        cv2.ellipse(frame, point(distances[8], .25), (65, 55), 0, 0, 360, (221, 175, 155), -1)
    expected = {(fret, string): point(np.mean(distances[fret-1:fret+1]), (2.5-string)/6)
                for fret in (1, 5, 7, 12, 17, 21) for string in (0, 1, 2, 3, 5)}
    return frame, expected


class FretboardTests(unittest.TestCase):
    def test_nut_and_wires_can_replace_round_inlays(self):
        frame, points = neck(.24, nut=True, occluded=True)
        board = detect_fretboard(frame)
        self.assertIsNotNone(board)
        for string in (1, 3):
            np.testing.assert_allclose(board.locate(*points[5, string]), (5, string), atol=.3)
        blank, _ = neck(.24, nut=True, wires=False)
        self.assertIsNone(detect_fretboard(blank))

    def test_wire_spacing_and_string_order(self):
        for angle in (-.12, 0, .23, .57):
            with self.subTest(angle=angle):
                frame, points = neck(angle)
                board = detect_fretboard(frame)
                self.assertIsNotNone(board)
                self.assertGreater(board.confidence, .7)
                for (fret, string), pixel in points.items():
                    np.testing.assert_allclose(board.point(fret, string), pixel, atol=2)
                    np.testing.assert_allclose(board.locate(*pixel), (fret, string), atol=.13)

    def test_fingers_can_cover_multiple_dots(self):
        frame, points = neck(.19, occluded=True)
        board = detect_fretboard(frame)
        self.assertIsNotNone(board)
        np.testing.assert_allclose(board.locate(*points[7, 2]), (7, 2), atol=.15)
        # Keep out-of-bounds coordinates so the caller can reject distant hands.
        self.assertLess(board.locate(*board.point(11, -4))[1], -3)

    def test_no_calibration_without_neck_edges(self):
        frame, _ = neck(.15, draw_edges=False)
        self.assertIsNone(detect_fretboard(frame))
        self.assertIsNone(detect_fretboard(np.zeros_like(frame)))

    def test_dark_neck_and_stage_lighting(self):
        frame, points = neck(.18)
        dim = frame // 2
        dim[:20, 500:530] = 255
        for rgb in (255 - frame, dim):
            board = detect_fretboard(rgb)
            self.assertIsNotNone(board)
            np.testing.assert_allclose(board.locate(*points[12, 0]), (12, 0), atol=.2)

    def test_partial_neck_requires_octave_reference(self):
        frame, points = neck(.18)
        board = detect_fretboard(frame[:, 360:720])
        self.assertIsNotNone(board)
        x, y = points[17, 2]
        np.testing.assert_allclose(board.locate(x - 360, y), (17, 2), atol=.2)
        ambiguous, _ = neck(.18, octave=False)
        self.assertIsNone(detect_fretboard(ambiguous[:, 360:720]))

    def test_reject_inlays_and_edges_without_wires(self):
        frame, _ = neck(.15, wires=False)
        self.assertIsNone(detect_fretboard(frame))
