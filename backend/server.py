"""Local, single-process API. Audio never outlives the job that needs it."""

import asyncio
import json
import logging
import sys
import wave
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from imageio_ffmpeg import get_ffmpeg_exe
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 200 * 1024**2
MAX_SECONDS = 600
IDLE_SECONDS = 3600
STEMS = ("guitar", "backing")
SEPARATION_ERROR = (
    "Impossible d’isoler la guitare. Vérifiez le modèle de séparation "
    "ou réessayez sans isoler la guitare."
)
TOO_LARGE = "Le fichier dépasse la limite de 200 Mio."
TOO_LONG = "Choisissez un extrait de 10 minutes maximum."
YOUTUBE_ERROR = (
    "Impossible de récupérer le son sur YouTube. Vérifiez que la vidéo est publique "
    "ou importez directement votre fichier audio ou vidéo."
)
VIDEO_ERROR = "Impossible de récupérer les images sur YouTube. Importez directement la vidéo."
NO_TAB = (
    "Aucune tablature reconnue à l’écran. Essayez une vidéo avec six lignes bien visibles "
    "ou choisissez la transcription audio."
)


@dataclass
class Job:
    video_id: str | None
    isolate: bool = False
    visual: bool = False
    status: str = "queued"
    result: dict | None = None
    error: str | None = None
    stems: TemporaryDirectory | None = None
    expiry: asyncio.TimerHandle | None = None
    task: asyncio.Task | None = None
    id: str = field(default_factory=lambda: uuid4().hex)


jobs: dict[str, Job] = {}


def discard(job: Job):
    jobs.pop(job.id, None)
    if job.expiry:
        job.expiry.cancel()
    if job.stems:
        job.stems.cleanup()


def keep_alive(job: Job):
    # Expire even if the server receives no more requests.
    if job.expiry:
        job.expiry.cancel()
    job.expiry = asyncio.get_running_loop().call_later(IDLE_SECONDS, discard, job)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Avoid loading several copies of the transcription model at once.
    app.state.slot = asyncio.Lock()
    yield
    pending = [job.task for job in jobs.values() if job.task and not job.task.done()]
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    for job in list(jobs.values()):
        discard(job)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(RequestValidationError)
async def invalid_input(request: Request, exc: RequestValidationError):
    detail = ("Sélectionnez un fichier audio ou vidéo." if request.url.path == "/api/upload"
              else "L’identifiant de la vidéo YouTube est invalide.")
    return JSONResponse({"detail": detail}, status_code=422)


@app.middleware("http")
async def check_request(request: Request, call_next):
    if request.method in {"POST", "DELETE"}:
        if request.headers.get("sec-fetch-site") == "cross-site":
            return JSONResponse({"detail": "Origine non autorisée."}, status_code=403)
        if request.method == "POST":
            # Bound the request before Starlette spools any multipart fields.
            size = request.headers.get("content-length", "")
            if not size.isdecimal() or len(size) > 16:
                return JSONResponse({"detail": "Taille du fichier requise."}, status_code=411)
            limit = MAX_BYTES + 65536 if request.url.path == "/api/upload" else 4096
            if int(size) > limit:
                return JSONResponse({"detail": TOO_LARGE}, status_code=413)
    return await call_next(request)


class MediaError(Exception):
    """An error that can be presented as-is to the guitarist."""


