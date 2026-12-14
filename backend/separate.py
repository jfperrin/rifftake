"""Separate the guitar with HT-Demucs 6s. All working audio stays on this machine."""

import hashlib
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
GUITAR = 4  # drums, bass, other, vocals, guitar, piano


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


def chunks(samples: np.ndarray, predict):
    # Retain context beyond each edge. Normalizing the overlap after summing
    # keeps the recombined signal at a constant level, including both ends.
    count = samples.shape[0]
    audio = np.zeros_like(samples)
    weight = np.zeros(count, dtype=np.float32)
    window = np.bartlett(SIZE).astype(np.float32)
    block = np.zeros((1, 2, SIZE), dtype=np.float32)
    for start in range(-OVERLAP // 2, count, SIZE - OVERLAP):
        lo, hi = max(0, start), min(start + SIZE, count)
        segment = slice(lo - start, hi - start)
        block.fill(0)
        block[0, :, segment] = samples[lo:hi].T
        audio[lo:hi] += predict(block)[:, segment].T * window[segment, None]
        weight[lo:hi] += window[segment]
    audio /= weight[:, None]
    return audio


def separate(samples):
    ensure_model()
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(8, os.cpu_count() or 2)
    session = ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])

    def guitar(block):
        return session.run(["stems"], {"mix": block})[0][0, GUITAR]

    return chunks(samples, guitar)


def write_tracks(samples, guitar, wav: Path, folder: Path):
    # Use the actual residual instead of summing five independent estimates.
    # This preserves the parts of the performance missed by all six heads.
    backing = samples - guitar
    peak = max(1.0, np.max(np.abs(backing)), np.max(np.abs(guitar)))
    raw = folder / "out.f32"
    for name, audio in [("guitar", guitar), ("backing", backing)]:
        (audio / peak).astype("<f4", copy=False).tofile(raw)
        source = ["-f", "f32le", "-ac", "2", "-ar", str(RATE), "-i", str(raw)]
        # Transcribe the uncompressed guitar, preserving sample alignment.
        if name == "guitar":
            ffmpeg(*source, "-ac", "1", "-ar", "22050", "-c:a", "pcm_s16le", str(wav))
        ffmpeg(*source, "-c:a", "libmp3lame", "-b:a", "192k", str(folder / (name + ".mp3")))
    raw.unlink()


def process(source: Path, wav: Path, folder: Path):
    from backend.server import MAX_SECONDS
    raw = folder / "mix.f32"
    ffmpeg("-protocol_whitelist", "file",
           "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,flac,ogg,aac,aiff,avi,asf,mpeg,mpegts",
           "-i", str(source), "-map", "0:a:0", "-vn", "-t", str(MAX_SECONDS + 1),
           "-ar", str(RATE), "-ac", "2", "-f", "f32le", str(raw))
    size = raw.stat().st_size
    if not 0 < size <= MAX_SECONDS * RATE * 2 * 4:
        raise ValueError("Durée non prise en charge.")
    samples = np.fromfile(raw, dtype="<f4").reshape(-1, 2)
    raw.unlink()
    guitar = separate(samples)
    write_tracks(samples, guitar, wav, folder)


if __name__ == "__main__":
    process(*map(Path, sys.argv[1:]))
