"""Reproducible audio examples of pitch contours, with and without a pick attack."""

import json
import unittest

import numpy as np

from backend.techniques import RATE, annotate


TIME = np.arange(RATE) / RATE


def synth(midi):
    # Integrate frequency to vary pitch continuously without a phase reset.
    phase = np.cumsum(440 * 2 ** ((midi - 69) / 12)) * (2 * np.pi / RATE)
    tone = np.sin(phase) + 0.4 * np.sin(phase * 2) + 0.23 * np.sin(phase * 3)
    return (0.4 * tone * np.exp(-0.6 * TIME)).astype(np.float32)


def passage(source, target, transition):
    pitch = source + (target - source) * np.clip((TIME - 0.3) / max(transition, 1e-5), 0, 1)
    t = 0.3 + transition / 2
    notes = [
        {"time": 0.05, "duration": t - 0.05, "midi": source, "velocity": 0.8},
        {"time": t, "duration": 0.9 - t, "midi": target, "velocity": 0.7},
    ]
    return synth(pitch), notes


class TechniqueTests(unittest.TestCase):
    def test_sustained_pitch_rise_is_a_bend(self):
        for target in (65, 66, 67):
            with self.subTest(target=target):
                samples, notes = passage(64, target, 0.16)
                annotate(samples, notes)
                json.dumps(notes, allow_nan=False)
                first, last = notes
                self.assertEqual(first["technique"], "bend")
                self.assertEqual(first["targetMidi"], target)
                self.assertAlmostEqual(first["bendEndTime"], 0.46, delta=0.03)
                self.assertEqual(last["midi"], target)
                self.assertNotIn("technique", last)

    def test_only_landing_detected(self):
        samples, notes = passage(64, 66, 0.16)
        notes.pop(0)
        annotate(samples, notes)
        first = notes[0]
        self.assertEqual(first["technique"], "bend")
        self.assertEqual((first["midi"], first["targetMidi"]), (64, 66))
        self.assertAlmostEqual(first["time"], 0.3, delta=0.03)
        self.assertAlmostEqual(first["time"] + first["duration"], 0.9, places=3)

    def test_glides_and_abrupt_legato_steps(self):
        for source, target, transition, label in [
            (67, 62, 0.14, "slide"), (64, 68, 0.08, "slide"),
            (64, 66, 0, "hammer"), (64, 62, 0, "pull"),
        ]:
            with self.subTest(label=label, source=source):
                samples, notes = passage(source, target, transition)
                annotate(samples, notes)
                first, last = notes
                self.assertEqual(last["technique"], label)
                self.assertEqual(last["fromMidi"], source)
                self.assertEqual(last["fromTime"], first["time"])
                self.assertTrue(0 < last["confidence"] < 1)

    def test_same_notes_picked_again_do_not_get_legato(self):
        for target in (62, 66):
            for attack in ("gap", "click"):
                with self.subTest(target=target, attack=attack):
                    samples, notes = passage(64, target, 0)
                    if attack == "gap":
                        samples[(TIME > 0.275) & (TIME < 0.3)] = 0
                    else:
                        noise = np.random.default_rng(42).normal(0, 0.35, len(TIME))
                        samples += noise * np.exp(-((TIME - 0.3) / 0.008) ** 2)
                    annotate(samples, notes)
                    self.assertTrue(all("technique" not in n for n in notes))

    def test_wide_vibrato_is_not_a_sequence_of_slides(self):
        samples = synth(64 + 0.8 * np.sin(10 * np.pi * TIME))
        notes = [
            {"time": i * 0.1, "midi": 65 if i % 2 == 0 else 63, "duration": 0.1, "velocity": 0.65}
            for i in range(10)
        ]
        annotate(samples, notes)
        self.assertTrue(all("technique" not in n for n in notes))

    def test_no_evidence_no_label(self):
        samples, notes = passage(64, 66, 0.16)
        for signal in [samples * 0, synth(np.full_like(TIME, 64))]:
            annotate(signal, notes)
            self.assertTrue(all("technique" not in note for note in notes))
