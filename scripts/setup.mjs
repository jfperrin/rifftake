import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const run = (bin, ...args) => {
  const task = spawnSync(bin, args, { stdio: 'inherit' })
  if (task.error) throw task.error
  if (task.status !== 0) process.exit(task.status || 1)
}

const python = '.venv/bin/python'
if (process.argv.includes('--if-needed') && existsSync(python) &&
  spawnSync(python, ['-c', 'import fastapi, uvicorn, multipart, yt_dlp, numpy, imageio_ffmpeg, onnxruntime, cv2, importlib.util; assert all(importlib.util.find_spec(p) for p in ("mediapipe", "faster_whisper"))']).status === 0) {
  process.exit(0)
}
const usingUv = spawnSync('uv', ['--version']).status === 0
if (usingUv) {
  if (!existsSync(python)) run('uv', 'venv', '--python', '>=3.11', '.venv')
  run('uv', 'pip', 'install', '--python', python, '-r', 'backend/requirements.txt')
} else {
  if (!existsSync(python)) run('python3', '-m', 'venv', '.venv')
  run(python, '-m', 'pip', 'install', '-r', 'backend/requirements.txt')
}
