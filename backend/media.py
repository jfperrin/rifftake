"""Shared subprocess handling and decoder restrictions for local media."""

import asyncio
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCAL_INPUT = (
    "-protocol_whitelist", "file",
    "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,flac,ogg,aac,aiff,avi,asf,mpeg,mpegts",
)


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
