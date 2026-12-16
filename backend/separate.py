"""Stream the six HT-Demucs estimates to local, sample-aligned audio tracks."""

from contextlib import ExitStack
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
import onnxruntime as ort
from imageio_ffmpeg import get_ffmpeg_exe

MODEL = Path(__file__).resolve().parents[1] / ".models" / "htdemucs_6s.onnx"
URL = "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s.onnx"
DIGEST = "48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a"
RATE = 44100
SIZE = 343980
OVERLAP = SIZE // 4
STEMS = ("drums", "bass", "other", "vocals", "guitar", "piano")
GUITAR = STEMS.index("guitar")
OTHER = STEMS.index("other")
POINTS = 512
FRAME_BYTES = 2 * np.dtype("<f4").itemsize
HEADROOM = 10 ** (-2 / 20)  # 2 dB for MP3 encoding and playback resampling.


class TooLong(ValueError):
    """Report the duration limit separately from decoding and model errors."""


def verified(path: Path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == DIGEST


def ensure_model():
    if MODEL.exists() and verified(MODEL):
        return
    MODEL.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=MODEL.parent) as temp:
        file = Path(temp) / "download"
        with urllib.request.urlopen(URL, timeout=90) as response, file.open("wb") as target:
            shutil.copyfileobj(response, target, 1024**2)
        if not verified(file):
            raise ValueError("Empreinte du modèle Demucs incorrecte.")
        file.replace(MODEL)


def ffmpeg(*args):
    subprocess.run([get_ffmpeg_exe(), "-nostdin", "-v", "error", "-y", *args],
                   check=True, timeout=90)


def chunks(source, count, predict):
    """Yield the mix and six estimates for each completed overlap-add region."""
    window = np.bartlett(SIZE).astype(np.float32)
    block = np.zeros((1, 2, SIZE), dtype=np.float32)
    stride = SIZE - OVERLAP
    tail = weights = None
    for start in range(-OVERLAP // 2, count, stride):
        lo, hi = max(0, start), min(start + SIZE, count)
        segment = slice(lo - start, hi - start)
        source.seek(lo * FRAME_BYTES)
        mix = np.frombuffer(source.read((hi - lo) * FRAME_BYTES), dtype="<f4").reshape(-1, 2)
        block.fill(0)
        block[0, :, segment] = mix.T
        stems = np.ascontiguousarray(predict(block)[:, :, segment].transpose(0, 2, 1))
        weight = window[segment].copy()
        stems *= weight[None, :, None]
        if tail is not None:
            stems[:, :len(weights)] += tail
            weight[:len(weights)] += weights
        # The next prediction can only affect the last OVERLAP frames. Retain
        # their unnormalised sum, releasing the rest as soon as it is written.
        end = min(start + stride, count) - lo
        tail = stems[:, end:].copy()
        weights = weight[end:].copy()
        stems[:, :end] /= weight[None, :end, None]
        yield mix[:end], stems[:, :end]


def _waveforms(energy, edges):
    rms = np.sqrt(energy / (2 * np.maximum(1, np.diff(edges))))
    # Per-lane display scale. A floor at -40 dBFS keeps quiet leakage from
    # looking like a full-volume instrument when that instrument is absent.
    rms /= np.maximum(.01, rms.max(axis=1, keepdims=True))
    return dict(zip(STEMS, rms.round(5).tolist()))


def separate(raw: Path, work: Path, progress=None):
    ensure_model()
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(8, os.cpu_count() or 2)
    session = ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])

    def predict(block):
        return session.run(["stems"], {"mix": block})[0][0]

    count = raw.stat().st_size // FRAME_BYTES
    edges = np.linspace(0, count, POINTS + 1, dtype=np.int64)
    energy = np.zeros((len(STEMS), POINTS))
    position = 0
    peak = HEADROOM
    transcription_peak = 1.
    with ExitStack() as stack:
        source = stack.enter_context(raw.open("rb"))
        streams = [stack.enter_context((work / f"{name}.f32").open("wb"))
                   for name in (*STEMS, "backing")]
        for mix, stems in chunks(source, count, predict):
            # Demucs outputs need not sum to the original. Give unassigned
            # sound to "other" while leaving the guitar estimate intact.
            stems[OTHER] += mix - stems.sum(axis=0)
            guitar = stems[GUITAR]
            backing = mix - guitar
            # At any sample the loudest subset contains all positive or all
            # negative contributions. Measure this bound across both channels.
            bound = .5 * np.max(np.abs(stems).sum(axis=0) + np.abs(mix))
            if not np.isfinite(bound):
                raise ValueError("Échantillon audio invalide.")
            peak = max(peak, float(bound))
            transcription_peak = max(transcription_peak, np.abs(guitar).max(), np.abs(backing).max())

            local = (edges - position).clip(0, len(mix))
            for i in np.flatnonzero(np.diff(local)):
                region = stems[:, local[i]:local[i+1]]
                energy[:, i] += np.einsum("ijk,ijk->i", region, region, dtype=np.float64)
            position += len(mix)
            for stream, audio in zip(streams, (*stems, backing)):
                audio.astype("<f4", copy=False).tofile(stream)
            if progress:
                # Count only the finalized overlap-add region, once all
                # seven streams have received those exact stereo frames.
                progress(position)
    return HEADROOM / peak, 1. / float(transcription_peak), _waveforms(energy, edges)


