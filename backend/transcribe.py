"""Transcription locale de guitare à partir d'un WAV PCM 16 bits mono."""

import argparse
import json
import logging
import subprocess
import wave
from pathlib import Path

import numpy as np
import onnxruntime as ort

from backend import bass
from backend.techniques import annotate

MODEL = Path(__file__).parent / "models" / "nmp.onnx"
RATE = 22050
HOP = 256
# Basic Pitch (ICASSP 2022) predicts 172 frames from 43,844 audio samples.
# Discard the less reliable edges of each prediction and overlap the input.
WINDOW = 43844
EDGE = 16
STEP = 172 - 2 * EDGE
LOW, HIGH = 38, 88  # D2 (Drop D) to E6 (24th fret)
GUITAR_KEYS = slice(LOW - 21, HIGH - 21 + 1)
PIANO_KEYS = slice(0, 88)  # A0 through C8


def _predict(samples, keys=GUITAR_KEYS):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])
    input_name = session.get_inputs()[0].name
    length = (len(samples) + HOP - 1) // HOP
    onsets = np.empty((length, keys.stop - keys.start), dtype=np.float32)
    frames = np.empty_like(onsets)
    padded = np.pad(samples, (EDGE * HOP, WINDOW))
    # The model normalizes each window, even the almost silent end of a fade.
    floor = max(np.max(np.abs(samples)) * 0.008, 1e-4)
    for pos in range(0, length, STEP):
        block = padded[pos * HOP : pos * HOP + WINDOW]
        count = min(STEP, length - pos)
        if np.max(np.abs(block)) < floor:
            onsets[pos : pos + count] = frames[pos : pos + count] = 0
            continue
        attack, sustain = session.run(
            ["StatefulPartitionedCall:2", "StatefulPartitionedCall:1"],
            {input_name: block[None, :, None]},
        )
        onsets[pos : pos + count] = attack[0, EDGE : EDGE + count, keys]
        frames[pos : pos + count] = sustain[0, EDGE : EDGE + count, keys]
    return onsets, frames


def _decode(onsets, frames, duration, low=LOW):
    """Keep distinct attacks backed by a sustained pitch, including chords."""
    peaks = np.pad(onsets, ((1, 1), (0, 0)))
    candidates = (onsets >= 0.5) & (onsets > peaks[:-2]) & (onsets >= peaks[2:])
    notes = []
    for key in range(frames.shape[1]):
        active = frames[:, key]
        attacks = []
        for index in np.flatnonzero(candidates[:, key]):
            start = int(index)
            # A ringing string can keep triggering weak peaks long after
            # the attack. Demand stronger evidence to retrigger that pitch.
            if start and onsets[start, key] < 0.68 and active[max(0, start - 8) : start].mean() > 0.32:
                continue
            # Ignore short transients and weak harmonics of a much louder note.
            head = active[start : start + 10]
            if np.count_nonzero(head >= 0.32) < 5 or head.max() < 0.4:
                continue
            if attacks and start - attacks[-1] < 6:
                if onsets[start, key] > onsets[attacks[-1], key]:
                    attacks[-1] = start
            else:
                attacks.append(start)

        for start, limit in zip(attacks, attacks[1:] + [len(active)]):
            end = start + 5
            gaps = 0
            while end < limit and gaps < 4:
                gaps = gaps + 1 if active[end] < 0.3 else 0
                end += 1
            end = max(start + 5, end - gaps)
            # Use absolute sample positions for timing. The rounded model
            # window duration would otherwise accumulate drift over minutes.
            time = round(start * HOP / RATE, 3)
            stop = min(duration, round(end * HOP / RATE, 3))
            if stop > time:
                notes.append({
                    "time": time,
                    "duration": round(stop - time, 3),
                    "midi": low + key,
                    "velocity": round(float(active[start:end].mean()), 3),
                })
    return sorted(notes, key=lambda note: note["time"])


