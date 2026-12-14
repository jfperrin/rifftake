"""End-to-end tests with the real local model and known synthetic pitches."""

import json
import tempfile
import unittest
from unittest.mock import patch
import wave
from pathlib import Path

import numpy as np

from backend import techniques
from backend.transcribe import HOP, RATE, STEP, transcribe


def plucks(events):
    samples = np.zeros(round((events[-1][0] + 1) * RATE))
    time = np.arange(round(0.35 * RATE)) / RATE
    for start, midi in events:
        phase = time * 2 * np.pi * 440 * 2 ** ((midi - 69) / 12)
        tone = np.sin(phase) + 0.3 * np.sin(2 * phase) + 0.2 * np.sin(3 * phase)
        begin = round(start * RATE)
        samples[begin : begin + len(time)] += 0.2 * tone * np.exp(-5 * time)
    return samples


def analyze(samples, rate=RATE):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "guitar.wav"
        with wave.open(str(path), "wb") as wav:
            wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            wav.writeframes((samples * 32767).astype("<i2").tobytes())
        return transcribe(str(path))


class TranscribeTests(unittest.TestCase):
    def assert_pitch(self, notes, time, midi):
        hits = [n for n in notes if n["midi"] == midi and abs(n["time"] - time) < 0.04]
        self.assertEqual(len(hits), 1, (time, midi, notes))

    def test_chord_and_arpeggio(self):
        events = [(0.2, 45), (0.2, 52), (0.2, 57), (0.7, 64),
                  (1.2, 59), (1.7, 55), (2.2, 50), (2.7, 45), (3.2, 40)]
        result = analyze(plucks(events))
        json.dumps(result, allow_nan=False)
        self.assertEqual(result["duration"], 4.2)
        self.assertAlmostEqual(result["bpm"], 120, delta=2)
        self.assertEqual(len(result["waveform"]), 1000)
        self.assertEqual(max(result["waveform"]), 1.0)
        self.assertEqual(min(result["waveform"]), 0.0)
        notes = result["notes"]
        self.assertEqual(notes, sorted(notes, key=lambda n: n["time"]))
        for note in notes:
            self.assertTrue(0 < note["velocity"] <= 1)
            self.assertTrue(0 < note["duration"] <= result["duration"] - note["time"] + 1e-6)
        for time, midi in events:
            self.assert_pitch(notes, time, midi)

    def test_attacks_at_window_boundaries(self):
        step = STEP * HOP / RATE
        events = [(0, 57), (step, 62), (step * 2, 67), (step * 24, 64)]
        notes = analyze(plucks(events))["notes"]
        self.assertEqual(len(notes), len(events))
        for time, midi in events:
            self.assert_pitch(notes, time, midi)

    def test_repeated_string_at_100_bpm(self):
        events = [(0.1 + 0.6 * i, 57) for i in range(12)]
        result = analyze(plucks(events))
        self.assertAlmostEqual(result["bpm"], 100, delta=1)
        for time, midi in events:
            self.assert_pitch(result["notes"], time, midi)

    def test_silence(self):
        result = analyze(np.zeros(RATE))
        self.assertEqual(result["waveform"], [0] * 1000)
        self.assertEqual(result["notes"], [])
        self.assertEqual(result["pitch"]["values"], [0] * 101)

    def test_pitch_curve_uses_the_same_analysis_and_audio_clock(self):
        samples = plucks([(.35, 64), (.95, 67)])[:190 * techniques.HOP]
        with patch.object(techniques, "_features", wraps=techniques._features) as features:
            curve = analyze(samples)["pitch"]
        features.assert_called_once()
        self.assertEqual(len(curve["values"]), 190)
        self.assertEqual(curve["step"], 220 / 22050)
        values = [curve["values"][round(t / curve["step"])] for t in (0, .4, .8, 1., 1.5)]
        self.assertEqual(values, [0, 640, 0, 670, 0])

    def test_empty_or_wrong_rate(self):
        with self.assertRaises(ValueError):
            analyze(np.zeros(0))
        with self.assertRaises(ValueError):
            analyze(np.zeros(100), rate=44100)
