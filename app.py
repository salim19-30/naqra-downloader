"""Naqra (نقرة) - Fast, clean social media video downloader backend."""

from __future__ import annotations

import ipaddress
import mimetypes
import os
import re
import shutil
import socket
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, urlparse

import yt_dlp
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DOWNLOAD_ROOT = Path(tempfile.gettempdir()) / "naqra_downloads"
DOWNLOAD_ROOT.mkdir(parents=True, exist_ok=True)

JOB_TTL_SECONDS = 20 * 60  # Clean up finished jobs and temp files after 20 min
MAX_FILESIZE_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB safety cap
FORMAT_ID_RE = re.compile(r"^[a-zA-Z0-9._+\-]{1,64}$")
ALLOWED_MODES = {"video", "audio"}
ALLOWED_QUALITIES = {"best", "2160", "1440", "1080", "720", "480", "360"}

app = FastAPI(title="نقرة - محمّل الفيديوهات", version="1.0.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

_jobs_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}


def has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None


def detect_platform(url_or_extractor: str) -> tuple[str, str]:
    """Return (platform_key, arabic_label)."""
    s = (url_or_extractor or "").lower()
    mapping = [
        (("youtube.com", "youtu.be", "youtube"), ("youtube", "يوتيوب")),
        (("tiktok.com", "vt.tiktok", "vm.tiktok", "tiktok"), ("tiktok", "تيك توك")),
        (("instagram.com", "instagr.am", "instagram"), ("instagram", "إنستغرام")),
        (("twitter.com", "x.com", "t.co", "twitter"), ("twitter", "إكس (تويتر)")),
        (("facebook.com", "fb.watch", "fb.com", "facebook"), ("facebook", "فيسبوك")),
        (("snapchat.com", "snapchat"), ("snapchat", "سناب شات")),
        (("reddit.com", "redd.it", "reddit"), ("reddit", "ريديت")),
        (("vimeo.com", "vimeo"), ("vimeo", "فيميو")),
        (("pinterest.com", "pin.it", "pinterest"), ("pinterest", "بينترست")),
        (("dailymotion.com", "dai.ly", "dailymotion"), ("dailymotion", "ديلي موشن")),
        (("twitch.tv", "twitch"), ("twitch", "تويتش")),
        (("threads.net", "threads"), ("threads", "ثريدز")),
        (("soundcloud.com", "soundcloud"), ("soundcloud", "ساوند كلاود")),
    ]
    for tokens, result in mapping:
        if any(tok in s for tok in tokens):
            return result
    return ("other", "منصة أخرى")


def validate_url(raw_url: str) -> str:
    """Validate URL format and reject private/loopback/local addresses (SSRF guard)."""
    url = (raw_url or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="يرجى إدخال رابط الفيديو أولاً.")
    if len(url) > 2048:
        raise HTTPException(status_code=400, detail="الرابط طويل جداً.")
    if not url.startswith(("http://", "https://")):
        url = "https://" + url

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="يُسمح فقط بروابط http و https.")
    if not parsed.hostname:
        raise HTTPException(status_code=400, detail="الرابط غير صالح. تأكد من نسخه كاملاً.")
    if parsed.username or parsed.password:
        raise HTTPException(status_code=400, detail="الرابط يحتوي على بيانات دخول غير مسموح بها.")

    hostname = parsed.hostname.lower().strip(".")
    if hostname in ("localhost", "localhost.localdomain") or hostname.endswith(".local"):
        raise HTTPException(status_code=400, detail="لا يمكن تحميل الروابط المحلية.")

    # Resolve hostname and verify none of its IPs are internal/private.
    try:
        addr_info = socket.getaddrinfo(hostname, None, proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        raise HTTPException(status_code=400, detail="تعذّر الوصول إلى هذا النطاق. تحقق من صحة الرابط.")

    for info in addr_info:
        ip_str = info[4][0]
        try:
            ip_obj = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        ):
            raise HTTPException(status_code=400, detail="العنوان يشير إلى شبكة خاصة غير مسموح بها.")

    return url


