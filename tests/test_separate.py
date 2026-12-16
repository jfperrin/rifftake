"""Offline separation tests with a small deterministic six-output model."""

import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import wave

import numpy as np

from backend import separate, server


class FakeDemucs:
    # Non-additive estimates, with cancellation between two large tracks.
    factors = np.array([1.4, -1.2, .12, .45, .30, 0], np.float32)

    def __init__(self):
        self.calls = 0

    def run(self, names, feeds):
        self.calls += 1
        return [feeds["mix"][:, None] * self.factors[None, :, None, None]]


class SeparationTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.model = FakeDemucs()
        self.enterContext(patch.object(separate, "ensure_model"))
        self.enterContext(patch.object(separate.ort, "InferenceSession", return_value=self.model))

    def test_overlap_preserves_stereo_and_exact_frame_count(self):
        rng = np.random.default_rng(42)
        with patch.multiple(separate, SIZE=64, OVERLAP=16):
            for count in (1, 39, 40, 41, 55, 56, 88, 123, 337):
                with self.subTest(count=count):
                    samples = rng.uniform(-1, 1, (count, 2)).astype("<f4")
                    stream = io.BytesIO(samples.tobytes())

                    def predict(block):
                        return self.model.run(["stems"], {"mix": block})[0][0]

                    pieces = list(separate.chunks(stream, count, predict))
                    np.testing.assert_array_equal(np.concatenate([m for m, _ in pieces]), samples)
                    actual = np.concatenate([s for _, s in pieces], axis=1)
                    expected = samples[None] * self.model.factors[:, None, None]
                    np.testing.assert_allclose(actual, expected, atol=2e-7)

    def test_one_inference_per_window_and_common_gain_for_every_submix(self):
        raw = self.folder / "mix.f32"
        samples = np.zeros((1101, 2), dtype="<f4")
        samples[30:902, 1] = .95
        samples[502:815, 0] = -.45
        samples.tofile(raw)
        with patch.multiple(separate, SIZE=128, OVERLAP=32):
            gain, transcription_gain, shapes = separate.separate(raw, self.folder)
        self.assertEqual(self.model.calls, len(range(-16, len(samples), 96)))

        def read(name):
            return np.fromfile(self.folder / f"{name}.f32", "<f4").reshape(-1, 2)

        tracks = np.stack([read(name) for name in separate.STEMS])
        np.testing.assert_allclose(tracks.sum(axis=0), samples, atol=2e-7)
        np.testing.assert_allclose(read("guitar"), samples * .3, atol=1e-7)
        np.testing.assert_allclose(read("backing"), samples * .7, atol=1e-7)
        self.assertEqual(transcription_gain, 1.)
        self.assertLess(gain, .5)
        for mask in range(1, 64):
            mix = tracks[[i for i in range(6) if mask & (1 << i)]].sum(axis=0)
            self.assertLessEqual(np.abs(mix * gain).max(), separate.HEADROOM + 1e-6)
        self.assertEqual(shapes["piano"], [0.] * 512)
        self.assertEqual(shapes["guitar"][0], 0.)
        self.assertEqual(shapes["guitar"][300], 1.)
        self.assertEqual(shapes["guitar"][-1], 0.)

    def make_source(self, seconds):
        path = self.folder / "input.media"
        t = np.arange(int(separate.RATE * seconds)) / separate.RATE
        samples = np.sin(2 * np.pi * 440 * t) * 29500
        with wave.open(str(path), "wb") as stream:
            stream.setparams((2, 2, separate.RATE, 0, "NONE", ""))
            stream.writeframes(np.repeat(samples, 2).astype("<i2").tobytes())
        return path

    def test_mp3s_waveforms_and_guitar_for_transcription(self):
        wav = self.folder / "transcription.wav"
        separate.process(self.make_source(.4), wav, self.folder)
        self.assertEqual(self.model.calls, 1)
        with wave.open(str(wav)) as stream:
            self.assertEqual((stream.getnchannels(), stream.getframerate()), (1, 22050))
            values = np.frombuffer(stream.readframes(stream.getnframes()), "<i2")
            self.assertEqual(len(values), 8820)
            self.assertAlmostEqual(int(np.max(values)), 29500 * .3, delta=10)

        data = json.loads((self.folder / "waveforms.json").read_text())
        self.assertEqual(set(data), {"drums", "bass", "other", "vocals", "guitar", "piano"})
        for points in data.values():
            self.assertEqual(len(points), 512)
            self.assertTrue(all(0 <= number <= 1 for number in points))
        decoded = {}
        for name in (*data, "backing"):
            output = subprocess.check_output([
                separate.get_ffmpeg_exe(), "-v", "error", "-i", str(self.folder / f"{name}.mp3"),
                "-f", "f32le", "pipe:1",
            ])
            decoded[name] = np.frombuffer(output, "<f4")
            self.assertEqual(len(decoded[name]), 2 * 17640)
        mix = sum(decoded[name] for name in data)
        self.assertLess(np.abs(mix).max(), 1)
        self.assertGreater(np.corrcoef(mix, decoded["guitar"] + decoded["backing"])[0, 1], .999)
        self.assertFalse(any(path.is_dir() for path in self.folder.iterdir()))

    def test_too_long_stops_before_inference_and_discards_pcm(self):
        with patch.object(server, "MAX_SECONDS", 1), self.assertRaises(separate.TooLong):
            separate.process(self.make_source(1.05), self.folder / "guitar.wav", self.folder)
        self.assertEqual(self.model.calls, 0)
        self.assertEqual(list(self.folder.iterdir()), [self.folder / "input.media"])

    def test_progress_counts_only_finalized_frames_and_completed_mp3s(self):
        source = self.make_source(.4)
        path = self.folder / server.PROGRESS_FILE
        inference, encodings = [], []
        predict, ffmpeg = self.model.run, separate.ffmpeg

        def watch_model(*args):
            inference.append(json.loads(path.read_bytes()))
            return predict(*args)

        def watch_encoder(*args):
            if args[-1].endswith(".mp3"):
                encodings.append(json.loads(path.read_bytes()))
            ffmpeg(*args)

        with patch.multiple(separate, SIZE=4096, OVERLAP=1024, ffmpeg=watch_encoder), \
                patch.object(self.model, "run", watch_model):
            separate.process(source, self.folder / "guitar.wav", self.folder)

        # Minus half an overlap at the left edge, then one stride each.
        positions = [0, 2560, 5632, 8704, 11776, 14848]
        self.assertEqual(inference, [{"processed": n / separate.RATE, "total": .4} for n in positions])
        encodings.append(json.loads(path.read_bytes()))
        self.assertEqual(encodings, [{"processed": .4, "total": .4, "encoded": n} for n in range(8)])
        self.assertFalse(path.with_suffix(".tmp").exists())
