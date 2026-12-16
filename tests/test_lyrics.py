"""Offline tests for vocal segmentation, word timings and model integrity."""

import hashlib
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np

from backend import lyrics
from backend.lyrics import FPS, RATE


def segment(*words, avg_logprob=-.2, compression_ratio=1., no_speech_prob=.01):
    return SimpleNamespace(
        words=[SimpleNamespace(start=a, end=b, word=text) for a, b, text in words],
        avg_logprob=avg_logprob, compression_ratio=compression_ratio, no_speech_prob=no_speech_prob,
    )


class VocalWindowTests(unittest.TestCase):
    def test_silence_and_short_bursts_do_not_trigger_recognition(self):
        for size in (0, lyrics.HOP - 1, 2 * RATE + 5):
            active, windows = lyrics.vocal_windows(np.zeros(size, np.float32))
            self.assertFalse(active.any())
            self.assertEqual(windows, [])
        audio = np.zeros(2 * RATE, np.float32)
        audio[:RATE // 4] = .2
        self.assertEqual(lyrics.vocal_windows(audio)[1], [])

    def test_instrumental_break_keeps_separate_positions_and_padding(self):
        audio = np.zeros(12 * RATE, np.float32)
        audio[:2 * RATE] = .3
        audio[8 * RATE:] = .3
        active, windows = lyrics.vocal_windows(audio)
        self.assertEqual(windows, [(0, 5 * FPS // 2), (15 * FPS // 2, 12 * FPS)])
        self.assertEqual(active.sum(), 6 * FPS)
        self.assertFalse(active[2 * FPS:8 * FPS].any())

    def test_long_passage_is_cut_at_a_breath_without_losing_time(self):
        audio = np.full(70 * RATE, .2, np.float32)
        audio[18 * RATE:19 * RATE] = 0
        _, windows = lyrics.vocal_windows(audio)
        self.assertTrue(18 * FPS < windows[0][1] < 19 * FPS)
        cursor = 0
        for start, end in windows:
            self.assertEqual(start, cursor)
            self.assertTrue(0 < end - start <= 28 * FPS)
            cursor = end
        self.assertEqual(cursor, 70 * FPS)

    def test_silent_stem_skips_model_setup(self):
        silence = np.zeros(RATE, dtype="<f4").tobytes()
        with patch.object(lyrics, 'get_ffmpeg_exe', return_value='ffmpeg'), \
                patch.object(lyrics.subprocess, 'check_output', return_value=silence), \
                patch.object(lyrics, 'ensure_model') as setup:
            self.assertEqual(lyrics.transcribe(Path('silent.mp3')), dict(language='', lines=[]))
            setup.assert_not_called()


class TimedLineTests(unittest.TestCase):
    def test_word_times_use_original_clock_without_overlap_or_overrun(self):
        parts = [segment((-.3, .72, ' ♪ À '), (.5, 1.4, ' deux [music]'), (1.5, 2., 'hors'))]
        lines = lyrics.timed_lines(parts, origin=11., limit=12., active=np.ones(12 * FPS, bool))
        self.assertEqual(lines, [dict(start=11., end=12., text="À deux", words=[
            dict(start=11., end=11.72, text="À"),
            dict(start=11.72, end=12., text="deux"),
        ])])

    def test_rejects_unreliable_segments_and_nonverbal_tokens(self):
        bad = (0., .4, 'douteux')
        parts = [
            segment(bad, avg_logprob=-1.5),
            segment(bad, compression_ratio=3.),
            segment(bad, avg_logprob=-1.1, no_speech_prob=.9),
            segment((0., .2, '♫'), (.2, .4, '[Applause]'), (.4, .6, '...'), (.6, 1., 'chant')),
        ]
        lines = lyrics.timed_lines(parts, 0., 1., np.ones(FPS, bool))
        self.assertEqual([line['text'] for line in lines], ['chant'])

    def test_trim_leading_and_trailing_silence_then_split_at_rest(self):
        active = np.zeros(10 * FPS, bool)
        active[4 * FPS:5 * FPS] = True
        active[8 * FPS:9 * FPS] = True
        parts = [segment((0., 3., 'ici'), (3., 4., 'silence'), (4., 7., 'encore'))]
        lines = lyrics.timed_lines(parts, 3., 10., active)
        self.assertEqual([(line['start'], line['end'], line['text']) for line in lines],
                         [(3.9, 5.1, 'ici'), (7.9, 9.1, 'encore')])

    def test_readable_lines_keep_every_word_in_order(self):
        for count, duration, word in [(12, .2, 'la'), (8, 1., 'la'), (8, .2, 'mélodie')]:
            with self.subTest(count=count, duration=duration, word=word):
                words = [(i * duration, (i + 1) * duration, word) for i in range(count)]
                lines = lyrics.timed_lines([segment(*words)], 0., 9., np.ones(9 * FPS, bool))
                self.assertEqual([w['start'] for line in lines for w in line['words']],
                                 [round(a, 3) for a, _, _ in words])
                for line in lines:
                    self.assertLessEqual(len(line['words']), 10)
                    self.assertLessEqual(line['end'] - line['start'], 5.5)
                    self.assertLessEqual(len(line['text']), 60)


class ModelTests(unittest.TestCase):
    def test_reject_bad_download_repair_cache_then_reuse_verified_file(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        files = {'model.bin': hashlib.sha256(b'good').hexdigest()}
        dest = folder / 'model.bin'
        dest.write_bytes(b'old')
        with patch.multiple(lyrics, MODEL=folder, FILES=files), \
                patch.object(lyrics.urllib.request, 'urlopen',
                             side_effect=[io.BytesIO(b'bad'), io.BytesIO(b'good')]) as download:
            with self.assertRaises(lyrics.ModelUnavailable):
                lyrics.ensure_model()
            self.assertEqual(dest.read_bytes(), b'old')
            lyrics.ensure_model()
            self.assertEqual(dest.read_bytes(), b'good')
            lyrics.ensure_model()
            self.assertEqual(download.call_count, 2)