def translate_ytdlp_error(exc: Exception) -> str:
    msg = str(exc)
    low = msg.lower()
    if "cancelled" in low:
        return "تم إلغاء التحميل."
    if "private video" in low or "is private" in low:
        return "هذا الفيديو خاص ولا يمكن تحميله."
    if "sign in" in low or "login required" in low or "cookies" in low:
        return "تتطلب هذه المنصة تسجيل الدخول للوصول إلى هذا الفيديو."
    if "age" in low and "restrict" in low:
        return "هذا الفيديو مقيّد بالفئة العمرية."
    if "geo" in low or "not available in your country" in low:
        return "هذا الفيديو غير متاح في المنطقة الجغرافية للخادم."
    if "video unavailable" in low or "has been removed" in low or "not found" in low or "404" in low:
        return "الفيديو غير متاح أو تم حذفه."
    if "unsupported url" in low:
        return "هذا الرابط غير مدعوم حالياً. تأكد أنه رابط فيديو مباشر."
    if "unable to extract" in low:
        return "تعذّر استخراج بيانات الفيديو. قد تكون المنصة غيّرت حمايتها مؤقتاً."
    if "file is larger than max-filesize" in low:
        return "حجم الفيديو يتجاوز الحد الأقصى المسموح به (2 جيجابايت)."
    if "timed out" in low or "timeout" in low:
        return "انتهت مهلة الاتصال بالمنصة. يرجى المحاولة مرة أخرى."
    return "حدث خطأ أثناء معالجة الرابط. تأكد من أن الفيديو متاح للعموم وحاول مجدداً."


