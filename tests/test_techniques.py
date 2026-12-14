"""Reproducible audio examples of pitch contours, with and without a pick attack."""

import json
import unittest

import numpy as np

from backend.techniques import HOP, RATE, _pitch_curve, annotate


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
    def test_measured_bend_and_release_survive_without_note_detections(self):
        pitch = np.interp(TIME, [0, .18, .26, .32, .41, 1], [72, 72, 73.1, 73.1, 72, 72])
        curve = annotate(synth(pitch), [])
        self.assertEqual(curve["step"], HOP / RATE)
        for time in (.14, .22, .29, .37, .44):
            point = curve["values"][round(time / curve["step"])]
            self.assertAlmostEqual(point / 10, pitch[round(time * RATE)], delta=.15)

    def test_ambiguous_frames_and_brief_octave_errors_leave_real_gaps(self):
        pitch = np.array([72.] * 17)
        pitch[4:6] += 12
        clarity = np.full(len(pitch), .65)
        clarity[9] = .25
        level = np.ones(len(pitch))
        level[13] = .001
        values = _pitch_curve(pitch, clarity, level)["values"]
        self.assertEqual(values, [0 if i in (4, 5, 9, 13) else 720 for i in range(len(pitch))])

    def test_slow_rise_does_not_require_a_second_attack_at_the_peak(self):
        # A note detector reports only the first third of the sounding note.
        pitch = 72 + 1.91 * np.clip((TIME - .24) / .56, 0, 1)
        pitch += .045 * np.sin(TIME * 2 * np.pi * 11)
        notes = [{"time": .04, "duration": .37, "midi": 72, "velocity": .64}]
        annotate(synth(pitch), notes)
        self.assertEqual(len(notes), 1)
        bend = notes[0]
        self.assertEqual((bend["midi"], bend.get("technique"), bend.get("targetMidi")), (72, "bend", 74))
        self.assertAlmostEqual(bend["bendStartTime"], .24, delta=.07)
        self.assertAlmostEqual(bend["bendEndTime"], .8, delta=.095)
        self.assertGreater(bend["duration"], .85)
        self.assertLessEqual(bend["time"] + bend["duration"], 1.)

    def test_two_attacks_before_one_rise_only_bend_the_second(self):
        pitch = 72 + 2 * np.clip((TIME - .26) / .14, 0, 1)
        notes = [{"time": t, "duration": d, "midi": 72, "velocity": .7}
                 for t, d in [(.04, .23), (.25, .16)]]
        annotate(synth(pitch), notes)
        self.assertEqual([n.get("technique") for n in notes], [None, "bend"])

    def test_half_step_and_return_are_played_on_one_fret(self):
        pitch = np.interp(TIME, [0, .18, .26, .32, .41, 1], [72, 72, 73.1, 73.1, 72, 72])
        notes = [{"time": t, "duration": d, "midi": m, "velocity": .64}
                 for t, d, m in [(.1, .12, 72), (.22, .21, 73), (.36, .2, 72), (.69, .2, 72)]]
        annotate(synth(pitch), notes)
        self.assertEqual([n["time"] for n in notes], [.1, .69])
        self.assertEqual(notes[0]["technique"], "bend")
        self.assertEqual(notes[0]["targetMidi"], 73)
        self.assertAlmostEqual(notes[0]["releaseStartTime"], .32, delta=.035)
        self.assertAlmostEqual(notes[0]["releaseEndTime"], .41, delta=.035)
        self.assertLessEqual(notes[0]["duration"], .59)

    def test_second_attack_on_bent_pitch_survives_the_return(self):
        pitch = np.interp(TIME, [0, .15, .25, .375, .48, 1], [72, 72, 73, 73, 72, 72])
        samples = synth(pitch)
        # A soft-edged re-pick renews the amplitude without a treble click.
        attack = .315
        samples *= 1 + np.where(TIME >= attack, .9 * np.exp(-6 * (TIME - attack)), 0)
        notes = [{"time": t, "duration": d, "midi": m, "velocity": v} for t, d, m, v in [
            (.04, .16, 72, .69), (.2, .115, 73, .67), (attack, .125, 73, .86), (.44, .25, 72, .79)]]
        annotate(samples, notes)
        self.assertIn((attack, 73), [(n["time"], n["midi"]) for n in notes])

    def test_distinct_chromatic_attacks_are_not_a_slow_bend(self):
        samples = synth(np.where(TIME < .24, 72, np.where(TIME < .46, 73, 74)))
        notes = [{"time": t, "duration": .22, "midi": m, "velocity": .65}
                 for t, m in [(.02, 72), (.24, 73), (.46, 74)]]
        annotate(samples, notes)
        self.assertEqual(len(notes), 3)
        self.assertFalse(any(n.get("technique") == "bend" for n in notes))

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
