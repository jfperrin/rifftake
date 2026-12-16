"""Isolated bass and keyboard transcription, with no network or Demucs."""

import json
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

from backend import bass, transcribe


def tone(midi, seconds=.25, harmonics=(1, .3, .15), decay=5, rate=bass.RATE):
    time = np.arange(round(seconds * rate)) / rate
    phase = 2 * np.pi * 440 * 2 ** ((midi - 69) / 12) * time
    sound = sum(gain * np.sin(i * phase) for i, gain in enumerate(harmonics, 1))
    return (.18 * sound * np.exp(-decay * time)).astype(np.float32)


class BassTests(unittest.TestCase):
    def test_open_strings_high_g_and_reattacks_without_silence(self):
        phrase = [28, 28, 33, 38, 43, 43, 67, 38]
        samples = np.concatenate([tone(key) for key in phrase])
        result = bass.analyze(samples)
        json.dumps(result, allow_nan=False)
        notes = result["notes"]
        self.assertEqual([n["midi"] for n in notes], phrase)
        end = 0
        for i, note in enumerate(notes):
            self.assertAlmostEqual(note["time"], i * .25, delta=.04)
            self.assertGreaterEqual(note["time"], end - 1e-8)
            self.assertGreater(note["duration"], .1)
            self.assertTrue(0 < note["velocity"] <= 1)
            end = note["time"] + note["duration"]
        self.assertLessEqual(end, len(samples) / bass.RATE + 1e-8)

    def test_strong_second_harmonic_and_missing_fundamental(self):
        for harmonics in [(.15, 1, .22), (0, 1, .32), (.18, .4, 1)]:
            samples = np.concatenate([tone(key, .35, harmonics) for key in (28, 33, 38, 43)])
            with self.subTest(harmonics=harmonics):
                result = bass.analyze(samples)
                self.assertEqual([n["midi"] for n in result["notes"]], [28, 33, 38, 43])

    def test_silence_noise_short_click_and_out_of_range(self):
        noise = np.random.default_rng(42).normal(0, .02, bass.RATE)
        silence = np.zeros(bass.RATE)
        self.assertEqual(bass.analyze(silence)["pitch"]["values"], [0] * 100)
        for signal in [silence, noise, tone(38) * .0001, tone(33, .02), tone(26), tone(72)]:
            self.assertEqual(bass.analyze(signal)["notes"], [])

    def test_sustain_and_measured_fractional_pitch_on_the_audio_clock(self):
        offset = 123.45
        gap = np.zeros(round(offset * bass.RATE), dtype=np.float32)
        result = bass.analyze(np.concatenate([gap, tone(33.3, 1.5, decay=0)]))
        note, = result["notes"]
        self.assertEqual(note["midi"], 33)
        self.assertAlmostEqual(note["time"], offset, delta=.03)
        curve = result["pitch"]
        self.assertEqual(curve["step"], .01)
        self.assertEqual(curve["values"][round((offset - .1) / curve["step"])], 0)
        self.assertAlmostEqual(curve["values"][round((offset + .3) / curve["step"])], 333, delta=1)


class AccompanimentTests(unittest.TestCase):
    def test_piano_uses_all_88_keys_filters_weak_notes_and_silence(self):
        samples = np.ones(100 * transcribe.HOP, dtype=np.float32) * .05
        attack = np.zeros((100, 88), dtype=np.float32)
        held = np.zeros_like(attack)
        attack[5, [0, 23, 87]] = .8
        held[5:35, [0, 87]] = .7
        held[5:35, 23] = .41
        samples[50 * transcribe.HOP:] = .00001
        attack[60, 33] = .9
        held[60:90, 33] = .9
        with patch.object(transcribe, "_predict", return_value=(attack, held)) as model:
            self.assertEqual(transcribe._piano(samples * .0001, 1.2), {"notes": []})
            model.assert_not_called()
            score = transcribe._piano(samples, 1.2)
            self.assertEqual(model.call_args.args[1], slice(0, 88))
        self.assertEqual([n["midi"] for n in score["notes"]], [21, 108])

    def test_sibling_mp3s_transcribed_independently_of_the_guitar(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        path = root / "source.wav"
        rate = transcribe.RATE
        with wave.open(str(path), "wb") as guitar:
            guitar.setparams((1, 2, rate, 0, "NONE", "PCM"))
            guitar.writeframes(bytes(3 * rate * 2))
        plain = transcribe.transcribe(str(path))
        self.assertNotIn("bass", plain)
        self.assertNotIn("piano", plain)
        chord = sum(tone(m, .5, rate=rate) for m in [60, 64, 67])
        piano = np.concatenate([np.zeros(rate // 4), chord, np.zeros(rate // 2),
                                tone(93, .5, rate=rate), np.zeros(rate)])
        low = np.concatenate([tone(m, .5, rate=rate) for m in [28, 33, 38, 43, 33, 33]])
        for name, audio in [("bass", low), ("piano", piano)]:
            subprocess.run([get_ffmpeg_exe(), "-nostdin", "-v", "error", "-f", "f32le", "-ac", "1",
                            "-ar", str(rate), "-i", "-", "-c:a", "libmp3lame", str(root / f"{name}.mp3")],
                           input=audio.astype("<f4").tobytes(), timeout=10, check=True)
        score = transcribe.transcribe(str(path))
        self.assertEqual([n["midi"] for n in score["bass"]["notes"]], [28, 33, 38, 43, 33, 33])
        self.assertEqual(len(score["bass"]["pitch"]["values"]), 300)
        keys = score["piano"]["notes"]
        self.assertEqual({n["midi"] for n in keys if abs(n["time"] - .25) < .05}, {60, 64, 67})
        self.assertTrue(any(n["midi"] == 93 for n in keys))
        self.assertEqual({key: score[key] for key in plain}, plain)
        (root / "bass.mp3").write_bytes(b"broken")
        with self.assertLogs(level="ERROR"):
            recovered = transcribe.transcribe(str(path))
        self.assertNotIn("bass", recovered)
        self.assertEqual(recovered["piano"], score["piano"])
        self.assertEqual({key: recovered[key] for key in plain}, plain)
