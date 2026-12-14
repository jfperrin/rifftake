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
from starlette.background import BackgroundTask

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 200 * 1024**2
MAX_SECONDS = 15 * 60
IDLE_SECONDS = 3600
INSTRUMENTS = ("guitar", "drums", "bass", "other", "vocals", "piano")
STEMS = (*INSTRUMENTS, "backing")
LOCAL_INPUT = (
    "-protocol_whitelist", "file",
    "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,flac,ogg,aac,aiff,avi,asf,mpeg,mpegts",
)
SEPARATION_ERROR = (
    "Impossible d’isoler la guitare. Vérifiez le modèle de séparation "
    "ou réessayez sans isoler la guitare."
)
TOO_LARGE = "Le fichier dépasse la limite de 200 Mio."
TOO_LONG = "Choisissez un extrait de 15 minutes maximum."
LIVE_ERROR = "Les diffusions en direct ne sont pas prises en charge. Attendez la publication de la rediffusion."
UPCOMING_ERROR = "Cette diffusion n’a pas encore commencé."
UNKNOWN_DURATION = "YouTube n’a pas fourni la durée de cette vidéo. Vous pouvez importer son fichier."
YOUTUBE_ERROR = (
    "Impossible de récupérer le son sur YouTube. Vérifiez que la vidéo est publique "
    "ou importez directement votre fichier audio ou vidéo."
)
VIDEO_ERROR = "Impossible de récupérer les images sur YouTube. Importez directement la vidéo."
NO_TAB = (
    "Aucune tablature ni position fiable sur le manche. Essayez un plan rapproché en HD "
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
    app.state.separation = asyncio.Lock()
    app.state.download = asyncio.Lock()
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


async def run(*args: str, timeout: int, failure: str, exit_errors: dict[int, str] | None = None) -> bytes:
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
        raise MediaError((exit_errors or {}).get(process.returncode, failure))
    return output


def duration_error(duration: float) -> str:
    minutes, seconds = divmod(round(duration), 60)
    return f"Cette vidéo dure {minutes} min {seconds:02d} s. {TOO_LONG}"


async def youtube(
    video_id: str, source: Path, *, video: bool = False, budget: int = MAX_BYTES,
    max_height: int = 1080,
) -> str:
    # Construct the URL here; no arbitrary host, path, or CLI options from clients.
    selector = "bestaudio/best"
    if video:
        # Skip known oversized streams before ranking the remaining resolutions.
        limits = f"[height<={max_height}][filesize<=?{budget}][filesize_approx<=?{budget}]"
        selector = "/".join((
            f"bestvideo{limits}[ext=mp4][vcodec^=avc1]", f"bestvideo{limits}[ext=mp4]",
            f"best{limits}[ext=mp4]", f"bestvideo{limits}", f"best{limits}",
        ))
    failure = VIDEO_ERROR if video else YOUTUBE_ERROR
    # Print metadata before the match filter runs. A filtered stream can
    # otherwise look like a successful command with empty output.
    output = await run(
        sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-playlist", "--no-plugin-dirs",
        "--no-cache-dir", "--no-warnings", "--no-progress", "--no-simulate",
        "--js-runtimes", "node", "--socket-timeout", "12", "--retries", "1",
        "--fragment-retries", "1", "--extractor-retries", "1",
        "--max-filesize", str(budget), "--match-filter",
        f"!is_live & live_status!=?is_upcoming & duration <= {MAX_SECONDS}",
        "--print", "pre_process:meta:%(.{duration,live_status,is_live})j",
        "--print", "before_dl:format:%(.{title,filesize,filesize_approx})j",
        "-f", selector, "-o", str(source),
        f"https://www.youtube.com/watch?v={video_id}",
        timeout=300 if video else 120, failure=failure,
    )
    fields = {}
    for line in output.splitlines():
        key, _, value = line.partition(b":")
        if key in {b"meta", b"format"}:
            fields[key] = json.loads(value)
    if b"meta" not in fields:
        raise MediaError(failure)
    meta = fields[b"meta"]
    if meta.get("is_live") or meta.get("live_status") == "is_live":
        raise MediaError(LIVE_ERROR)
    if meta.get("live_status") == "is_upcoming":
        raise MediaError(UPCOMING_ERROR)
    if not meta.get("duration"):
        raise MediaError(UNKNOWN_DURATION)
    if meta["duration"] > MAX_SECONDS:
        raise MediaError(duration_error(meta["duration"]))
    selected = fields.get(b"format", {})
    size = selected.get("filesize") or selected.get("filesize_approx") or 0
    if (source.stat().st_size if source.is_file() else size) > budget:
        raise MediaError(TOO_LARGE)
    if not source.is_file() or not selected.get("title"):
        raise MediaError(failure)
    return selected["title"]


async def convert(source: Path, wav: Path):
    # No playlists, external references or network access in the decoder.
    await run(
        get_ffmpeg_exe(), "-nostdin", "-v", "error", *LOCAL_INPUT,
        "-i", str(source), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "22050",
        "-t", str(MAX_SECONDS + 1), "-c:a", "pcm_s16le", str(wav),
        timeout=60, failure="Piste audio illisible ou absente. Essayez un fichier MP3, WAV, MP4 ou WebM.",
    )


async def make_mp4(video_id: str, duration: float, folder: Path) -> Path:
    if not 0 < duration <= MAX_SECONDS:
        raise MediaError(duration_error(duration))
    sound = folder / "sound.media"
    output = folder / "video.mp4"
    await youtube(video_id, sound)
    # Reserve room for AAC at 160 kb/s and MP4 container overhead.
    budget = MAX_BYTES - max(sound.stat().st_size, int(duration * 20_000)) - 512 * 1024
    if budget <= 0:
        raise MediaError(TOO_LARGE)
    for height in (1080, 720, 480):
        picture = folder / f"picture-{height}.media"
        try:
            await youtube(video_id, picture, video=True, budget=budget, max_height=height)
        except MediaError as exc:
            # Fragmented streams do not always declare their size in advance.
            if str(exc) != TOO_LARGE or height == 480:
                raise
            picture.unlink(missing_ok=True)
            continue
        await run(
            get_ffmpeg_exe(), "-nostdin", "-v", "error", *LOCAL_INPUT, "-i", str(picture),
            *LOCAL_INPUT, "-i", str(sound), "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
            "-t", str(MAX_SECONDS), str(output),
            timeout=180, failure="Impossible d’assembler cette vidéo en MP4.",
        )
        picture.unlink()
        if output.stat().st_size <= MAX_BYTES:
            sound.unlink()
            return output
        output.unlink()
    raise MediaError(TOO_LARGE)


def validate_wav(wav: Path):
    with wave.open(str(wav), "rb") as audio:
        if audio.getnframes() > MAX_SECONDS * audio.getframerate():
            raise MediaError(TOO_LONG)
        if audio.getnframes() == 0:
            raise MediaError("La piste audio est vide.")


def read_waveforms(folder: Path) -> dict:
    path = folder / "waveforms.json"
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 256 * 1024:
        raise MediaError(SEPARATION_ERROR)
    try:
        data = json.loads(path.read_bytes())
    except ValueError as exc:
        raise MediaError(SEPARATION_ERROR) from exc
    if not isinstance(data, dict) or set(data) != set(INSTRUMENTS):
        raise MediaError(SEPARATION_ERROR)
    for samples in data.values():
        if not isinstance(samples, list) or len(samples) != 512 or not all(
            type(value) in (float, int) and 0 <= value <= 1 for value in samples
        ):
            raise MediaError(SEPARATION_ERROR)
    return data


def save_stems(folder: Path) -> TemporaryDirectory:
    # Only the allowlisted MP3s survive cleanup of the work directory.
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
        async with (app.state.separation if job.isolate else app.state.slot):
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
                    timeout=1800, failure=SEPARATION_ERROR, exit_errors={3: TOO_LONG},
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
                if notes:
                    result["notes"] = notes
                else:
                    # The audio still determines the pitches. The video only
                    # narrows down the playable area of the neck.
                    job.status = "locating"
                    positions = json.loads(await run(
                        sys.executable, "-m", "backend.position_scan", str(source),
                        timeout=1200, failure="Impossible de repérer les cases sur le manche.",
                    ))
                    if not positions or not result["notes"]:
                        raise MediaError(NO_TAB)
                    result["positions"] = positions
            elif not job.isolate and not result["notes"]:
                raise MediaError("Aucune note détectée. Essayez un passage où la guitare est plus audible.")
            if job.isolate:
                result["stems"] = read_waveforms(source.parent)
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


@app.post("/api/jobs/{job_id}/download")
async def download(job_id: str):
    job = jobs.get(job_id)
    if not job or not job.video_id:
        raise HTTPException(404, "Analyse YouTube introuvable ou expirée.")
    if job.status != "done" or not job.result:
        raise HTTPException(409, "La transcription doit être terminée avant le téléchargement.")
    if app.state.download.locked():
        raise HTTPException(429, "Une vidéo est déjà en préparation. Réessayez dans un instant.")
    keep_alive(job)
    directory = TemporaryDirectory(prefix="riffline-download-")
    try:
        async with app.state.download:
            output = await make_mp4(job.video_id, job.result["duration"], Path(directory.name))
        return FileResponse(
            output, filename=f"Riffline-{job.video_id}.mp4", media_type="video/mp4",
            headers={"Cache-Control": "private, no-store"},
            background=BackgroundTask(directory.cleanup),
        )
    except BaseException as exc:
        directory.cleanup()
        if isinstance(exc, MediaError):
            raise HTTPException(413 if str(exc) == TOO_LARGE else 422, str(exc)) from exc
        if isinstance(exc, TimeoutError):
            raise HTTPException(504, "La préparation de la vidéo a pris trop de temps.") from exc
        raise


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