def write_tracks(work: Path, wav: Path, folder: Path, gain, transcription_gain, progress=None):
    for encoded, name in enumerate((*STEMS, "backing"), 1):
        path = work / f"{name}.f32"
        source = ["-f", "f32le", "-ac", "2", "-ar", str(RATE), "-i", str(path)]
        if name == "guitar":
            # Keep the original gain rule and uncompressed input for note
            # detection, independent of how much headroom the mixer needs.
            ffmpeg(*source, "-af", f"volume={transcription_gain}", "-ac", "1",
                   "-ar", "22050", "-c:a", "pcm_s16le", str(wav))
        ffmpeg(*source, "-af", f"volume={gain}", "-c:a", "libmp3lame",
               "-b:a", "192k", str(folder / f"{name}.mp3"))
        path.unlink()
        if progress:
            progress(encoded)


def process(source: Path, wav: Path, folder: Path):
    from backend.server import LOCAL_INPUT, MAX_SECONDS, PROGRESS_FILE
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        work = Path(temp)
        raw = work / "mix.f32"
        ffmpeg(*LOCAL_INPUT, "-i", str(source), "-map", "0:a:0", "-vn",
               "-t", str(MAX_SECONDS + 1), "-ar", str(RATE), "-ac", "2", "-f", "f32le", str(raw))
        size = raw.stat().st_size
        if size > MAX_SECONDS * RATE * FRAME_BYTES:
            raise TooLong("Durée non prise en charge.")
        if size == 0 or size % FRAME_BYTES:
            raise ValueError("Piste audio vide ou incomplète.")
        total = size // FRAME_BYTES
        path = folder / PROGRESS_FILE

        def report(processed, encoded=None):
            update = {"processed": processed / RATE, "total": total / RATE}
            if encoded is not None:
                update["encoded"] = encoded
            # One writer per job. Pollers always see a complete snapshot.
            temporary = path.with_suffix(".tmp")
            try:
                temporary.write_text(json.dumps(update), encoding="utf-8")
                temporary.replace(path)
            except OSError:
                # Progress is optional. Do not lose a successful separation.
                pass

        report(0)
        gain, transcription_gain, waveforms = separate(raw, work, report)
        raw.unlink()
        report(total, 0)
        write_tracks(work, wav, folder, gain, transcription_gain, lambda n: report(total, n))
        (folder / "waveforms.json").write_text(json.dumps(waveforms, allow_nan=False))


if __name__ == "__main__":
    try:
        process(*map(Path, sys.argv[1:]))
    except TooLong:
        sys.exit(3)