def sanitize_filename(name: str, fallback: str = "video") -> str:
    """Keep Arabic & Unicode readable while removing dangerous path characters."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]+', " ", name or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        cleaned = fallback
    return cleaned[:120]


def make_content_disposition(filename: str) -> str:
    ascii_fallback = re.sub(r"[^\x20-\x7e]+", "_", filename).strip(" ._") or "download"
    # Keep extension if present
    ext = Path(filename).suffix
    if ext and not ascii_fallback.endswith(ext):
        ascii_fallback = f"naqra_video{ext}"
    quoted = quote(filename, safe="")
    return f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{quoted}'


def estimate_filesize(fmt: dict[str, Any], duration: Optional[float]) -> Optional[int]:
    size = fmt.get("filesize") or fmt.get("filesize_approx")
    if size and size > 0:
        return int(size)
    tbr = fmt.get("tbr")
    if tbr and duration and duration > 0:
        return int((tbr * 1000 / 8) * duration)
    return None


def build_format_options(info: dict[str, Any], ffmpeg_ok: bool) -> list[dict[str, Any]]:
    """Produce a clean, deduplicated list of video and audio options."""
    formats = info.get("formats") or []
    duration = info.get("duration")

    best_audio_size = 0
    audio_candidates = [
        f for f in formats if f.get("vcodec") == "none" and f.get("acodec") not in (None, "none")
    ]
    if audio_candidates:
        best_audio = max(audio_candidates, key=lambda f: f.get("abr") or f.get("tbr") or 0)
        best_audio_size = estimate_filesize(best_audio, duration) or 0

    options: list[dict[str, Any]] = []
    seen_heights: dict[int, dict[str, Any]] = {}

    for f in formats:
        vcodec = f.get("vcodec")
        acodec = f.get("acodec")
        if vcodec in (None, "none"):
            continue
        height = f.get("height")
        if not height or height < 144:
            continue

        ext = (f.get("ext") or "mp4").lower()
        is_progressive = acodec not in (None, "none")
        if not ffmpeg_ok and not is_progressive:
            continue

        # Score preference: MP4/H264 > progressive > higher bitrate
        score = 0
        if ext == "mp4":
            score += 40
        if isinstance(vcodec, str) and vcodec.startswith("avc1"):
            score += 30
        if is_progressive:
            score += 15
        score += min(20, (f.get("tbr") or 0) / 500)

        existing = seen_heights.get(height)
        if existing is None or score > existing["_score"]:
            v_size = estimate_filesize(f, duration)
            total_size = None
            if v_size:
                total_size = v_size if is_progressive else v_size + best_audio_size

            # Pick selector string that guarantees video + audio
            if is_progressive:
                selector = str(f.get("format_id"))
            else:
                selector = f"bestvideo[height<={height}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<={height}]+bestaudio/best[height<={height}]"

            seen_heights[height] = {
                "_score": score,
                "id": f"v_{height}",
                "mode": "video",
                "height": int(height),
                "quality": str(int(height)),
                "label": f"{int(height)}p" + (" HD" if height in (720, 1080) else " 2K" if height == 1440 else " 4K" if height >= 2160 else ""),
                "ext": "mp4" if ffmpeg_ok else ext,
                "filesize": total_size,
                "fps": int(f["fps"]) if f.get("fps") else None,
                "is_progressive": is_progressive,
                "selector": selector,
            }

    for h in sorted(seen_heights.keys(), reverse=True):
        item = seen_heights[h]
        item.pop("_score", None)
        options.append(item)

    # Always ensure there is a "best" option even for platforms without height metadata (e.g. TikTok/X)
    if not options:
        fallback_size = estimate_filesize(info, duration)
        options.append(
            {
                "id": "v_best",
                "mode": "video",
                "height": info.get("height") or 0,
                "quality": "best",
                "label": "أفضل جودة متاحة",
                "ext": "mp4",
                "filesize": fallback_size,
                "fps": None,
                "is_progressive": True,
                "selector": "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" if ffmpeg_ok else "best[ext=mp4]/best",
            }
        )

    # Add audio-only option
    if audio_candidates or info.get("url") or formats:
        est_audio = best_audio_size
        if not est_audio and duration and ffmpeg_ok:
            est_audio = int((192 * 1000 / 8) * duration)
        options.append(
            {
                "id": "a_best",
                "mode": "audio",
                "height": 0,
                "quality": "best",
                "label": "صوت MP3 (192kbps)" if ffmpeg_ok else "صوت فقط (M4A)",
                "ext": "mp3" if ffmpeg_ok else "m4a",
                "filesize": est_audio or None,
                "fps": None,
                "is_progressive": True,
                "selector": "bestaudio/best",
            }
        )

    return options


def cleanup_job_dir(job_id: str) -> None:
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            return
        job_dir = job.get("job_dir")
        job["cleaned"] = True
    if job_dir and Path(job_dir).exists():
        shutil.rmtree(job_dir, ignore_errors=True)


def _janitor_loop() -> None:
    while True:
        time.sleep(120)
        now = time.time()
        to_remove: list[tuple[str, Optional[str]]] = []
        with _jobs_lock:
            for jid, job in list(_jobs.items()):
                if now - job.get("updated_at", now) > JOB_TTL_SECONDS:
                    to_remove.append((jid, job.get("job_dir")))
                    del _jobs[jid]
        for _, job_dir in to_remove:
            if job_dir and Path(job_dir).exists():
                shutil.rmtree(job_dir, ignore_errors=True)


threading.Thread(target=_janitor_loop, daemon=True).start()


def _base_ydl_opts() -> dict[str, Any]:
    return {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "socket_timeout": 20,
        "retries": 2,
        "fragment_retries": 2,
        "max_filesize": MAX_FILESIZE_BYTES,
        "geo_bypass": True,
        "http_headers": {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/131.0.0.0 Safari/537.36"
            )
        },
    }


def _choose_format_selector(mode: str, quality: str, ffmpeg_ok: bool) -> str:
    if mode == "audio":
        return "bestaudio/best"
    if quality in ("2160", "1440", "1080", "720", "480", "360"):
        h = int(quality)
        if ffmpeg_ok:
            return (
                f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
                f"bestvideo[height<={h}]+bestaudio/"
                f"best[height<={h}][ext=mp4]/best[height<={h}]/best"
            )
        return f"best[height<={h}][ext=mp4]/best[height<={h}]/best[ext=mp4]/best"
    if ffmpeg_ok:
        return "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best"
    return "best[ext=mp4]/best"


def _run_download_job(job_id: str, url: str, mode: str, quality: str, custom_format: Optional[str]) -> None:
    ffmpeg_ok = has_ffmpeg()
    job_dir = DOWNLOAD_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            return
        cancel_event: threading.Event = job["cancel_event"]
        job["job_dir"] = str(job_dir)
        job["status"] = "starting"
        job["updated_at"] = time.time()

    def progress_hook(d: dict[str, Any]) -> None:
        if cancel_event.is_set():
            raise yt_dlp.utils.DownloadError("cancelled")
        status = d.get("status")
        now = time.time()
        with _jobs_lock:
            j = _jobs.get(job_id)
            if not j:
                return
            j["updated_at"] = now
            if status == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                downloaded = d.get("downloaded_bytes") or 0
                pct = round((downloaded / total) * 100, 1) if total > 0 else j.get("percent", 0)
                j["status"] = "downloading"
                j["percent"] = min(99.5, max(0.0, pct))
                j["downloaded_bytes"] = int(downloaded)
                j["total_bytes"] = int(total) if total else None
                j["speed_bytes"] = float(d.get("speed") or 0)
                j["eta_seconds"] = int(d["eta"]) if d.get("eta") is not None else None
            elif status == "finished":
                j["status"] = "processing"
                j["percent"] = 99.0
                j["eta_seconds"] = 0

    def postprocessor_hook(d: dict[str, Any]) -> None:
        if cancel_event.is_set():
            raise yt_dlp.utils.DownloadError("cancelled")
        with _jobs_lock:
            j = _jobs.get(job_id)
            if j:
                j["status"] = "processing"
                j["updated_at"] = time.time()

    opts = _base_ydl_opts()
    opts.update(
        {
            "outtmpl": str(job_dir / "%(title).100B.%(ext)s"),
            "format": custom_format or _choose_format_selector(mode, quality, ffmpeg_ok),
            "progress_hooks": [progress_hook],
            "postprocessor_hooks": [postprocessor_hook],
        }
    )

    if mode == "audio" and ffmpeg_ok:
        opts["postprocessors"] = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",
            }
        ]
    elif mode == "video" and ffmpeg_ok:
        opts["merge_output_format"] = "mp4"

    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=True)
            title = sanitize_filename((info or {}).get("title") or "naqra_video")

        # Locate the produced file (ignore .part / .ytdl leftovers)
        files = [
            p
            for p in job_dir.iterdir()
            if p.is_file() and not p.name.endswith((".part", ".ytdl", ".temp"))
        ]
        if not files:
            raise RuntimeError("No output file produced")

        output_file = max(files, key=lambda p: p.stat().st_size)
        ext = output_file.suffix or (".mp3" if mode == "audio" else ".mp4")
        download_name = sanitize_filename(f"{title}") + ext
        file_size = output_file.stat().st_size

        with _jobs_lock:
            j = _jobs.get(job_id)
            if j:
                j["status"] = "ready"
                j["percent"] = 100.0
                j["file_path"] = str(output_file)
                j["filename"] = download_name
                j["filesize"] = file_size
                j["eta_seconds"] = 0
                j["updated_at"] = time.time()
    except Exception as exc:
        err_msg = translate_ytdlp_error(exc)
        with _jobs_lock:
            j = _jobs.get(job_id)
            if j:
                j["status"] = "cancelled" if cancel_event.is_set() else "error"
                j["error"] = err_msg
                j["updated_at"] = time.time()
        shutil.rmtree(job_dir, ignore_errors=True)


# --- Pydantic Models ---
class InfoRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)


class DownloadRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)
    mode: str = Field(default="video")
    quality: str = Field(default="best")
    format_selector: Optional[str] = Field(default=None, max_length=180)


# --- Routes ---
@app.get("/")
async def index():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "yt_dlp_version": yt_dlp.version.__version__,
        "ffmpeg": has_ffmpeg(),
    }


@app.post("/api/info")
async def get_info(payload: InfoRequest):
    url = validate_url(payload.url)
    ffmpeg_ok = has_ffmpeg()

    opts = _base_ydl_opts()
    opts["skip_download"] = True

    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=translate_ytdlp_error(exc))

    if not info:
        raise HTTPException(status_code=422, detail="لم يتم العثور على معلومات لهذا الفيديو.")

    # If a playlist/channel slips through, take the first entry
    if info.get("_type") == "playlist" and info.get("entries"):
        entries = [e for e in info["entries"] if e]
        if not entries:
            raise HTTPException(status_code=422, detail="قائمة التشغيل فارغة.")
        info = entries[0]

    extractor = info.get("extractor_key") or info.get("extractor") or url
    platform_key, platform_label = detect_platform(f"{url} {extractor}")
    formats = build_format_options(info, ffmpeg_ok)

    upload_date = info.get("upload_date")
    formatted_date = None
    if upload_date and len(upload_date) == 8 and upload_date.isdigit():
        formatted_date = f"{upload_date[:4]}-{upload_date[4:6]}-{upload_date[6:8]}"

    return {
        "id": info.get("id"),
        "title": info.get("title") or "فيديو بدون عنوان",
        "uploader": info.get("uploader") or info.get("channel") or info.get("creator") or "",
        "duration": info.get("duration"),
        "view_count": info.get("view_count"),
        "upload_date": formatted_date,
        "thumbnail": info.get("thumbnail"),
        "webpage_url": info.get("webpage_url") or url,
        "platform": platform_key,
        "platform_label": platform_label,
        "ffmpeg": ffmpeg_ok,
        "formats": formats,
    }


@app.post("/api/download")
async def start_download(payload: DownloadRequest):
    url = validate_url(payload.url)
    mode = payload.mode.lower().strip()
    quality = payload.quality.lower().strip()

    if mode not in ALLOWED_MODES:
        raise HTTPException(status_code=400, detail="وضع التحميل غير صالح.")
    if quality not in ALLOWED_QUALITIES:
        quality = "best"

    # Reject unsafe custom format strings (allow only yt-dlp selector chars)
    custom_format = None
    if payload.format_selector:
        cleaned = payload.format_selector.strip()
        if re.fullmatch(r"[a-zA-Z0-9._+\-\[\]=<>/ ]{1,160}", cleaned):
            custom_format = cleaned

    job_id = uuid.uuid4().hex
    now = time.time()
    with _jobs_lock:
        _jobs[job_id] = {
            "id": job_id,
            "status": "queued",
            "percent": 0.0,
            "downloaded_bytes": 0,
            "total_bytes": None,
            "speed_bytes": 0.0,
            "eta_seconds": None,
            "filename": None,
            "filesize": None,
            "file_path": None,
            "error": None,
            "job_dir": None,
            "cancel_event": threading.Event(),
            "created_at": now,
            "updated_at": now,
        }

    thread = threading.Thread(
        target=_run_download_job,
        args=(job_id, url, mode, quality, custom_format),
        daemon=True,
    )
    thread.start()

    return {"job_id": job_id, "status": "queued"}


@app.get("/api/progress/{job_id}")
async def get_progress(job_id: str):
    if not re.fullmatch(r"[a-f0-9]{32}", job_id):
        raise HTTPException(status_code=400, detail="معرّف المهمة غير صالح.")
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="لم يتم العثور على مهمة التحميل أو انتهت صلاحيتها.")
        return {
            "id": job["id"],
            "status": job["status"],
            "percent": job["percent"],
            "downloaded_bytes": job["downloaded_bytes"],
            "total_bytes": job["total_bytes"],
            "speed_bytes": job["speed_bytes"],
            "eta_seconds": job["eta_seconds"],
            "filename": job["filename"],
            "filesize": job["filesize"],
            "error": job["error"],
        }


@app.post("/api/cancel/{job_id}")
async def cancel_job(job_id: str):
    if not re.fullmatch(r"[a-f0-9]{32}", job_id):
        raise HTTPException(status_code=400, detail="معرّف المهمة غير صالح.")
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="المهمة غير موجودة.")
        job["cancel_event"].set()
        if job["status"] in ("queued", "starting"):
            job["status"] = "cancelled"
    return {"status": "cancelling"}


@app.get("/api/file/{job_id}")
async def download_file(job_id: str, background_tasks: BackgroundTasks):
    if not re.fullmatch(r"[a-f0-9]{32}", job_id):
        raise HTTPException(status_code=400, detail="معرّف المهمة غير صالح.")
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="انتهت صلاحية رابط التحميل. يرجى المحاولة مجدداً.")
        if job["status"] != "ready" or not job.get("file_path"):
            raise HTTPException(status_code=409, detail="الملف غير جاهز للتحميل بعد.")
        file_path = Path(job["file_path"])
        filename = job["filename"] or file_path.name

    if not file_path.exists():
        raise HTTPException(status_code=410, detail="تم حذف الملف المؤقت بالفعل.")

    mime_type, _ = mimetypes.guess_type(filename)
    if not mime_type:
        mime_type = "application/octet-stream"

    # Schedule cleanup shortly after streaming completes
    background_tasks.add_task(cleanup_job_dir, job_id)

    return FileResponse(
        path=str(file_path),
        media_type=mime_type,
        headers={
            "Content-Disposition": make_content_disposition(filename),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@app.exception_handler(404)
async def custom_404(request: Request, exc: HTTPException):
    if request.url.path.startswith("/api/"):
        return JSONResponse(status_code=404, content={"detail": "المسار غير موجود."})
    return FileResponse(str(STATIC_DIR / "index.html"), status_code=404)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=False)