def _tempo(notes):
    """Estimate a beat interval from autocorrelation of the onset envelope."""
    if len(notes) < 4:
        return 120
    ticks = np.rint([n["time"] * 100 for n in notes]).astype(int)
    envelope = np.zeros(ticks[-1] + 1)
    np.maximum.at(envelope, ticks, [n["velocity"] for n in notes])
    # A little timing tolerance for human performances and model jitter.
    envelope = np.convolve(envelope, np.exp(-0.5 * (np.arange(-6, 7) / 2) ** 2))
    size = 1 << (2 * len(envelope) - 1).bit_length()
    corr = np.fft.irfft(np.abs(np.fft.rfft(envelope, size)) ** 2)
    bpms = np.arange(60, 191)
    lags = 6000 / bpms
    score = np.zeros_like(lags)
    for multiple in range(1, 5):
        score += np.interp(
            lags * multiple, np.arange(len(envelope)), corr[:len(envelope)], right=0,
        ) / multiple
    # Favour common practice tempi in ambiguous half/double-time passages.
    score *= np.exp(-0.5 * np.log2(bpms / 110) ** 2)
    return int(bpms[np.argmax(score)]) if score.max() > 0.01 else 120


def _waveform(samples):
    edges = np.linspace(0, len(samples), min(1000, len(samples)) + 1, dtype=int)
    energy = np.add.reduceat(samples * samples, edges[:-1]) / np.diff(edges)
    compressed = energy ** 0.25
    return np.round(compressed / max(compressed.max(), 1e-8), 3).tolist()


def _piano(samples, duration):
    # Demucs can leave faint guitar/vocal bleed for minutes. Gate on the
    # actual stem level, before Basic Pitch normalizes each prediction.
    energy = np.add.reduceat(samples * samples, np.arange(0, len(samples), HOP))
    rms = np.sqrt(energy / HOP)
    floor = max(.0012, np.percentile(rms, 99) * .03)
    if not np.any(rms >= floor):
        return {"notes": []}
    onsets, frames = _predict(samples, PIANO_KEYS)
    frames[rms < floor] = 0
    notes = _decode(onsets, frames, duration, low=21)
    return {"notes": [n for n in notes if n["velocity"] >= .43 and n["duration"] >= .08]}


def _stem_audio(path, rate, duration):
    from imageio_ffmpeg import get_ffmpeg_exe

    audio = subprocess.run([
        get_ffmpeg_exe(), "-nostdin", "-v", "error", "-protocol_whitelist", "file",
        "-f", "mp3", "-i", str(path), "-t", str(duration), "-vn", "-af", "highpass=f=25",
        "-ac", "1", "-ar", str(rate), "-f", "f32le", "-",
    ], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=60)
    samples = np.frombuffer(audio.stdout, dtype="<f4")
    if not len(samples) or not np.isfinite(samples).all():
        raise ValueError("Piste vide ou illisible.")
    return samples


def transcribe(path: str) -> dict:
    with wave.open(str(path), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("Format attendu : WAV mono 22 050 Hz, PCM 16 bits.")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32)
    if not len(samples):
        raise ValueError("Le fichier audio est vide.")
    samples /= 32768
    duration = round(len(samples) / RATE, 3)
    notes = _decode(*_predict(samples), duration)
    bpm = _tempo(notes)
    pitch = annotate(samples, notes)
    result = {"duration": duration, "bpm": bpm, "waveform": _waveform(samples), "notes": notes, "pitch": pitch}
    for instrument, rate in (("bass", bass.RATE), ("piano", RATE)):
        stem = Path(path).with_name(f"{instrument}.mp3")
        if not stem.is_file() or stem.is_symlink():
            continue
        try:
            samples = _stem_audio(stem, rate, duration)
            result[instrument] = bass.analyze(samples) if instrument == "bass" else _piano(samples, duration)
        except Exception:
            # A damaged stem must not cost the guitarist a full separation.
            logging.exception("%s transcription failed", instrument)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav")
    print(json.dumps(transcribe(parser.parse_args().wav), allow_nan=False, separators=(",", ":")))