async def run(*args: str, timeout: int, failure: str) -> bytes:
    process = await asyncio.create_subprocess_exec(
        *args, cwd=ROOT, stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        output, _ = await asyncio.wait_for(process.communicate(), timeout)
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    if process.returncode != 0:
        raise MediaError(failure)
    return output


async def youtube(video_id: str, source: Path, *, video: bool = False, budget: int = MAX_BYTES) -> str:
    # Construct the URL here; no arbitrary host, path, or CLI options from clients.
    selector = "bestaudio/best"
    if video:
        selector = "bestvideo[height<=1080][ext=mp4]/bestvideo[height<=1080]/best[height<=1080]"
    output = await run(
        sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-playlist", "--no-plugin-dirs",
        "--no-cache-dir", "--no-warnings", "--no-progress", "--no-simulate",
        "--js-runtimes", "node", "--socket-timeout", "12", "--retries", "1",
        "--fragment-retries", "1", "--extractor-retries", "1",
        "--max-filesize", str(budget), "--match-filter", f"!is_live & duration <= {MAX_SECONDS}",
        "--print", "before_dl:%(title)j", "-f", selector, "-o", str(source),
        f"https://www.youtube.com/watch?v={video_id}",
        timeout=300 if video else 120, failure=VIDEO_ERROR if video else YOUTUBE_ERROR,
    )
    if not output.strip():
        raise MediaError(f"Les directs ne sont pas pris en charge. {TOO_LONG}")
    if not source.is_file() or source.stat().st_size > budget:
        raise MediaError(TOO_LARGE)
    return json.loads(output)


async def convert(source: Path, wav: Path):
    # No playlists, external references or network access in the decoder.
    await run(
        get_ffmpeg_exe(), "-nostdin", "-v", "error", "-protocol_whitelist", "file",
        "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,flac,ogg,aac,aiff,avi,asf,mpeg,mpegts",
        "-i", str(source), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "22050",
        "-t", str(MAX_SECONDS + 1), "-c:a", "pcm_s16le", str(wav),
        timeout=60, failure="Piste audio illisible ou absente. Essayez un fichier MP3, WAV, MP4 ou WebM.",
    )


def validate_wav(wav: Path):
    with wave.open(str(wav), "rb") as audio:
        if audio.getnframes() > MAX_SECONDS * audio.getframerate():
            raise MediaError(TOO_LONG)
        if audio.getnframes() == 0:
            raise MediaError("La piste audio est vide.")


def save_stems(folder: Path) -> TemporaryDirectory:
    # Only the two playable files may survive cleanup of the work directory.
    directory = TemporaryDirectory(prefix="riffline-audio-")
    try:
        for stem in STEMS:
            path = folder / f"{stem}.mp3"
            if path.is_symlink() or not path.is_file() or not path.stat().st_size:
                raise MediaError(SEPARATION_ERROR)
            path.replace(Path(directory.name) / path.name)
    except BaseException:
        directory.cleanup()
        raise
    return directory


async def analyze(job: Job, source: Path, title: str):
    try:
        async with app.state.slot:
            job.status = "extracting"
            if job.video_id:
                title = await youtube(job.video_id, source)
            budget = MAX_BYTES - source.stat().st_size
            if budget < 0:
                raise MediaError(TOO_LARGE)
            wav = source.with_suffix(".wav")
            if job.isolate:
                job.status = "separating"
                await run(
                    sys.executable, "-m", "backend.separate", str(source), str(wav), str(source.parent),
                    timeout=1800, failure=SEPARATION_ERROR,
                )
            else:
                await convert(source, wav)
            # Uploaded videos contain both streams. A separate YouTube video
            # track is only fetched after the audio duration has been checked.
            if not job.visual or job.video_id:
                source.unlink(missing_ok=True)
            validate_wav(wav)
            job.status = "transcribing"
            data = await run(
                sys.executable, "-m", "backend.transcribe", str(wav),
                timeout=600, failure="La transcription a échoué. Vérifiez l’installation du modèle audio.",
            )
            result = json.loads(data)
            if job.visual:
                job.status = "reading"
                if job.video_id:
                    if not budget:
                        raise MediaError(TOO_LARGE)
                    await youtube(job.video_id, source, video=True, budget=budget)
                notes = json.loads(await run(
                    sys.executable, "-m", "backend.visual_tab", str(source),
                    timeout=1800, failure="Lecture de la tablature impossible. Vérifiez la piste vidéo.",
                ))
                if not isinstance(notes, list) or not notes:
                    raise MediaError(NO_TAB)
                result["notes"] = notes
            elif not result["notes"]:
                raise MediaError("Aucune note détectée. Essayez un passage où la guitare est plus audible.")
            if job.isolate:
                job.stems = save_stems(source.parent)
            job.result = {"title": title, **result}
            job.status = "done"
    except MediaError as exc:
        job.error = str(exc)
    except TimeoutError:
        job.error = "Le traitement a pris trop de temps. Essayez un extrait plus court."
    except Exception:
        logging.exception("Transcription failed")
        job.error = "Impossible d’analyser la piste audio."
    finally:
        if job.error:
            job.status = "error"
        if job.status in {"done", "error"}:
            keep_alive(job)


async def submit(
    video_id: str | None = None,
    upload: UploadFile | None = None,
    isolate: bool = False,
    visual: bool = False,
):
    if isolate and visual:
        raise HTTPException(422, "Choisissez soit la lecture à l’écran, soit l’isolation de la guitare.")
    if video_id:
        for job in jobs.values():
            if (job.video_id, job.isolate, job.visual) == (video_id, isolate, visual) and job.status != "error":
                if job.status == "done":
                    keep_alive(job)
                return {"id": job.id}
    # Reserve the slot before the first await so concurrent uploads are bounded.
    if sum(job.expiry is None for job in jobs.values()) >= 4:
        raise HTTPException(429, "Quatre analyses sont déjà en cours. Réessayez dans un instant.")
    if len(jobs) >= 16:
        discard(min((job for job in jobs.values() if job.expiry), key=lambda j: j.expiry.when()))
    directory = TemporaryDirectory(prefix="riffline-")
    source = Path(directory.name) / "source.media"
    job = Job(video_id, isolate, visual)
    jobs[job.id] = job
    title = "Enregistrement"
    try:
        if upload:
            if not upload.size:
                raise HTTPException(400, "Le fichier est vide.")
            if upload.size > MAX_BYTES:
                raise HTTPException(413, TOO_LARGE)
            title = Path(upload.filename or "").stem.strip()[:200] or title
            with source.open("wb") as stream:
                while chunk := await upload.read(1024**2):
                    stream.write(chunk)
        job.task = asyncio.create_task(analyze(job, source, title))
        # Also clean up if cancelled while still queued.
        job.task.add_done_callback(lambda _: directory.cleanup())
    except BaseException:
        directory.cleanup()
        del jobs[job.id]
        raise
    return {"id": job.id}


class YouTubeSource(BaseModel):
    videoId: str = Field(pattern=r"^[a-zA-Z0-9_-]{11}$")
    isolate: bool = False
    visual: bool = False


@app.post("/api/jobs", status_code=202)
async def video(source: YouTubeSource):
    return await submit(video_id=source.videoId, isolate=source.isolate, visual=source.visual)


@app.post("/api/upload", status_code=202)
async def upload(file: UploadFile, isolate: bool = False, visual: bool = False):
    return await submit(upload=file, isolate=isolate, visual=visual)


@app.get("/api/jobs/{job_id}")
async def status(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "Analyse introuvable ou expirée.")
    job = jobs[job_id]
    if job.expiry:
        keep_alive(job)
    return {"status": job.status, "result": job.result, "error": job.error}


@app.api_route("/api/jobs/{job_id}/{stem}.mp3", methods=["GET", "HEAD"])
async def audio(job_id: str, stem: str):
    job = jobs.get(job_id)
    if stem not in STEMS or not job or job.status != "done" or not job.stems:
        raise HTTPException(404, "Piste introuvable ou expirée.")
    keep_alive(job)
    return FileResponse(
        Path(job.stems.name) / f"{stem}.mp3", media_type="audio/mpeg",
        headers={"Cache-Control": "private, no-store"},
    )


@app.delete("/api/jobs/{job_id}", status_code=204)
async def cancel(job_id: str):
    job = jobs.get(job_id)
    if not job:
        return
    discard(job)
    if job.task and not job.task.done():
        job.task.cancel()
        await asyncio.gather(job.task, return_exceptions=True)


if (ROOT / "dist").is_dir():
    app.mount("/", StaticFiles(directory=ROOT / "dist", html=True))
