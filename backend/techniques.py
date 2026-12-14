"""Conservative acoustic cues for guitar articulation.

Track the predominant harmonic series. With several competing instruments we
prefer to leave an articulation unset. A recording alone cannot prove which
finger, string or picking technique produced a sound.
"""

import numpy as np

RATE = 22050
HOP = 220
DT = HOP / RATE


def _features(samples):
    # 44 ms of signal every 10 ms. Score six harmonics on a 10-cent grid:
    # distorted guitar often has a second harmonic louder than its fundamental.
    size, fft_size = 960, 2048
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(samples, size // 2), size)[::HOP]
    window = np.hanning(size).astype(np.float32)
    grid = np.arange(380, 920) / 10
    hz = 440 * 2 ** ((grid - 69) / 12)
    bins = hz[:, None] * np.arange(1, 7) * fft_size / RATE
    k = bins.astype(int)
    fraction = (bins - k).astype(np.float32)
    weights = np.array([1, 0.75, 0.65, 0.5, 0.4, 0.35], dtype=np.float32)
    features = np.empty((len(frames), 4))
    # Bound memory even on a ten-minute track.
    for i in range(0, len(frames), 256):
        spectrum = np.abs(np.fft.rfft(frames[i : i + 256] * window, n=fft_size))
        harmonics = spectrum[:, k] * (1 - fraction) + spectrum[:, k + 1] * fraction
        score = harmonics @ weights
        power = spectrum ** 2
        level = np.sqrt(power.sum(axis=1))
        treble = np.sqrt(power[:, int(3300 * fft_size / RATE) :].sum(axis=1))
        clarity = score.max(axis=1) / np.maximum(level, 1e-8)
        features[i : i + len(level)] = np.column_stack(
            (grid[score.argmax(axis=1)], clarity, level, treble)
        )
    return features.T


def _glides(pitch, clarity, level):
    # Fold brief octave errors back into the trajectory and remove one-frame
    # outliers. The absolute octave is recovered from the original estimates.
    delta = (np.diff(pitch) + 6) % 12 - 6
    track = np.cumsum(np.r_[pitch[0], delta])
    track = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(track, 1, mode="edge"), 3), axis=1)
    for direction in (1, -1):
        steps = np.diff(track) * direction
        moving = np.convolve(steps > 0.05, np.ones(5), "same") > 0
        valid = moving & (steps > -0.15) & (steps < 1.26) & (clarity[:-1] >= 0.35)
        bounds = np.flatnonzero(np.diff(np.r_[False, valid, False])).reshape(-1, 2)
        for start, stop in bounds:
            if stop - start < 6:
                continue
            moving_steps = np.flatnonzero(steps[start:stop] > 0.05)
            if not len(moving_steps):
                continue
            i, j = start + moving_steps[0], start + moving_steps[-1] + 1
            while i < j and clarity[i] < 0.41:
                i += 1
            # A pitch step appears spread across a whole analysis window.
            # A glide has to last longer than that blur.
            if i < 2 or j + 5 >= len(track) or not 6 <= j - i <= 45:
                continue
            extent = (track[j] - track[i]) * direction
            # Several distinct intermediate pitches must actually be audible.
            if not 0.87 <= extent <= 10 or steps[i:j].max() > 0.53 * extent:
                continue
            if np.count_nonzero(steps[i:j] >= 0.05) < 4:
                continue
            # A wide vibrato can traverse two note bins. Reject contours
            # repeated one vibrato period (roughly 4–9 Hz) on either side.
            if extent < 2.2 and j - i <= 16:
                segment = track[i : j + 1]
                shifts = np.r_[i - 26 : i - 10, i + 11 : i + 27]
                shifts = shifts[(shifts >= 0) & (shifts + len(segment) <= len(track))]
                nearby = np.lib.stride_tricks.sliding_window_view(track, len(segment))[shifts]
                if np.any(np.mean(abs(nearby - segment), axis=1) < 0.16):
                    continue
            strength = clarity[i:j].mean()
            volume = level[i : j + 1]
            if strength < 0.43 or volume.min() < 0.32 * volume.max():
                continue
            # Use two frames to avoid rounding an unstable attack to a fret.
            estimates = np.sort(pitch[i : j + 1] - (track[i : j + 1] - track[i]))
            # Do not average two octaves when both were equally frequent.
            base = estimates[(len(estimates) - 1) // 2]
            source = round(base + (track[i + 1] - track[i]) * 0.45)
            landing = np.median(track[j : j + 5])
            target = round(base + landing - track[i])
            if not (38 <= source <= 88 and 38 <= target <= 92) or source == target:
                continue
            if abs(track[j] - landing) > 0.95:
                continue
            confidence = min(0.96, 0.45 + 0.45 * strength + min(j - i, 16) * 0.01)
            yield float(i * DT), float(j * DT), source, target, round(float(confidence), 2)


def _glide_notes(notes, pitch, clarity, level):
    times = np.array([n["time"] for n in notes])
    for start, stop, source, target, confidence in sorted(_glides(pitch, clarity, level)):
        lo, hi = np.searchsorted(times, (start - 1.6, stop + 0.08))
        nearby = notes[lo:hi]
        first = next((n for n in reversed(nearby) if n["midi"] == source
                      and n["time"] <= start + 0.055
                      and n["time"] + n["duration"] >= start - 0.065), None)
        last = next((n for n in nearby if n["midi"] == target
                     and start + 0.02 <= n["time"] <= stop + 0.08), None)
        distance = target - source
        length = stop - start
        # A downward glide or a rapid/wide ascent is more likely a slide.
        if distance < 0 or distance > 4 or length < 0.035 * distance:
            if (not first or not last or first["time"] >= last["time"] or abs(distance) < 2
                    or first.get("technique") == "bend"):
                continue
            last.update(technique="slide", fromTime=first["time"], fromMidi=source, confidence=confidence)
            continue
        if length < 0.065 or (distance == 1 and (not first or not last or length < 0.085)):
            continue
        # The note model sometimes reports only the landing pitch, or each
        # semitone of one continuous bend as a separate attack.
        if not first:
            if not last or distance < 2:
                continue
            first = next((n for n in nearby if start - 0.025 <= n["time"] <= last["time"]
                          and source < n["midi"] <= target), last)
            if first.get("technique"):
                continue
            first["midi"] = source
            first["duration"] = round(first["duration"] + first["time"] - start, 3)
            first["time"] = round(start, 3)
        if not first.get("technique"):
            first.update(technique="bend", targetMidi=target, bendEndTime=round(stop, 3), confidence=confidence)
    notes.sort(key=lambda note: note["time"])


def _legato(notes, pitch, clarity, level, treble):
    """Find a clear pitch step with no intervening silence or new pick attack."""
    for index, note in enumerate(notes):
        if note.get("technique"):
            continue
        center = round(note["time"] / DT)
        if center < 10 or center + 10 >= len(level):
            continue
        for before in reversed(notes[max(0, index - 8) : index]):
            dt = note["time"] - before["time"]
            if dt > 0.65:
                break
            step = note["midi"] - before["midi"]
            if (dt < 0.075 or not 1 <= abs(step) <= 4 or before.get("technique") == "bend"
                    or not -0.10 < dt - before["duration"] < 0.06):
                continue
            # Basic Pitch and the FFT can disagree by several frames. Look
            # for stable plateaux on both sides of one sharp frequency step.
            for offset in (0, 1, 2, -1, 3, -2, 4, -3):
                i = center + offset
                prev = pitch[i - 5 : i]
                following = pitch[i : i + 5]
                if (np.count_nonzero(abs(prev - before["midi"]) < 0.4) < 4
                        or np.count_nonzero(abs(following - note["midi"]) < 0.4) < 4):
                    continue
                jump = np.diff(pitch[i - 2 : i + 3]) / step
                if (not 0.36 < jump.max() < 1.42 or jump.min() < -0.4
                        or (jump[:-1] + jump[1:]).max() < 0.65):
                    continue
                strength = clarity[i - 5 : i + 5].mean()
                volume = level[i - 5 : i + 6]
                high = treble[i - 5 : i + 6]
                sustain = volume.min() / max(volume.max(), 1e-8)
                if strength < 0.47 or sustain < 0.57:
                    continue
                # Picking a string often resets the level or makes a short
                # broadband click, even when the previous note rings through.
                if (volume[4:8].max() > volume[:4].mean() * 1.25 or
                        high[4:8].max() > 1.4 * max(volume[:4].mean() * 0.09, high[:4].mean())):
                    continue
                confidence = min(0.9, 0.35 + 0.35 * strength + 0.25 * sustain)
                note.update(technique="hammer" if step > 0 else "pull",
                            fromTime=before["time"], fromMidi=before["midi"],
                            confidence=round(float(confidence), 2))
                break
            if note.get("technique"):
                break


def annotate(samples: np.ndarray, notes: list[dict]):
    """Enrich time-ordered Basic Pitch notes in place (22,050 Hz mono PCM)."""
    if len(samples) < RATE // 10 or not notes:
        return
    pitch, clarity, level, treble = _features(samples)
    _glide_notes(notes, pitch, clarity, level)
    _legato(notes, pitch, clarity, level, treble)
