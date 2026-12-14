"""Position tracking tests that stay offline and use no personal video."""
import json
from dataclasses import replace
import unittest
from unittest.mock import patch

import numpy as np

from backend import position_scan, hands
from backend.fretboard import Fretboard


class Positions(unittest.TestCase):
    def setUp(self):
        self.board = Fretboard(np.array([1050., 300.]), np.array([-950., 0.]),
                              np.array([0., 1.]), np.array([55., 24.]), .96)

    def test_only_on_neck_points_are_retained(self):
        tips = {1: (*self.board.point(15, 1), .92),
                2: (*self.board.point(14, 8), .85),
                3: (*self.board.point(11, 0), .1)}
        result = position_scan.observe(self.board, tips, 12.827)
        self.assertEqual(result["points"], [[15., 1., .92]])
        self.assertEqual(result["time"], 12.827)
        json.dumps(result, allow_nan=False)
        self.assertIsNone(position_scan.observe(self.board, {}, .5))
        off_edge = {1: (*self.board.point(15, -.8), .9), 2: (*self.board.point(14, -2), .9)}
        self.assertIsNone(position_scan.observe(self.board, off_edge, .5))

    def test_recover_global_y_and_skip_missing_frames(self):
        image = np.zeros((720, 1280, 3), np.uint8)
        x, y = self.board.point(15, 1)
        with (patch.object(position_scan, 'frames', return_value=[image] * 4),
              patch.object(position_scan, 'detect_fretboard',
                           side_effect=[self.board, None, self.board, self.board]),
              patch.object(hands, 'HandTracker') as model):
            model.return_value.__enter__.return_value.detect.return_value = {1: (x, y - 125, .9)}
            result = position_scan.scan('test')
            self.assertEqual(len(result), 3)
            self.assertEqual(result[0]['points'], [[15., 1., .9]])
            self.assertAlmostEqual(result[1]['time'], 2.5 / position_scan.FPS, places=3)

    def test_no_model_download_when_there_is_no_neck(self):
        with (patch.object(position_scan, 'frames', return_value=[np.zeros((360, 640, 3), np.uint8)]),
              patch.object(hands, 'HandTracker') as model):
            self.assertEqual(position_scan.scan('test'), [])
            model.assert_not_called()

    def test_reject_unconfirmed_positions_across_shot_changes(self):
        image = np.zeros((720, 1280, 3), np.uint8)
        x, y = self.board.point(15, 1)
        shifted = replace(self.board, nut=self.board.nut + [120., 0.])
        with (patch.object(position_scan, 'frames', return_value=[image] * 6),
              patch.object(position_scan, 'detect_fretboard', side_effect=[self.board, shifted] * 3),
              patch.object(hands, 'HandTracker') as model):
            model.return_value.__enter__.return_value.detect.return_value = {1: (x, y - 125, .9)}
            self.assertEqual(position_scan.scan('test'), [])
