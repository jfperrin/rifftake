"""A miniature synthetic overlay exercises the entire local video reader."""

import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

from backend.visual_tab import ALPHABET, MASKS, WIDTH, _decode, _notes, read_tab


def banner():
    pixels = np.full((228, WIDTH), 16, np.uint8)
    rows = (22, 54, 87, 119, 152, 184)
    pixels[11:195, 25:28] = 235
    for line, y in zip(('-12h14', '-12', '----x', '-----', '-----', '-----'), rows):
        for i, char in enumerate(line.ljust(60, '-')):
            x = round(26 + (i + 1) * 15.225)
            if char == '-':
                pixels[y-1:y+1, x-4:x+5] = 235
            else:
                glyph = MASKS[list(ALPHABET).index(char)]
                pixels[y-13:y+13, x-7:x+8] = 16 + glyph * 219
    return pixels


class VisualTabTests(unittest.TestCase):
    def test_grid_and_two_digit_frets(self):
        image = banner()
        lines, columns = _decode(image)
        self.assertEqual(len(lines), 6)
        self.assertTrue(lines[0].startswith('-12h14'))
        self.assertTrue(lines[2].startswith('----x'))
        self.assertAlmostEqual(columns[1], 56.45, delta=.25)

    def test_rejects_stripes_and_empty_screens(self):
        self.assertIsNone(_decode(np.zeros_like(banner())))
        image = banner()
        image[:, :36] = 16
        self.assertIsNone(_decode(image))
        image = banner()
        image[140:160] = 16
        self.assertIsNone(_decode(image))

    def test_techniques_and_holds(self):
        lines = [r'7b7--9p7/9---\5---7*', '--------x', '', '', '', '0']
        x = np.arange(20) * 15.
        bar = np.array([[0, 0], [1, 0], [2, 150], [3, 284], [5, 284]])
        notes = _notes(lines, x, bar)
        self.assertEqual(notes[0]['time'], 0)
        self.assertEqual(notes[0]['technique'], 'bend')
        self.assertNotIn('targetMidi', notes[0])
        self.assertEqual(notes[1]['midi'], 40)
        self.assertEqual(notes[2]['time'], 1.2)
        self.assertEqual(notes[3]['technique'], 'pull')
        self.assertEqual(notes[3]['targetMidi'], 71)
        self.assertEqual(notes[4]['technique'], 'slide')
        self.assertTrue(notes[5]['muted'])
        self.assertEqual(notes[-2]['label'], r'\5')
        self.assertEqual(notes[-1]['label'], '7*')
        self.assertLess(notes[-1]['time'], 3)
        self.assertGreater(notes[-1]['duration'], 2)

    def test_partial_clip_excludes_unplayed_notes(self):
        x = np.arange(16) * 15.
        bar = np.array([[0, 60], [1, 120]])
        notes = _notes(['4---5---7---9'], x, bar)
        self.assertEqual([n['fret'] for n in notes], [5, 7])

    def test_video_read_with_red_cursor_and_page_reset(self):
        frame = np.zeros((540, WIDTH, 3), np.uint8)
        frame[-228:] = banner()[:, :, None]
        with tempfile.TemporaryDirectory() as work:
            video = Path(work) / 'source.media'
            command = [
                get_ffmpeg_exe(), '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                '-s', '960x540', '-r', '15', '-i', 'pipe:0', '-c:v', 'libx264',
                '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-f', 'mpegts', str(video),
            ]
            with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
                for x in [*range(64, 144, 8)] * 2:
                    current = frame.copy()
                    red = current[-228:, x-12:x+12, 0]
                    red[:] = np.maximum(red, 110)
                    encoder.stdin.write(current.tobytes())
            self.assertEqual(encoder.returncode, 0)
            notes = read_tab(str(video))
            json.dumps(notes, allow_nan=False)
            self.assertEqual([n['fret'] for n in notes], [12, 12, 14, 0] * 2)
            self.assertEqual(notes[0]['time'], notes[1]['time'])
            self.assertEqual(notes[0]['technique'], 'hammer')
            self.assertEqual(notes[0]['targetMidi'], 78)
            self.assertAlmostEqual(notes[2]['time'], .415, delta=.05)
            self.assertAlmostEqual(notes[4]['time'], .70, delta=.05)
