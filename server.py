import base64
import hashlib
import hmac
import html
import json
import math
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import time
import unicodedata
import weakref
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote

import requests
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2 import service_account
from pydantic import BaseModel
from requests.adapters import HTTPAdapter

BASE_DIR = Path(__file__).resolve().parent
TEMPLATES_DIR = BASE_DIR / "templates"
STATIC_DIR = BASE_DIR / "static"

# /var/data on Linux/Railway for persistent DB + custom covers; ./data on Windows.
DEFAULT_DATA_DIR = "/var/data" if os.name != "nt" else str(BASE_DIR / "data")
DATA_DIR = Path(os.getenv("DATA_DIR", DEFAULT_DATA_DIR))
# Store disposable video/image caches in ephemeral /tmp on Linux/Railway so the 500 MB persistent volume never fills up!
DEFAULT_CACHE_ROOT = (
    str(Path(tempfile.gettempdir()) / "drive-video-streaming-cache")
    if os.name != "nt"
    else str(DATA_DIR)
)
CACHE_ROOT = Path(os.getenv("CACHE_DIR", DEFAULT_CACHE_ROOT))
CACHE_DIR = CACHE_ROOT / "cache"
SUBTITLE_CACHE_DIR = CACHE_DIR / "_subtitles"
IMAGE_CACHE_DIR = CACHE_ROOT / "images"
COVERS_DIR = DATA_DIR / "covers"
CUSTOM_SUBS_DIR = DATA_DIR / "subtitles"
DB_FILE = DATA_DIR / "progress.db"
LOCAL_SERVICE_ACCOUNT_FILE = BASE_DIR / "service-account.json"

SITE_NAME = os.getenv("SITE_NAME", "Rạp Nhà").strip() or "Rạp Nhà"
DRIVE_ROOT_FOLDER_ID = os.getenv("DRIVE_ROOT_FOLDER_ID", "1-l0SF3-SpaN3GopA5R2Aezqc17y539C9")
DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files/"
DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
CHUNK_SIZE = 8 * 1024 * 1024
# Tuned for Railway's 500 MB volume by default (~240 MiB video cache + ~36 MiB image cache + >=96 MiB free reserve).
MAX_CACHE_TOTAL = int(os.getenv("MAX_CACHE_BYTES", str(240 * 1024 * 1024)))
MAX_IMAGE_CACHE_TOTAL = int(os.getenv("MAX_IMAGE_CACHE_BYTES", str(36 * 1024 * 1024)))
MIN_FREE_DISK_BYTES = int(os.getenv("MIN_FREE_DISK_BYTES", str(96 * 1024 * 1024)))
MAX_CUSTOM_COVER_BYTES = 1024 * 1024
MAX_SUBTITLE_BYTES = 5 * 1024 * 1024
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_INFO_BYTES = 256 * 1024
PREFETCH_CHUNKS = 1
PREFETCH_WORKERS = 2
LIBRARY_TTL = 60
REFRESH_COOLDOWN = 15
METADATA_TTL = 300
VIDEO_EXTENSIONS = {".mp4", ".m4v", ".webm", ".mov", ".ts", ".mkv"}
SUBTITLE_EXTENSIONS = {".srt", ".vtt"}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
POSTER_NAMES = {"poster", "cover", "folder", "bia"}
BACKDROP_NAMES = {"backdrop", "fanart", "background", "banner"}
INFO_NAMES = {"info.json", "metadata.json"}
THUMB_WIDTHS = {480, 1280}
FOLDER_MIME = "application/vnd.google-apps.folder"
SHORTCUT_MIME = "application/vnd.google-apps.shortcut"
AUX_SUBFOLDER_NAMES = {"subs", "sub", "subtitles", "subtitle", "artwork", "art", "extras", "extra", "sample", "samples", "ost", ".git", "__macosx"}
EXT_MIME_TYPES = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/mp4",
    ".mkv": "video/x-matroska",
    ".ts": "video/mp2t",
}
CACHE_ADMIN_TOKEN = os.getenv("CACHE_ADMIN_TOKEN", "").strip()

TMDB_API_KEY = os.getenv("TMDB_API_KEY", "").strip()
TMDB_READ_TOKEN = os.getenv("TMDB_READ_TOKEN", "").strip()
TMDB_LANGUAGE = os.getenv("TMDB_LANGUAGE", "vi-VN").strip() or "vi-VN"
TMDB_IMAGE_SIZES = {"w185", "w342", "w500", "w780", "w1280", "original"}
META_TTL_FOUND = 30 * 86400
META_TTL_MISSING = 3 * 86400
META_TTL_ERROR = 3600

DRIVE_FIELDS = (
    "files(id,name,mimeType,size,modifiedTime,thumbnailLink,hasThumbnail,"
    "videoMediaMetadata,shortcutDetails)"
)
SIMPLE_DRIVE_FIELDS = "files(id,name,mimeType,size,modifiedTime)"

LANGUAGE_LABELS = {
    "vi": ("Tiếng Việt", "vi"),
    "vie": ("Tiếng Việt", "vi"),
    "vn": ("Tiếng Việt", "vi"),
    "viet": ("Tiếng Việt", "vi"),
    "en": ("English", "en"),
    "eng": ("English", "en"),
    "ja": ("日本語", "ja"),
    "jpn": ("日本語", "ja"),
    "ko": ("한국어", "ko"),
    "kor": ("한국어", "ko"),
    "zh": ("中文", "zh"),
    "chs": ("中文 (简体)", "zh"),
    "cht": ("中文 (繁體)", "zh"),
    "fr": ("Français", "fr"),
    "es": ("Español", "es"),
}

YEAR_PATTERN = re.compile(r"(?<!\d)(19\d{2}|20[0-3]\d)(?!\d)")
QUALITY_PATTERN = re.compile(
    r"(?<![\w])(2160p|1080p|720p|576p|480p|4k|uhd|hdr10\+?|hdr|dolby ?vision|bluray|blu-ray|bdrip|brrip|"
    r"web-?dl|webrip|hdrip|dvdrip|hdtv|x26[45]|h ?26[45]|hevc|aac\d?|ac3|eac3|dts(?:-hd)?|ddp?\d?|"
    r"10bit|8bit|remux|proper|repack|extended|unrated|vietsub|thuyết minh|thuyet minh|lồng tiếng|long tieng)"
    r"(?![\w]).*$",
    re.IGNORECASE,
)


class _ChunkLock:
    """Weakref-compatible lock wrapper."""

    __slots__ = ("_lock", "__weakref__")

    def __init__(self):
        self._lock = threading.Lock()

    def __enter__(self):
        self._lock.acquire()
        return self

    def __exit__(self, exc_type, exc, tb):
        self._lock.release()
        return False


class ProgressPayload(BaseModel):
    viewer_id: str = ""
    position: float = 0.0
    duration: float = 0.0
    completed: bool = False


class CustomMetaPayload(BaseModel):
    title: str = ""
    alt_title: str = ""
    year: int | None = None
    rating: float | None = None
    genres: list[str] | str = []
    tagline: str = ""
    overview: str = ""
    poster_url: str = ""
    backdrop_url: str = ""
    poster_data: str = ""
    backdrop_data: str = ""
    clear_poster: bool = False
    clear_backdrop: bool = False
    intro_start: float | None = None
    intro_end: float | None = None


class TmdbSettingPayload(BaseModel):
    api_key: str = ""


class AutoFetchPayload(BaseModel):
    mode: str = "missing"


class SubtitleUploadPayload(BaseModel):
    filename: str = "subtitle.srt"
    content_base64: str = ""
    lang: str = "vi"
    label: str = ""
    set_default: bool = True
    target: str = "auto"


class OAuthSettingPayload(BaseModel):
    client_id: str = ""
    client_secret: str = ""
    refresh_token: str = ""


class DriveUploadFallbackError(RuntimeError):
    """Raised when uploading a subtitle directly to Google Drive fails and should fall back to server storage."""


storage_lock = threading.Lock()
storage_initialized = False

credentials_instance = None
credentials_lock = threading.Lock()
oauth_token_lock = threading.Lock()
oauth_token_cache = {"token": "", "expires_at": 0.0, "sig": ""}
thread_local = threading.local()

metadata_cache = {}
metadata_lock = threading.Lock()

chunk_locks = weakref.WeakValueDictionary()
chunk_locks_guard = threading.Lock()
evict_lock = threading.Lock()
image_evict_lock = threading.Lock()

library_cache = None
library_cache_time = 0.0
library_lock = threading.Lock()
last_manual_refresh = 0.0
refresh_cooldown_lock = threading.Lock()

title_meta = {}
custom_meta = {}
custom_subtitles_by_key = {}
custom_subtitles_by_video = {}
app_settings = {}
meta_lock = threading.Lock()
enrich_guard = threading.Lock()
enrich_pending = False
enrich_state = {
    "running": False,
    "done": 0,
    "total": 0,
    "updated": 0,
    "current": "",
    "finished_at": 0,
}

executor = ThreadPoolExecutor(max_workers=PREFETCH_WORKERS)
enrich_executor = ThreadPoolExecutor(max_workers=1)
scan_executor = ThreadPoolExecutor(max_workers=4)


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def _purge_temp_files(*directories: Path):
    for directory in directories:
        if not directory.exists():
            continue
        for tmp in directory.rglob("*.tmp"):
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass


def _remove_dir_contents_and_self(path: Path):
    if not path.exists():
        return
    try:
        shutil.rmtree(path, ignore_errors=True)
    except OSError:
        pass


def _activate_data_dir(target_dir: Path, cache_root: Path = None):
    global DATA_DIR, CACHE_ROOT, CACHE_DIR, SUBTITLE_CACHE_DIR, IMAGE_CACHE_DIR, COVERS_DIR, CUSTOM_SUBS_DIR, DB_FILE
    DATA_DIR = target_dir
    if cache_root is not None:
        CACHE_ROOT = cache_root
    elif os.getenv("CACHE_DIR"):
        CACHE_ROOT = Path(os.getenv("CACHE_DIR"))
    elif os.name != "nt":
        CACHE_ROOT = Path(tempfile.gettempdir()) / "drive-video-streaming-cache"
    else:
        CACHE_ROOT = DATA_DIR

    CACHE_DIR = CACHE_ROOT / "cache"
    SUBTITLE_CACHE_DIR = CACHE_DIR / "_subtitles"
    IMAGE_CACHE_DIR = CACHE_ROOT / "images"
    COVERS_DIR = DATA_DIR / "covers"
    CUSTOM_SUBS_DIR = DATA_DIR / "subtitles"
    DB_FILE = DATA_DIR / "progress.db"

    # Rescue maxed-out 500 MB Railway volumes FIRST: wipe legacy cache/images folders inside DATA_DIR
    # when ephemeral CACHE_ROOT is separated from persistent DATA_DIR.
    try:
        separated = CACHE_ROOT.resolve() != DATA_DIR.resolve()
    except OSError:
        separated = CACHE_ROOT != DATA_DIR
    if separated:
        _remove_dir_contents_and_self(DATA_DIR / "cache")
        _remove_dir_contents_and_self(DATA_DIR / "images")

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    SUBTITLE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    IMAGE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    CUSTOM_SUBS_DIR.mkdir(parents=True, exist_ok=True)
    DB_FILE.parent.mkdir(parents=True, exist_ok=True)
    _purge_temp_files(CACHE_DIR, IMAGE_CACHE_DIR, COVERS_DIR, CUSTOM_SUBS_DIR)
    evict_cache()
    evict_images()
    probe = DATA_DIR / ".write_probe"
    probe.write_bytes(b"ok")
    probe.unlink(missing_ok=True)


def ensure_storage():
    global storage_initialized
    if storage_initialized:
        return
    with storage_lock:
        if storage_initialized:
            return
        try:
            _activate_data_dir(DATA_DIR)
        except OSError:
            fallback = Path(tempfile.gettempdir()) / "drive-video-streaming"
            _activate_data_dir(fallback, cache_root=fallback)
        init_db()
        load_title_meta()
        load_custom_meta()
        load_custom_subtitles()
        load_app_settings()
        storage_initialized = True


def db_connect():
    return sqlite3.connect(DB_FILE, timeout=30)


def _run_db_write(callback):
    for attempt in range(2):
        connection = db_connect()
        try:
            result = callback(connection)
            connection.commit()
            return result
        except sqlite3.OperationalError:
            if attempt == 0:
                # Emergency cache shrink if SQLite hits disk full
                evict_cache(force_limit=MAX_CACHE_TOTAL // 2)
                evict_images(force_limit=0)
                continue
            raise
        finally:
            connection.close()


def init_db():
    def _setup(connection):
        try:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.Error:
            pass
        connection.execute(
            "CREATE TABLE IF NOT EXISTS progress ("
            "viewer_id TEXT NOT NULL, "
            "video_key TEXT NOT NULL, "
            "position REAL NOT NULL DEFAULT 0, "
            "duration REAL NOT NULL DEFAULT 0, "
            "completed INTEGER NOT NULL DEFAULT 0, "
            "updated_at INTEGER NOT NULL, "
            "PRIMARY KEY (viewer_id, video_key)"
            ")"
        )
        cols = {row[1] for row in connection.execute("PRAGMA table_info(progress)").fetchall()}
        if "completed" not in cols:
            connection.execute("ALTER TABLE progress ADD COLUMN completed INTEGER NOT NULL DEFAULT 0")
            connection.execute(
                "UPDATE progress SET completed = 1 WHERE duration > 0 AND position = 0"
            )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_progress_viewer "
            "ON progress (viewer_id, updated_at DESC)"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS title_meta ("
            "title_key TEXT PRIMARY KEY, "
            "data TEXT NOT NULL, "
            "updated_at INTEGER NOT NULL"
            ")"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS custom_meta ("
            "title_key TEXT PRIMARY KEY, "
            "data TEXT NOT NULL, "
            "updated_at INTEGER NOT NULL"
            ")"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS app_settings ("
            "key TEXT PRIMARY KEY, "
            "value TEXT NOT NULL"
            ")"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS custom_subtitles ("
            "sub_key TEXT PRIMARY KEY, "
            "video_key TEXT NOT NULL, "
            "label TEXT NOT NULL, "
            "lang TEXT NOT NULL DEFAULT 'vi', "
            "filename TEXT NOT NULL, "
            "original_name TEXT NOT NULL DEFAULT '', "
            "size INTEGER NOT NULL DEFAULT 0, "
            "is_default INTEGER NOT NULL DEFAULT 0, "
            "created_at INTEGER NOT NULL"
            ")"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_custom_subtitles_video "
            "ON custom_subtitles (video_key, created_at DESC)"
        )

    _run_db_write(_setup)


def load_title_meta():
    connection = db_connect()
    try:
        rows = connection.execute("SELECT title_key, data FROM title_meta").fetchall()
    finally:
        connection.close()
    loaded = {}
    for key, raw in rows:
        try:
            loaded[key] = json.loads(raw)
        except (TypeError, ValueError):
            continue
    with meta_lock:
        title_meta.clear()
        title_meta.update(loaded)


def save_title_meta(key, data):
    _run_db_write(
        lambda conn: conn.execute(
            "INSERT INTO title_meta (title_key, data, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(title_key) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at",
            (key, json.dumps(data, ensure_ascii=False), int(time.time())),
        )
    )


def load_custom_meta():
    connection = db_connect()
    try:
        rows = connection.execute("SELECT title_key, data, updated_at FROM custom_meta").fetchall()
    finally:
        connection.close()
    loaded = {}
    for key, raw, updated_at in rows:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                parsed["updated_at"] = int(updated_at or 0)
                loaded[key] = parsed
        except (TypeError, ValueError):
            continue
    with meta_lock:
        custom_meta.clear()
        custom_meta.update(loaded)


def save_custom_meta_db(key, data):
    now = int(time.time())
    payload = dict(data)
    payload["updated_at"] = now
    _run_db_write(
        lambda conn: conn.execute(
            "INSERT INTO custom_meta (title_key, data, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(title_key) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at",
            (key, json.dumps(payload, ensure_ascii=False), now),
        )
    )
    with meta_lock:
        custom_meta[key] = payload
    return payload


def delete_custom_meta_db(key):
    _run_db_write(lambda conn: conn.execute("DELETE FROM custom_meta WHERE title_key=?", (key,)))
    with meta_lock:
        old = custom_meta.pop(key, None)
    if old:
        for field in ("poster_file", "backdrop_file"):
            fname = old.get(field)
            if fname:
                try:
                    (COVERS_DIR / fname).unlink(missing_ok=True)
                except OSError:
                    pass


def load_app_settings():
    connection = db_connect()
    try:
        rows = connection.execute("SELECT key, value FROM app_settings").fetchall()
    finally:
        connection.close()
    with meta_lock:
        app_settings.clear()
        for k, v in rows:
            app_settings[k] = v


def save_app_setting(key, value):
    if value:
        _run_db_write(
            lambda conn: conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, value),
            )
        )
    else:
        _run_db_write(lambda conn: conn.execute("DELETE FROM app_settings WHERE key=?", (key,)))
    with meta_lock:
        if value:
            app_settings[key] = value
        else:
            app_settings.pop(key, None)


def _rebuild_custom_subtitles_index_locked(records_by_key):
    custom_subtitles_by_key.clear()
    custom_subtitles_by_video.clear()
    for rec in records_by_key.values():
        custom_subtitles_by_key[rec["sub_key"]] = rec
        custom_subtitles_by_video.setdefault(rec["video_key"], []).append(rec)
    for items in custom_subtitles_by_video.values():
        items.sort(
            key=lambda r: (
                0 if r.get("is_default") else 1,
                -int(r.get("created_at") or 0),
                natural_sort_key(r.get("label") or ""),
            )
        )


def load_custom_subtitles():
    connection = db_connect()
    try:
        rows = connection.execute(
            "SELECT sub_key, video_key, label, lang, filename, original_name, size, is_default, created_at "
            "FROM custom_subtitles ORDER BY created_at DESC"
        ).fetchall()
    finally:
        connection.close()
    loaded = {}
    for sub_key, video_key, label, lang, filename, original_name, size, is_default, created_at in rows:
        loaded[sub_key] = {
            "sub_key": str(sub_key),
            "video_key": str(video_key),
            "label": str(label),
            "lang": str(lang or "vi"),
            "filename": str(filename),
            "original_name": str(original_name or ""),
            "size": int(size or 0),
            "is_default": bool(is_default),
            "created_at": int(created_at or 0),
        }
    with meta_lock:
        _rebuild_custom_subtitles_index_locked(loaded)


def save_custom_subtitle_db(record):
    now = int(record.get("created_at") or time.time())
    clean = {
        "sub_key": str(record["sub_key"]),
        "video_key": str(record["video_key"]),
        "label": str(record["label"]),
        "lang": str(record.get("lang") or "vi"),
        "filename": str(record["filename"]),
        "original_name": str(record.get("original_name") or ""),
        "size": int(record.get("size") or 0),
        "is_default": bool(record.get("is_default")),
        "created_at": now,
    }

    def _write(conn):
        if clean["is_default"]:
            conn.execute(
                "UPDATE custom_subtitles SET is_default=0 WHERE video_key=?",
                (clean["video_key"],),
            )
        conn.execute(
            "INSERT INTO custom_subtitles "
            "(sub_key, video_key, label, lang, filename, original_name, size, is_default, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(sub_key) DO UPDATE SET "
            "label=excluded.label, lang=excluded.lang, filename=excluded.filename, "
            "original_name=excluded.original_name, size=excluded.size, "
            "is_default=excluded.is_default, created_at=excluded.created_at",
            (
                clean["sub_key"],
                clean["video_key"],
                clean["label"],
                clean["lang"],
                clean["filename"],
                clean["original_name"],
                clean["size"],
                1 if clean["is_default"] else 0,
                clean["created_at"],
            ),
        )

    _run_db_write(_write)
    with meta_lock:
        updated = dict(custom_subtitles_by_key)
        if clean["is_default"]:
            for k, existing in list(updated.items()):
                if existing["video_key"] == clean["video_key"] and k != clean["sub_key"]:
                    copy_rec = dict(existing)
                    copy_rec["is_default"] = False
                    updated[k] = copy_rec
        updated[clean["sub_key"]] = clean
        _rebuild_custom_subtitles_index_locked(updated)
    return clean


def delete_custom_subtitle_db(sub_key):
    with meta_lock:
        old = custom_subtitles_by_key.get(sub_key)
    _run_db_write(lambda conn: conn.execute("DELETE FROM custom_subtitles WHERE sub_key=?", (sub_key,)))
    with meta_lock:
        updated = dict(custom_subtitles_by_key)
        popped = updated.pop(sub_key, None) or old
        _rebuild_custom_subtitles_index_locked(updated)
    if popped and popped.get("filename"):
        try:
            (CUSTOM_SUBS_DIR / popped["filename"]).unlink(missing_ok=True)
        except OSError:
            pass
    return popped


# ---------------------------------------------------------------------------
# Google credentials & HTTP
# ---------------------------------------------------------------------------

def has_credentials_source():
    return bool(os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON") or LOCAL_SERVICE_ACCOUNT_FILE.exists())


def get_credentials():
    global credentials_instance
    if credentials_instance is not None:
        return credentials_instance

    service_account_json = os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON")
    if service_account_json:
        try:
            info = json.loads(service_account_json)
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=503, detail="GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON") from exc
        credentials_instance = service_account.Credentials.from_service_account_info(
            info, scopes=["https://www.googleapis.com/auth/drive"]
        )
        return credentials_instance

    if LOCAL_SERVICE_ACCOUNT_FILE.exists():
        credentials_instance = service_account.Credentials.from_service_account_file(
            str(LOCAL_SERVICE_ACCOUNT_FILE), scopes=["https://www.googleapis.com/auth/drive"]
        )
        return credentials_instance

    raise HTTPException(
        status_code=503,
        detail=(
            "Chưa cấu hình Google Drive credentials. "
            "Hãy đặt biến môi trường GOOGLE_SERVICE_ACCOUNT_JSON trên Railway "
            "hoặc đặt file service-account.json cạnh server.py khi chạy local."
        ),
    )


def get_session():
    if not hasattr(thread_local, "session"):
        session = requests.Session()
        adapter = HTTPAdapter(pool_connections=20, pool_maxsize=20, max_retries=2)
        session.mount("https://", adapter)
        session.mount("http://", adapter)
        thread_local.session = session
    return thread_local.session


def get_access_token():
    with credentials_lock:
        creds = get_credentials()
        if not creds.valid or creds.expired:
            creds.refresh(GoogleAuthRequest())
        return creds.token


def drive_headers(extra=None):
    headers = {"Authorization": "Bearer " + get_access_token()}
    if extra:
        headers.update(extra)
    return headers


def _get_oauth_config():
    with meta_lock:
        db_cid = str(app_settings.get("oauth_client_id") or "").strip()
        db_csec = str(app_settings.get("oauth_client_secret") or "").strip()
        db_rtok = str(app_settings.get("oauth_refresh_token") or "").strip()
    if db_cid and db_csec and db_rtok:
        return db_cid, db_csec, db_rtok, "db"

    env_cid = os.getenv("GOOGLE_OAUTH_CLIENT_ID", "").strip()
    env_csec = os.getenv("GOOGLE_OAUTH_CLIENT_SECRET", "").strip()
    env_rtok = os.getenv("GOOGLE_OAUTH_REFRESH_TOKEN", "").strip()
    if env_cid and env_csec and env_rtok:
        return env_cid, env_csec, env_rtok, "env"

    raw_json = os.getenv("GOOGLE_OAUTH_JSON", "").strip()
    if raw_json:
        try:
            parsed = json.loads(raw_json)
            if isinstance(parsed, dict):
                j_cid = str(parsed.get("client_id") or "").strip()
                j_csec = str(parsed.get("client_secret") or "").strip()
                j_rtok = str(parsed.get("refresh_token") or "").strip()
                if j_cid and j_csec and j_rtok:
                    return j_cid, j_csec, j_rtok, "env"
        except (TypeError, ValueError):
            pass

    return "", "", "", ""


def has_oauth_credentials():
    cid, csec, rtok, _ = _get_oauth_config()
    return bool(cid and csec and rtok)


def drive_upload_mode():
    return "oauth" if has_oauth_credentials() else "hybrid"


def _request_oauth_token(client_id, client_secret, refresh_token):
    try:
        response = get_session().post(
            OAUTH_TOKEN_URL,
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
            timeout=(10, 20),
        )
    except requests.RequestException as exc:
        raise RuntimeError(f"Không kết nối được Google OAuth: {exc}") from exc

    try:
        data = response.json() if response.content else {}
    except ValueError:
        data = {}
    status = response.status_code
    response.close()

    if status != 200 or not data.get("access_token"):
        err_msg = data.get("error_description") or data.get("error") or f"HTTP {status}"
        raise RuntimeError(f"OAuth 2.0 refresh thất bại: {err_msg}")

    expires_in = int(data.get("expires_in") or 3600)
    return str(data["access_token"]), time.time() + max(60, expires_in - 60)


def get_oauth_access_token(force_refresh=False):
    cid, csec, rtok, _ = _get_oauth_config()
    if not (cid and csec and rtok):
        raise RuntimeError("Chưa cấu hình Google OAuth 2.0")
    sig = hashlib.sha256(f"{cid}:{csec}:{rtok}".encode("utf-8")).hexdigest()[:16]
    with oauth_token_lock:
        if (
            not force_refresh
            and oauth_token_cache["token"]
            and oauth_token_cache["sig"] == sig
            and time.time() < oauth_token_cache["expires_at"]
        ):
            return oauth_token_cache["token"]
        token, expires_at = _request_oauth_token(cid, csec, rtok)
        oauth_token_cache["token"] = token
        oauth_token_cache["expires_at"] = expires_at
        oauth_token_cache["sig"] = sig
        return token


def _extract_drive_error(response):
    try:
        payload = response.json()
        err = payload.get("error") or {}
        if isinstance(err, dict) and err.get("message"):
            return str(err["message"])
    except Exception:
        pass
    return f"HTTP {response.status_code}"


def _drive_list_once(query, fields, use_order=True, page_size=200):
    page_token = None
    items = []
    while True:
        params = {
            "q": query,
            "spaces": "drive",
            "pageSize": page_size,
            "fields": fields + ",nextPageToken",
            "pageToken": page_token,
            "supportsAllDrives": "true",
            "includeItemsFromAllDrives": "true",
        }
        if use_order:
            params["orderBy"] = "name_natural"

        last_exc = None
        response = None
        for attempt in range(3):
            try:
                response = get_session().get(
                    "https://www.googleapis.com/drive/v3/files",
                    params=params,
                    headers=drive_headers(),
                    timeout=(10, 30),
                )
            except requests.RequestException as exc:
                last_exc = exc
                time.sleep(0.4 * (attempt + 1))
                continue

            if response.status_code in (429, 500, 502, 503, 504) and attempt < 2:
                response.close()
                time.sleep(0.5 * (attempt + 1))
                continue
            break

        if response is None:
            raise HTTPException(status_code=502, detail=f"Không kết nối được Google Drive: {last_exc}")

        if response.status_code != 200:
            reason = _extract_drive_error(response)
            status = response.status_code
            response.close()
            raise HTTPException(status_code=502, detail=f"Google Drive API lỗi ({status}): {reason}")

        data = response.json()
        response.close()
        items.extend(data.get("files", []))
        page_token = data.get("nextPageToken")
        if not page_token:
            break
    return items


def drive_list(query, fields=DRIVE_FIELDS):
    try:
        return _drive_list_once(query, fields, use_order=True, page_size=200)
    except HTTPException:
        if fields != SIMPLE_DRIVE_FIELDS:
            return _drive_list_once(query, SIMPLE_DRIVE_FIELDS, use_order=False, page_size=200)
        raise


def fetch_limited(url, headers=None, params=None, limit=MAX_IMAGE_BYTES, timeout=(10, 30)):
    """Download a small resource with a hard size cap. Returns (bytes|None, status)."""
    response = get_session().get(url, params=params, headers=headers or {}, stream=True, timeout=timeout)
    try:
        if response.status_code != 200:
            return None, response.status_code
        chunks = []
        total = 0
        for block in response.iter_content(chunk_size=65536):
            if not block:
                continue
            total += len(block)
            if total > limit:
                return None, 413
            chunks.append(block)
        return b"".join(chunks), 200
    finally:
        response.close()


# ---------------------------------------------------------------------------
# Naming helpers
# ---------------------------------------------------------------------------

def natural_sort_key(value):
    return [int(part) if part.isdigit() else part.casefold() for part in re.split(r"(\d+)", str(value or ""))]


def split_title_and_ext(filename):
    path = Path(filename)
    ext = path.suffix.lower()
    stem = path.stem if ext else filename
    return stem, ext.lstrip(".").upper()


def file_ext(item):
    return Path(item.get("name", "")).suffix.lower()


def clean_title(raw, strip_ext=True):
    """Turn 'Inception.2010.1080p.BluRay.mkv' into ('Inception', 2010)."""
    text = str(raw or "")
    if strip_ext:
        path = Path(text)
        if path.suffix.lower() in VIDEO_EXTENSIONS:
            text = path.stem
    original = text.strip()
    text = re.sub(r"\[[^\]]*\]|\{[^}]*\}", " ", text)
    if " " not in text.strip():
        text = re.sub(r"[._]+", " ", text)
    else:
        text = text.replace("_", " ")
    year = None
    matches = [m for m in YEAR_PATTERN.finditer(text) if m.start() > 0]
    if matches:
        last = matches[-1]
        year = int(last.group(1))
        text = text[: last.start()]
    text = QUALITY_PATTERN.sub("", text)
    text = re.sub(r"\s+", " ", text).strip(" -–—_.([")
    return (text or original), year


def parse_episode_number(stem):
    s = str(stem or "")
    match = re.search(r"[Ss]\d{1,2}[ ._-]?[Ee](\d{1,4})", s)
    if match:
        return int(match.group(1))
    match = re.search(r"(?i)(?:tập|tap|episode|ep|e)[ ._-]*(\d{1,4})(?!\d)", s)
    if match:
        return int(match.group(1))
    numbers = re.findall(r"(?<!\d)\d{1,4}(?!\d)", s)
    if len(numbers) == 1:
        return int(numbers[0])
    return None


def resolution_label(width, height):
    if height >= 2000 or width >= 3800:
        return "4K"
    if height >= 1000 or width >= 1900:
        return "1080p"
    if height >= 700 or width >= 1260:
        return "720p"
    if height > 0:
        return f"{height}p"
    return ""


def make_key(raw_id):
    return hashlib.sha256(raw_id.encode("utf-8")).hexdigest()[:24]


def is_video_file(item):
    return item.get("mimeType") != FOLDER_MIME and file_ext(item) in VIDEO_EXTENSIONS


def is_subtitle_file(item):
    return item.get("mimeType") != FOLDER_MIME and file_ext(item) in SUBTITLE_EXTENSIONS


def resolve_shortcut_item(item):
    if item.get("mimeType") != SHORTCUT_MIME:
        return item
    details = item.get("shortcutDetails") or {}
    target_id = details.get("targetId")
    target_mime = details.get("targetMimeType")
    if not target_id or not target_mime:
        return item
    resolved = dict(item)
    resolved["id"] = target_id
    resolved["mimeType"] = target_mime
    return resolved


def classify_items(items):
    groups = {"folders": [], "videos": [], "subs": [], "images": [], "json": []}
    for raw_item in items:
        item = resolve_shortcut_item(raw_item)
        if item.get("mimeType") == FOLDER_MIME:
            groups["folders"].append(item)
            continue
        ext = file_ext(item)
        if ext in VIDEO_EXTENSIONS:
            groups["videos"].append(item)
        elif ext in SUBTITLE_EXTENSIONS:
            groups["subs"].append(item)
        elif ext in IMAGE_EXTENSIONS:
            groups["images"].append(item)
        elif ext == ".json":
            groups["json"].append(item)
    return groups


def find_image(stem, image_files, suffixes):
    base = stem.casefold()
    wanted = {base + suffix for suffix in suffixes}
    for image in image_files:
        if Path(image.get("name", "")).stem.casefold() in wanted:
            return image
    return None


def find_named_image(image_files, names):
    for image in image_files:
        if Path(image.get("name", "")).stem.casefold() in names:
            return image
    return None


POSTER_SUFFIXES = ("", "-poster", ".poster", "_poster", " poster")
BACKDROP_SUFFIXES = ("-backdrop", ".backdrop", "_backdrop", " backdrop", "-fanart", ".fanart", "_fanart", " fanart")
THUMB_SUFFIXES = ("", "-thumb", ".thumb", "_thumb")


def register_file_image(images, item):
    if not item:
        return None
    key = make_key(f"img:file:{item['id']}:{item.get('modifiedTime', '')}")
    images[key] = {"kind": "file", "id": item["id"], "size": int(item.get("size", 0) or 0)}
    return key


def register_thumb_image(images, item):
    link = item.get("thumbnailLink")
    if not link:
        return None
    key = make_key(f"img:thumb:{item['id']}:{item.get('modifiedTime', '')}")
    images[key] = {"kind": "thumb", "id": item["id"], "link": link}
    return key


def img_url(key, width=None):
    if not key:
        return None
    return f"/img/d/{key}" + (f"?w={width}" if width else "")


def tmdb_img_url(path, size):
    if not path or not isinstance(path, str):
        return None
    return f"/img/tmdb/{size}/{path.lstrip('/')}"


# ---------------------------------------------------------------------------
# Subtitles
# ---------------------------------------------------------------------------

def parse_subtitle_label(video_stem, subtitle_name):
    sub_stem = Path(subtitle_name).stem
    v_fold = video_stem.casefold()
    s_fold = sub_stem.casefold()
    if s_fold == v_fold:
        return "Phụ đề Drive", "vi"
    for sep in (".", "_", "-"):
        prefix = v_fold + sep
        if s_fold.startswith(prefix):
            suffix = sub_stem[len(prefix):].strip(" ._-")
            parts = [p.strip() for p in suffix.split(".") if p.strip()]
            token = parts[0].casefold() if parts else ""
            if token in LANGUAGE_LABELS:
                base_label, lang = LANGUAGE_LABELS[token]
                extra = " ".join(parts[1:]).strip()
                return (f"{base_label} ({extra})" if extra else base_label), lang
            if suffix:
                return suffix, "und"
    return None


def attach_subtitles(video_items, subtitle_items, subtitles_by_key):
    if not subtitle_items:
        return
    sorted_subs = sorted(subtitle_items, key=lambda item: natural_sort_key(item.get("name", "")))
    for video in video_items:
        v_stem = Path(video["name"]).stem
        matched = []
        for sub in sorted_subs:
            parsed = parse_subtitle_label(v_stem, sub.get("name", ""))
            if parsed is None:
                continue
            label, lang = parsed
            sub_key = make_key("sub:" + sub["id"])
            subtitles_by_key[sub_key] = {
                "key": sub_key,
                "id": sub["id"],
                "name": sub["name"],
                "size": int(sub.get("size", 0) or 0),
                "label": label,
                "lang": lang,
            }
            matched.append({"key": sub_key, "label": label, "lang": lang, "name": sub["name"]})
        video["subtitles"] = matched


def get_video_subtitles(video_key, drive_subs=None):
    merged = []
    for sub in (drive_subs or []):
        merged.append({
            "key": sub["key"],
            "label": sub.get("label") or "Phụ đề Drive",
            "lang": sub.get("lang") or "und",
            "source": "drive",
            "is_default": False,
            "name": sub.get("name") or "",
            "_created_at": 0,
        })
    with meta_lock:
        server_subs = list(custom_subtitles_by_video.get(video_key, ()))
    for rec in server_subs:
        merged.append({
            "key": rec["sub_key"],
            "label": rec["label"],
            "lang": rec.get("lang") or "vi",
            "source": "server",
            "is_default": bool(rec.get("is_default")),
            "name": rec.get("original_name") or rec.get("filename") or "",
            "_created_at": int(rec.get("created_at") or 0),
        })
    merged.sort(
        key=lambda s: (
            0 if s["is_default"] else 1,
            0 if s["lang"] == "vi" else 1,
            -s["_created_at"],
            natural_sort_key(s["label"]),
        )
    )
    return [
        {
            "key": s["key"],
            "label": s["label"],
            "lang": s["lang"],
            "source": s["source"],
            "is_default": s["is_default"],
            "name": s["name"],
        }
        for s in merged
    ]


def _sanitize_subtitle_lang(raw_lang):
    code = re.sub(r"[^a-z]", "", str(raw_lang or "").strip().lower())
    if code in LANGUAGE_LABELS:
        return LANGUAGE_LABELS[code][1]
    if 2 <= len(code) <= 3:
        return code
    return "und"


def _build_drive_subtitle_filename(video, lang, label, ext):
    video_stem = Path(video["name"]).stem
    default_label = LANGUAGE_LABELS.get(lang, ("", lang))[0]
    clean_label = re.sub(r'[\\/:*?"<>|]+', " ", str(label or "")).strip()
    clean_label = re.sub(r"\s+", " ", clean_label).strip(" ._-")[:48]
    use_custom = bool(
        clean_label
        and clean_label.casefold() != default_label.casefold()
        and clean_label.casefold() != "phụ đề"
    )
    base = f"{video_stem}.{lang}.{clean_label}" if use_custom else f"{video_stem}.{lang}"
    existing_names = {
        str(s.get("name") or "").casefold()
        for s in (video.get("subtitles") or [])
    }
    candidate = f"{base}{ext}"
    if candidate.casefold() not in existing_names:
        return candidate
    for idx in range(2, 100):
        candidate = f"{base}.{idx}{ext}"
        if candidate.casefold() not in existing_names:
            return candidate
    return f"{base}.{int(time.time())}{ext}"


def _extract_drive_error_info(response):
    status = response.status_code
    reason = ""
    message = f"HTTP {status}"
    try:
        payload = response.json()
        err = payload.get("error") or {}
        if isinstance(err, dict):
            if err.get("message"):
                message = str(err["message"])
            errors = err.get("errors") or []
            if errors and isinstance(errors[0], dict):
                reason = str(errors[0].get("reason") or "")
    except Exception:
        pass
    return status, reason, message


def _upload_subtitle_to_drive(video, raw_bytes, ext, lang, label):
    parent_id = video.get("parent_id")
    if not parent_id:
        raise DriveUploadFallbackError("Không xác định được thư mục Google Drive của video")

    if has_oauth_credentials():
        auth_kind = "oauth"
        try:
            access_token = get_oauth_access_token()
        except RuntimeError as exc:
            raise DriveUploadFallbackError(f"OAuth 2.0 chưa hợp lệ ({exc}) — đã tự động lưu trên máy chủ") from exc
    else:
        auth_kind = "service_account"
        try:
            access_token = get_access_token()
        except Exception as exc:
            raise DriveUploadFallbackError(f"Không lấy được token Google Drive ({exc}) — đã tự động lưu trên máy chủ") from exc

    target_name = _build_drive_subtitle_filename(video, lang, label, ext)
    metadata_json = json.dumps(
        {"name": target_name, "parents": [parent_id]},
        ensure_ascii=False,
    ).encode("utf-8")
    media_mime = "text/vtt; charset=utf-8" if ext == ".vtt" else "application/x-subrip; charset=utf-8"
    boundary = f"rn_sub_{hashlib.sha256(os.urandom(16)).hexdigest()[:24]}"

    body = (
        f"--{boundary}\r\n"
        "Content-Type: application/json; charset=UTF-8\r\n\r\n"
    ).encode("utf-8") + metadata_json + (
        f"\r\n--{boundary}\r\n"
        f"Content-Type: {media_mime}\r\n\r\n"
    ).encode("utf-8") + raw_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")

    try:
        response = get_session().post(
            DRIVE_UPLOAD_URL,
            params={
                "uploadType": "multipart",
                "supportsAllDrives": "true",
                "fields": "id,name,size,modifiedTime",
            },
            headers={
                "Authorization": "Bearer " + access_token,
                "Content-Type": f"multipart/related; boundary={boundary}",
            },
            data=body,
            timeout=(10, 45),
        )
    except requests.RequestException as exc:
        raise DriveUploadFallbackError(
            f"Không kết nối được Google Drive khi tải lên ({exc}) — đã tự động lưu trên máy chủ"
        ) from exc

    if response.status_code != 200:
        status, reason, message = _extract_drive_error_info(response)
        response.close()
        low_reason = reason.casefold()
        low_msg = message.casefold()
        if "storagequotaexceeded" in low_reason or "storage quota" in low_msg:
            if auth_kind == "service_account":
                raise DriveUploadFallbackError(
                    "Drive cá nhân không cấp dung lượng upload cho Service Account (cần gắn OAuth 2.0 trong Cài đặt) — đã tự động lưu trên máy chủ"
                )
            raise DriveUploadFallbackError("Google Drive đã hết dung lượng trống — đã tự động lưu trên máy chủ")
        if status in (401, 403):
            if auth_kind == "oauth":
                raise DriveUploadFallbackError(
                    f"Tài khoản OAuth không có quyền ghi vào thư mục Drive ({message}) — đã tự động lưu trên máy chủ"
                )
            raise DriveUploadFallbackError(
                "Service Account chưa có quyền ghi (Editor) trên Drive — đã tự động lưu trên máy chủ"
            )
        raise DriveUploadFallbackError(
            f"Google Drive từ chối tải lên ({status}: {message}) — đã tự động lưu trên máy chủ"
        )

    uploaded = response.json()
    response.close()
    if not uploaded or not uploaded.get("id"):
        raise DriveUploadFallbackError("Google Drive không trả về mã tệp — đã tự động lưu trên máy chủ")
    return uploaded


def _trash_drive_subtitle(file_id):
    if has_oauth_credentials():
        access_token = get_oauth_access_token()
    else:
        access_token = get_access_token()
    try:
        response = get_session().patch(
            DRIVE_FILES_URL + file_id,
            params={"supportsAllDrives": "true"},
            headers={"Authorization": "Bearer " + access_token},
            json={"trashed": True},
            timeout=(10, 20),
        )
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Không kết nối được Google Drive để xóa phụ đề: {exc}") from exc
    if response.status_code not in (200, 204):
        status, _, message = _extract_drive_error_info(response)
        response.close()
        raise HTTPException(
            status_code=502,
            detail=f"Không xóa được phụ đề trên Google Drive ({status}: {message}). Hãy kiểm tra quyền ghi hoặc OAuth 2.0.",
        )
    response.close()


def _save_custom_subtitle_file(sub_key, vtt_text):
    ensure_storage()
    CUSTOM_SUBS_DIR.mkdir(parents=True, exist_ok=True)
    raw = vtt_text.encode("utf-8")
    evict_cache(extra_needed=len(raw))
    fname = f"{sub_key}.vtt"
    target = CUSTOM_SUBS_DIR / fname
    temp = target.with_suffix(f".{threading.get_ident()}.tmp")
    try:
        temp.write_bytes(raw)
        os.replace(temp, target)
    except OSError as exc:
        evict_cache(force_limit=0)
        evict_images(force_limit=0)
        try:
            temp.write_bytes(raw)
            os.replace(temp, target)
        except OSError:
            raise HTTPException(
                status_code=507,
                detail="Ổ đĩa máy chủ đã hết chỗ trống, hãy bấm Dọn bộ nhớ đệm trong Cài đặt",
            ) from exc
    finally:
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass
    return fname, len(raw)


# ---------------------------------------------------------------------------
# Library
# ---------------------------------------------------------------------------

def build_video_entry(item, entry_type, images, image_files=(), series_info=None, season_name=None, parent_id=None):
    stem, ext = split_title_and_ext(item["name"])
    title, year = clean_title(item["name"])
    vmeta = item.get("videoMediaMetadata") or {}
    try:
        duration = int(vmeta.get("durationMillis") or 0) / 1000.0
    except (TypeError, ValueError):
        duration = 0.0
    try:
        width = int(vmeta.get("width") or 0)
        height = int(vmeta.get("height") or 0)
    except (TypeError, ValueError):
        width = height = 0

    entry = {
        "key": make_key(item["id"]),
        "name": item["name"],
        "title": title or stem,
        "year": year,
        "ext": ext,
        "id": item["id"],
        "parent_id": parent_id,
        "size": int(item.get("size", 0) or 0),
        "modified_time": item.get("modifiedTime", ""),
        "type": entry_type,
        "duration": round(duration, 1),
        "resolution": resolution_label(width, height),
        "ep_number": parse_episode_number(stem) if entry_type == "episode" else None,
        "subtitles": [],
        "thumb_img": None,
    }

    custom_still = find_image(stem, image_files, THUMB_SUFFIXES) if entry_type == "episode" else None
    entry["thumb_img"] = register_file_image(images, custom_still) or register_thumb_image(images, item)

    if series_info:
        entry["series_name"] = series_info["name"]
        entry["series_id"] = series_info["id"]
        entry["series_key"] = series_info["key"]
    if season_name:
        entry["season"] = season_name
    return entry


def find_info_file(json_files, names):
    for item in json_files:
        if item.get("name", "").casefold() in names:
            return {"id": item["id"], "modifiedTime": item.get("modifiedTime", "")}
    return None


def _scan_series_folder(folder):
    series_key = make_key("series:" + folder["id"])
    series_meta = {"id": folder["id"], "name": folder["name"], "key": series_key}
    local_images = {}
    local_subs = {}

    try:
        children = classify_items(drive_list(f"'{folder['id']}' in parents and trashed = false", DRIVE_FIELDS))
    except HTTPException:
        return None, {}, {}

    episodes = [
        build_video_entry(
            item, "episode", local_images, children["images"],
            series_info=series_meta, parent_id=folder["id"],
        )
        for item in children["videos"]
    ]
    attach_subtitles(episodes, children["subs"], local_subs)
    episodes.sort(key=lambda item: natural_sort_key(item["name"]))

    # One nested season level: Series / Season 1 / E01.mp4 (isolated per subfolder)
    subfolders = [
        sf for sf in children["folders"]
        if sf.get("name", "").strip().casefold() not in AUX_SUBFOLDER_NAMES
    ]
    for season_folder in sorted(subfolders, key=lambda item: natural_sort_key(item["name"])):
        try:
            season = classify_items(
                drive_list(f"'{season_folder['id']}' in parents and trashed = false", DRIVE_FIELDS)
            )
        except HTTPException:
            continue
        season_eps = [
            build_video_entry(
                item, "episode", local_images, season["images"],
                series_info=series_meta, season_name=season_folder["name"],
                parent_id=season_folder["id"],
            )
            for item in season["videos"]
        ]
        attach_subtitles(season_eps, season["subs"], local_subs)
        season_eps.sort(key=lambda item: natural_sort_key(item["name"]))
        episodes.extend(season_eps)

    if not episodes:
        return None, {}, {}

    title, year = clean_title(folder["name"], strip_ext=False)
    latest = max([folder.get("modifiedTime", "")] + [ep.get("modified_time", "") for ep in episodes])
    series_entry = {
        "key": series_key,
        "kind": "series",
        "name": folder["name"],
        "title": title,
        "year": year,
        "id": folder["id"],
        "modified_time": latest,
        "total_size": sum(ep["size"] for ep in episodes),
        "episodes": episodes,
        "poster_img": register_file_image(local_images, find_named_image(children["images"], POSTER_NAMES)),
        "backdrop_img": register_file_image(local_images, find_named_image(children["images"], BACKDROP_NAMES)),
        "info_file": find_info_file(children["json"], INFO_NAMES),
    }
    return series_entry, local_images, local_subs


def build_library(force=False):
    global library_cache, library_cache_time
    now = time.time()
    if not force and library_cache is not None and now - library_cache_time < LIBRARY_TTL:
        return library_cache

    with library_lock:
        now = time.time()
        if not force and library_cache is not None and now - library_cache_time < LIBRARY_TTL:
            return library_cache

        try:
            root = classify_items(drive_list(f"'{DRIVE_ROOT_FOLDER_ID}' in parents and trashed = false", DRIVE_FIELDS))
        except HTTPException:
            # Stale-if-error: keep existing library live during transient Drive hiccups.
            if not force and library_cache is not None:
                library_cache_time = time.time() - (LIBRARY_TTL - 15)
                return library_cache
            raise

        images = {}
        subtitles_by_key = {}

        movies = []
        for item in root["videos"]:
            entry = build_video_entry(item, "movie", images, parent_id=DRIVE_ROOT_FOLDER_ID)
            stem = Path(item["name"]).stem
            entry["kind"] = "movie"
            entry["poster_img"] = register_file_image(images, find_image(stem, root["images"], POSTER_SUFFIXES))
            entry["backdrop_img"] = register_file_image(images, find_image(stem, root["images"], BACKDROP_SUFFIXES))
            stem_fold = stem.casefold()
            entry["info_file"] = find_info_file(root["json"], {stem_fold + ".json", stem_fold + ".info.json"})
            movies.append(entry)
        attach_subtitles(movies, root["subs"], subtitles_by_key)
        movies.sort(key=lambda item: natural_sort_key(item["name"]))

        sorted_folders = sorted(root["folders"], key=lambda item: natural_sort_key(item["name"]))
        series = []
        if sorted_folders:
            results = list(scan_executor.map(_scan_series_folder, sorted_folders))
            for series_entry, folder_imgs, folder_subs in results:
                if series_entry is None:
                    continue
                images.update(folder_imgs)
                subtitles_by_key.update(folder_subs)
                series.append(series_entry)

        by_key = {}
        titles_by_key = {}
        for movie in movies:
            by_key[movie["key"]] = movie
            titles_by_key[movie["key"]] = movie
        for show in series:
            titles_by_key[show["key"]] = show
            for episode in show["episodes"]:
                by_key[episode["key"]] = episode
        for entry in titles_by_key.values():
            info = entry.get("info_file")
            entry["info_version"] = f"{info['id']}:{info['modifiedTime']}" if info else ""

        library_cache = {
            "movies": movies,
            "series": series,
            "by_key": by_key,
            "titles_by_key": titles_by_key,
            "subtitles_by_key": subtitles_by_key,
            "images_by_key": images,
            "refreshed_at": int(time.time()),
        }
        library_cache_time = time.time()
        schedule_enrichment()
        return library_cache


# ---------------------------------------------------------------------------
# Metadata enrichment (info.json on Drive + optional TMDB)
# ---------------------------------------------------------------------------

def _active_tmdb_key():
    with meta_lock:
        saved = str(app_settings.get("tmdb_api_key") or "").strip()
    return saved or TMDB_API_KEY


def tmdb_enabled():
    return bool(_active_tmdb_key() or TMDB_READ_TOKEN)


def tmdb_get(path, params):
    params = dict(params or {})
    headers = {"Accept": "application/json"}
    api_key = _active_tmdb_key()
    if TMDB_READ_TOKEN and not api_key:
        headers["Authorization"] = "Bearer " + TMDB_READ_TOKEN
    elif api_key and len(api_key) > 60:
        # Support both v3 API key (32 hex chars) and v4 Read Access Token JWT pasted into the same box
        headers["Authorization"] = "Bearer " + api_key
    else:
        params["api_key"] = api_key
    response = get_session().get("https://api.themoviedb.org/3" + path, params=params, headers=headers, timeout=(5, 15))
    try:
        if response.status_code != 200:
            raise RuntimeError(f"TMDB HTTP {response.status_code}")
        return response.json()
    finally:
        response.close()


def tmdb_lookup(kind, query, year=None, tmdb_id=None, tmdb_type=None):
    ttype = tmdb_type if tmdb_type in ("tv", "movie") else ("tv" if kind == "series" else "movie")
    if not tmdb_id:
        params = {"query": query, "language": TMDB_LANGUAGE, "include_adult": "false"}
        year_param = "first_air_date_year" if ttype == "tv" else "year"
        if year:
            params[year_param] = year
        results = tmdb_get(f"/search/{ttype}", params).get("results") or []
        if not results and year:
            params.pop(year_param, None)
            results = tmdb_get(f"/search/{ttype}", params).get("results") or []
        if not results:
            return None
        tmdb_id = results[0]["id"]

    detail = tmdb_get(f"/{ttype}/{tmdb_id}", {"language": TMDB_LANGUAGE})
    overview = detail.get("overview") or ""
    tagline = detail.get("tagline") or ""
    if not overview and not TMDB_LANGUAGE.lower().startswith("en"):
        english = tmdb_get(f"/{ttype}/{tmdb_id}", {"language": "en-US"})
        overview = english.get("overview") or ""
        tagline = tagline or english.get("tagline") or ""
    date = detail.get("first_air_date") if ttype == "tv" else detail.get("release_date")
    vote_count = detail.get("vote_count") or 0
    runtime = detail.get("runtime") if ttype == "movie" else None
    return {
        "tmdb_id": tmdb_id,
        "tmdb_type": ttype,
        "tmdb_title": detail.get("name") if ttype == "tv" else detail.get("title"),
        "original_title": detail.get("original_name") if ttype == "tv" else detail.get("original_title"),
        "year": int(date[:4]) if date and date[:4].isdigit() else None,
        "overview": overview,
        "tagline": tagline,
        "genres": [g.get("name") for g in detail.get("genres") or [] if g.get("name")],
        "rating": round(float(detail.get("vote_average") or 0), 1) if vote_count > 0 else None,
        "poster_path": detail.get("poster_path"),
        "backdrop_path": detail.get("backdrop_path"),
        "runtime": int(runtime) if runtime else None,
    }


def sanitize_info(raw):
    if not isinstance(raw, dict):
        return {}
    info = {}
    for field in ("title", "original_title", "overview", "tagline"):
        value = raw.get(field)
        if isinstance(value, str) and value.strip():
            info[field] = value.strip()[:4000]
    for field in ("year", "tmdb_id"):
        try:
            if raw.get(field) is not None:
                info[field] = int(raw[field])
        except (TypeError, ValueError):
            pass
    for field in ("rating", "intro_start", "intro_end"):
        try:
            if raw.get(field) is not None:
                value = float(raw[field])
                if math.isfinite(value) and value >= 0:
                    info[field] = round(value, 2)
        except (TypeError, ValueError):
            pass
    if raw.get("tmdb_type") in ("tv", "movie"):
        info["tmdb_type"] = raw["tmdb_type"]
    genres = raw.get("genres")
    if isinstance(genres, list):
        info["genres"] = [str(g).strip()[:40] for g in genres if str(g).strip()][:10]
    return info


def fetch_info_json(file_id):
    data, status = fetch_limited(
        DRIVE_FILES_URL + file_id,
        headers=drive_headers(),
        params={"alt": "media", "supportsAllDrives": "true", "acknowledgeAbuse": "true"},
        limit=MAX_INFO_BYTES,
    )
    if data is None:
        raise RuntimeError(f"info.json download failed ({status})")
    return sanitize_info(json.loads(data.decode("utf-8-sig")))


META_SCHEMA_VERSION = 2
WIKI_USER_AGENT = "RapNhaStream/1.0 (Personal Drive Cinema; +https://railway.app)"

GENRE_VI_MAP = {
    "action": "Hành động",
    "action & adventure": "Hành động",
    "adventure": "Phiêu lưu",
    "animation": "Hoạt hình",
    "anime": "Hoạt hình",
    "biography": "Tiểu sử",
    "comedy": "Hài",
    "crime": "Hình sự",
    "documentary": "Tài liệu",
    "drama": "Tâm lý",
    "family": "Gia đình",
    "kids & family": "Gia đình",
    "kids": "Thiếu nhi",
    "fantasy": "Kỳ ảo",
    "history": "Lịch sử",
    "horror": "Kinh dị",
    "music": "Âm nhạc",
    "musical": "Âm nhạc",
    "mystery": "Bí ẩn",
    "romance": "Tình cảm",
    "sci-fi": "Viễn tưởng",
    "sci-fi & fantasy": "Viễn tưởng",
    "science-fiction": "Viễn tưởng",
    "science fiction": "Viễn tưởng",
    "supernatural": "Siêu nhiên",
    "thriller": "Giật gân",
    "war": "Chiến tranh",
    "western": "Viễn Tây",
}


def _translate_genres_vi(raw_genres):
    out = []
    for g in raw_genres or []:
        text = str(g or "").strip()
        if not text:
            continue
        mapped = GENRE_VI_MAP.get(text.casefold(), text)
        if mapped not in out:
            out.append(mapped)
    return out[:6]


def _strip_html_tags(raw_html):
    text = re.sub(r"<[^>]+>", " ", str(raw_html or ""))
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def _norm_compare(value):
    s = str(value or "").strip().lower().replace("đ", "d")
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _title_match_score(query_title, query_year, cand_title, cand_year=None, alt_cand_title=""):
    q = _norm_compare(query_title)
    if not q or len(q) < 2:
        return 0
    # Avoid auto-matching generic episode/clip filenames like "tap 1", "ep 02", "video 1"
    if re.fullmatch(r"(?:tap|ep|episode|e|phan|season|s|video|clip|mov|img)\s*\d+", q):
        return 0

    best = 0
    q_tokens = set(q.split())
    for raw_c in (cand_title, alt_cand_title):
        c = _norm_compare(raw_c)
        if not c:
            continue
        score = 0
        if c == q:
            score = 100
        else:
            c_tokens = set(c.split())
            if q_tokens and c_tokens:
                inter = len(q_tokens & c_tokens)
                union = len(q_tokens | c_tokens)
                score = int(round((inter / union) * 78))
            if (c.startswith(q) or q.startswith(c)) and (min(len(c), len(q)) / max(len(c), len(q)) >= 0.55):
                score = max(score, 68)
        best = max(best, score)

    if best < 30:
        return 0

    if query_year and cand_year:
        diff = abs(int(query_year) - int(cand_year))
        if diff == 0:
            best += 32
        elif diff == 1:
            best += 16
        elif diff >= 3:
            best -= 42
    return best


def wikipedia_vi_overview(query_title, year=None, kind="movie"):
    """Fetch an authentic Vietnamese movie/series overview from vi.wikipedia.org (free, zero API key)."""
    q_clean = str(query_title or "").strip()
    if len(q_clean) < 2:
        return ""
    session = get_session()
    hint = "phim truyền hình" if kind == "series" else "phim"
    search_q = f"{q_clean} {year} phim" if year else f"{q_clean} {hint}"
    headers = {"User-Agent": WIKI_USER_AGENT, "Accept": "application/json"}
    try:
        r_search = session.get(
            "https://vi.wikipedia.org/w/api.php",
            params={
                "action": "query",
                "list": "search",
                "srsearch": search_q,
                "srlimit": 3,
                "format": "json",
            },
            headers=headers,
            timeout=(4, 8),
        )
        if r_search.status_code != 200:
            r_search.close()
            return ""
        hits = ((r_search.json() or {}).get("query") or {}).get("search") or []
        r_search.close()
        if not hits:
            return ""

        film_keywords = (
            "phim", "điện ảnh", "truyền hình", "hoạt hình", "anime",
            "đạo diễn", "diễn viên", "phát sóng", "ra mắt", "công chiếu", "series",
        )
        for hit in hits:
            page_id = hit.get("pageid")
            raw_title = str(hit.get("title") or "")
            # Strip disambiguation suffix such as "(phim 2024)" or "(phim truyền hình)"
            base_title = re.sub(r"\s*\([^)]*\)\s*$", "", raw_title).strip()
            year_in_title = None
            ym = YEAR_PATTERN.search(raw_title)
            if ym:
                year_in_title = int(ym.group(1))
            if _title_match_score(q_clean, year, base_title, year_in_title) < 48:
                continue

            r_ext = session.get(
                "https://vi.wikipedia.org/w/api.php",
                params={
                    "action": "query",
                    "prop": "extracts",
                    "exintro": 1,
                    "explaintext": 1,
                    "exchars": 560,
                    "pageids": page_id,
                    "format": "json",
                },
                headers=headers,
                timeout=(4, 8),
            )
            if r_ext.status_code != 200:
                r_ext.close()
                continue
            pages = ((r_ext.json() or {}).get("query") or {}).get("pages") or {}
            r_ext.close()
            page_obj = pages.get(str(page_id)) or {}
            extract = re.sub(r"\s+", " ", str(page_obj.get("extract") or "")).strip()
            if len(extract) < 40:
                continue
            low_ext = extract.casefold()
            if not any(kw in low_ext for kw in film_keywords):
                continue
            return extract[:560]
    except Exception:
        pass
    return ""


def free_auto_lookup(kind, query, year=None):
    """Zero-API-key automatic cover & description lookup combining iTunes, TVMaze, and Wikipedia Tiếng Việt."""
    q = str(query or "").strip()
    if len(q) < 2:
        return None
    session = get_session()
    candidates = []

    def _collect_tvmaze():
        try:
            resp = session.get("https://api.tvmaze.com/search/shows", params={"q": q}, timeout=(4, 9))
            if resp.status_code == 200:
                for row in (resp.json() or [])[:5]:
                    show = row.get("show") or {}
                    name = show.get("name") or ""
                    if not name:
                        continue
                    img = show.get("image") or {}
                    prem = show.get("premiered") or ""
                    c_year = int(prem[:4]) if prem[:4].isdigit() else None
                    rate = (show.get("rating") or {}).get("average")
                    poster_https = str(img.get("original") or img.get("medium") or "").replace("http://", "https://")
                    sc = _title_match_score(q, year, name, c_year)
                    if sc >= 45:
                        candidates.append({
                            "score": sc + (10 if poster_https else 0) + (6 if kind == "series" else 0),
                            "original_title": name,
                            "year": c_year,
                            "rating": round(float(rate), 1) if rate else None,
                            "genres": _translate_genres_vi(show.get("genres") or []),
                            "overview": _strip_html_tags(show.get("summary") or ""),
                            "poster_url": poster_https,
                            "backdrop_url": "",
                        })
            resp.close()
        except Exception:
            pass

    def _collect_itunes(entity_type):
        for country in ("VN", "US"):
            try:
                resp = session.get(
                    "https://itunes.apple.com/search",
                    params={
                        "term": q,
                        "entity": entity_type,
                        "country": country,
                        "limit": 5,
                    },
                    timeout=(4, 9),
                )
                if resp.status_code == 200:
                    for item in (resp.json() or {}).get("results") or []:
                        t_name = item.get("trackName") or item.get("collectionName") or ""
                        if not t_name:
                            continue
                        # Strip season suffix for TV seasons when matching base series name
                        compare_name = re.sub(r"[,\-:]?\s*(?:Season|Phần|Mùa)\s*\d+.*$", "", t_name, flags=re.I).strip() or t_name
                        rel = str(item.get("releaseDate") or "")
                        c_year = int(rel[:4]) if rel[:4].isdigit() else None
                        art = str(item.get("artworkUrl100") or "")
                        hi_poster = re.sub(r"/\d+x\d+bb\.", "/600x900bb.", art) if art else ""
                        genre = item.get("primaryGenreName")
                        desc = str(item.get("longDescription") or item.get("shortDescription") or "").strip()
                        sc = _title_match_score(q, year, compare_name, c_year, t_name)
                        if sc >= 45:
                            candidates.append({
                                "score": sc + (10 if hi_poster else 0) + (5 if country == "VN" else 0),
                                "original_title": compare_name,
                                "year": c_year,
                                "rating": None,
                                "genres": _translate_genres_vi([genre] if genre else []),
                                "overview": desc,
                                "poster_url": hi_poster,
                                "backdrop_url": "",
                            })
                resp.close()
            except Exception:
                pass

    if kind == "series":
        _collect_tvmaze()
        if not any(c.get("poster_url") for c in candidates):
            _collect_itunes("tvSeason")
    else:
        _collect_itunes("movie")
        if not any(c.get("poster_url") for c in candidates):
            _collect_tvmaze()

    best = None
    if candidates:
        candidates.sort(key=lambda c: c["score"], reverse=True)
        best = dict(candidates[0])
        best.pop("score", None)

    # Try Wikipedia Tiếng Việt for a native Vietnamese overview!
    vi_overview = wikipedia_vi_overview(q, year=year or (best and best.get("year")), kind=kind)
    if vi_overview:
        if best is None:
            best = {
                "original_title": "",
                "year": year,
                "rating": None,
                "genres": [],
                "overview": vi_overview,
                "poster_url": "",
                "backdrop_url": "",
            }
        else:
            best["overview"] = vi_overview

    return best


def _entry_missing_cover_or_desc(key, entry):
    meta = merged_meta(key)
    with meta_lock:
        custom = custom_meta.get(key) or {}
    has_poster = bool(
        _custom_cover_url(custom, "poster")
        or entry.get("poster_img")
        or meta.get("poster_path")
        or meta.get("poster_url")
    )
    has_overview = bool(str(meta.get("overview") or "").strip())
    return (not has_poster) or (not has_overview)


def meta_needs_refresh(entry, existing, now):
    if existing is None:
        return True
    if existing.get("schema_v") != META_SCHEMA_VERSION:
        return True
    if existing.get("info_version", "") != entry.get("info_version", ""):
        return True
    status = existing.get("tmdb_status")
    auto_status = existing.get("auto_status")
    age = now - int(existing.get("fetched_at", 0))
    if tmdb_enabled() and status == "disabled":
        return True
    effective_status = status if (tmdb_enabled() and status == "found") else (auto_status or status)
    if effective_status == "found":
        return age > META_TTL_FOUND
    if effective_status == "not_found":
        return age > META_TTL_MISSING
    return age > META_TTL_ERROR


def enrich_title(entry):
    data = {
        "schema_v": META_SCHEMA_VERSION,
        "info_version": entry.get("info_version", ""),
        "fetched_at": int(time.time()),
        "info": {},
        "tmdb": {},
        "auto": {},
    }
    if entry.get("info_file"):
        try:
            data["info"] = fetch_info_json(entry["info_file"]["id"])
        except Exception:
            data["info"] = {}

    info = data["info"]
    lookup_kind = entry.get("kind", "movie")
    lookup_title = info.get("title") or entry.get("title") or entry.get("name")
    lookup_year = info.get("year") or entry.get("year")

    if tmdb_enabled():
        try:
            found = tmdb_lookup(
                lookup_kind,
                lookup_title,
                lookup_year,
                tmdb_id=info.get("tmdb_id"),
                tmdb_type=info.get("tmdb_type"),
            )
            data["tmdb"] = found or {}
            data["tmdb_status"] = "found" if found else "not_found"
        except Exception:
            data["tmdb_status"] = "error"
    else:
        data["tmdb_status"] = "disabled"

    need_fallback_poster = not (entry.get("poster_img") or data["tmdb"].get("poster_path"))
    need_fallback_desc = not (info.get("overview") or data["tmdb"].get("overview"))
    if need_fallback_poster or need_fallback_desc:
        try:
            auto_found = free_auto_lookup(lookup_kind, lookup_title, lookup_year)
            data["auto"] = auto_found or {}
            data["auto_status"] = "found" if auto_found else "not_found"
        except Exception:
            data["auto_status"] = "error"
    else:
        data["auto_status"] = "skipped"

    return data


def run_enrichment(force=False, missing_only=False):
    global enrich_pending
    try:
        library = library_cache
        if library is None:
            return
        ensure_storage()
        now = time.time()
        candidates = []
        for key, entry in list(library["titles_by_key"].items()):
            with meta_lock:
                existing = title_meta.get(key)
            if force:
                candidates.append((key, entry))
            elif missing_only:
                if _entry_missing_cover_or_desc(key, entry):
                    candidates.append((key, entry))
            elif meta_needs_refresh(entry, existing, now):
                candidates.append((key, entry))

        with enrich_guard:
            enrich_state["running"] = len(candidates) > 0
            enrich_state["done"] = 0
            enrich_state["total"] = len(candidates)
            enrich_state["updated"] = 0
            enrich_state["current"] = ""

        for idx, (key, entry) in enumerate(candidates, start=1):
            with enrich_guard:
                enrich_state["current"] = entry.get("title") or entry.get("name") or ""
            data = enrich_title(entry)
            with meta_lock:
                title_meta[key] = data
            try:
                save_title_meta(key, data)
            except sqlite3.Error:
                pass
            got_meta = bool(
                (data.get("tmdb") or {}).get("poster_path")
                or (data.get("tmdb") or {}).get("overview")
                or (data.get("auto") or {}).get("poster_url")
                or (data.get("auto") or {}).get("overview")
            )
            with enrich_guard:
                enrich_state["done"] = idx
                if got_meta:
                    enrich_state["updated"] += 1
    finally:
        with enrich_guard:
            enrich_pending = False
            enrich_state["running"] = False
            enrich_state["current"] = ""
            enrich_state["finished_at"] = int(time.time())


def schedule_enrichment(force=False, missing_only=False):
    global enrich_pending
    with enrich_guard:
        if enrich_pending:
            return False
        enrich_pending = True
        enrich_state["running"] = True
    enrich_executor.submit(run_enrichment, force, missing_only)
    return True


def get_meta_status():
    library = library_cache
    missing_posters = 0
    missing_overviews = 0
    total_titles = 0
    if library is not None:
        total_titles = len(library["titles_by_key"])
        for key, entry in list(library["titles_by_key"].items()):
            meta = merged_meta(key)
            with meta_lock:
                custom = custom_meta.get(key) or {}
            has_p = bool(
                _custom_cover_url(custom, "poster")
                or entry.get("poster_img")
                or meta.get("poster_path")
                or meta.get("poster_url")
            )
            has_o = bool(str(meta.get("overview") or "").strip())
            if not has_p:
                missing_posters += 1
            if not has_o:
                missing_overviews += 1
    with enrich_guard:
        snap = dict(enrich_state)
    snap.update({
        "total_titles": total_titles,
        "missing_posters": missing_posters,
        "missing_overviews": missing_overviews,
    })
    return snap


def merged_meta(key):
    with meta_lock:
        raw = title_meta.get(key)
        custom = dict(custom_meta.get(key) or {})
    merged = {}
    if raw:
        for source in (raw.get("auto") or {}, raw.get("tmdb") or {}, raw.get("info") or {}):
            for field, value in source.items():
                if value not in (None, "", []):
                    merged[field] = value
    for field in ("title", "alt_title", "year", "rating", "genres", "tagline", "overview", "intro_start", "intro_end"):
        value = custom.get(field)
        if value not in (None, "", []):
            merged[field] = value
    return merged


def _custom_cover_url(custom, kind):
    if not custom:
        return None
    ver = int(custom.get("updated_at") or 0)
    file_name = custom.get(f"{kind}_file")
    if file_name:
        return f"/img/cover/{file_name}" + (f"?v={ver}" if ver else "")
    ext_url = str(custom.get(f"{kind}_url") or "").strip()
    if ext_url.startswith(("https://", "http://", "/img/")):
        return ext_url
    return None


# ---------------------------------------------------------------------------
# Public serialization
# ---------------------------------------------------------------------------

def fold(value):
    return re.sub(r"\s+", " ", str(value or "")).strip().casefold()


def public_video(item):
    thumb_key = item.get("thumb_img")
    payload = {
        "key": item["key"],
        "name": item["name"],
        "title": item["title"],
        "ext": item["ext"],
        "size": item["size"],
        "modified_time": item.get("modified_time", ""),
        "duration": item.get("duration", 0),
        "resolution": item.get("resolution", ""),
        "subtitles": get_video_subtitles(item["key"], item.get("subtitles", [])),
        "thumb": img_url(thumb_key, 480),
        "thumb_large": img_url(thumb_key, 1280),
    }
    if item.get("ep_number") is not None:
        payload["ep_number"] = item["ep_number"]
    if item.get("season"):
        payload["season"] = item["season"]
    if item.get("series_key"):
        payload["series_key"] = item["series_key"]
        payload["series_name"] = item["series_name"]
    return payload


def public_title(entry, include_episodes=True):
    meta = merged_meta(entry["key"])
    with meta_lock:
        custom = dict(custom_meta.get(entry["key"]) or {})

    display = meta.get("title") or entry["title"]
    alt_title = None
    for candidate in (meta.get("alt_title"), meta.get("tmdb_title"), meta.get("original_title")):
        if candidate and fold(candidate) != fold(display):
            alt_title = candidate
            break

    custom_poster = _custom_cover_url(custom, "poster")
    custom_backdrop = _custom_cover_url(custom, "backdrop")

    data = {
        "key": entry["key"],
        "kind": entry["kind"],
        "name": entry["name"],
        "title": display,
        "alt_title": alt_title,
        "year": meta.get("year") or entry.get("year"),
        "overview": meta.get("overview", ""),
        "tagline": meta.get("tagline", ""),
        "genres": meta.get("genres") or [],
        "rating": meta.get("rating"),
        "poster": custom_poster or img_url(entry.get("poster_img")) or tmdb_img_url(meta.get("poster_path"), "w500") or meta.get("poster_url"),
        "backdrop": custom_backdrop or img_url(entry.get("backdrop_img")) or tmdb_img_url(meta.get("backdrop_path"), "w1280") or meta.get("backdrop_url"),
        "modified_time": entry.get("modified_time", ""),
        "has_custom_meta": bool(custom),
        "custom_poster_url": str(custom.get("poster_url") or ""),
        "custom_backdrop_url": str(custom.get("backdrop_url") or ""),
    }

    if entry["kind"] == "movie":
        video = public_video(entry)
        video["file_title"] = video.pop("title")
        data = {**video, **data}
        if not data["backdrop"]:
            data["backdrop"] = video["thumb_large"]
        if not data["duration"] and meta.get("runtime"):
            data["duration"] = meta["runtime"] * 60
        data["intro_start"] = meta.get("intro_start")
        data["intro_end"] = meta.get("intro_end")
        return data

    episodes = entry["episodes"]
    seasons = []
    for ep in episodes:
        if ep.get("season") and ep["season"] not in seasons:
            seasons.append(ep["season"])
    first = public_video(episodes[0])
    data.update({
        "episode_count": len(episodes),
        "total_size": entry.get("total_size", 0),
        "seasons": seasons,
        "resolution": first["resolution"],
        "first_episode_key": first["key"],
        "intro_start": meta.get("intro_start"),
        "intro_end": meta.get("intro_end"),
    })
    if not data["backdrop"]:
        data["backdrop"] = first["thumb_large"]
    if include_episodes:
        data["episodes"] = [public_video(ep) for ep in episodes]
    return data


def all_public_titles(library, include_episodes=True):
    return [public_title(entry, include_episodes) for entry in library["movies"] + library["series"]]


def serialize_public_library(library):
    titles = all_public_titles(library)
    return {
        "site_name": SITE_NAME,
        "refreshed_at": library.get("refreshed_at", int(time.time())),
        "tmdb_enabled": tmdb_enabled(),
        "enrich_status": get_meta_status(),
        "titles": titles,
        "movies": [t for t in titles if t["kind"] == "movie"],
        "series": [t for t in titles if t["kind"] == "series"],
    }


def related_titles(library, title_key, limit=12):
    titles = all_public_titles(library, include_episodes=False)
    current = next((t for t in titles if t["key"] == title_key), None)
    if current is None:
        return []
    genres = set(current.get("genres") or [])
    others = [t for t in titles if t["key"] != title_key]

    def score(item):
        overlap = len(genres & set(item.get("genres") or []))
        return (overlap * 10 + (1 if item["kind"] == current["kind"] else 0), item.get("modified_time", ""))

    others.sort(key=score, reverse=True)
    return others[:limit]


# ---------------------------------------------------------------------------
# Lookups
# ---------------------------------------------------------------------------

def get_video(video_key):
    key = video_key.strip().lower()
    video = build_library()["by_key"].get(key)
    if video is None:
        video = build_library(force=True)["by_key"].get(key)
    if video is None:
        raise HTTPException(status_code=404, detail="Video not found")
    return key, video


def get_subtitle_meta(sub_key):
    key = sub_key.strip().lower()
    sub = build_library()["subtitles_by_key"].get(key)
    if sub is None:
        sub = build_library(force=True)["subtitles_by_key"].get(key)
    if sub is None:
        raise HTTPException(status_code=404, detail="Subtitle not found")
    return sub


def resolve_video_mime(filename, drive_mime):
    ext = Path(str(filename or "")).suffix.lower()
    fallback = EXT_MIME_TYPES.get(ext, "video/mp4")
    mime = str(drive_mime or "").strip().lower()
    if not mime or mime in ("application/octet-stream", "binary/octet-stream"):
        return fallback
    if ext in (".mp4", ".m4v", ".mov") and mime in ("video/quicktime", "video/x-m4v"):
        return "video/mp4"
    if not mime.startswith("video/"):
        return fallback
    return mime


def get_metadata(file_id):
    now = time.time()
    with metadata_lock:
        cached = metadata_cache.get(file_id)
        if cached and now - cached["time"] < METADATA_TTL:
            return cached["data"]
    response = get_session().get(
        DRIVE_FILES_URL + file_id,
        params={"fields": "id,name,size,mimeType", "supportsAllDrives": "true"},
        headers=drive_headers(),
        timeout=(10, 30),
    )
    if response.status_code != 200:
        reason = _extract_drive_error(response)
        response.close()
        raise HTTPException(status_code=502, detail=f"Google Drive metadata error: {reason}")
    data = response.json()
    response.close()
    if "size" not in data:
        raise HTTPException(status_code=502, detail="Google Drive did not return file size")
    data["size"] = int(data["size"])
    with metadata_lock:
        metadata_cache[file_id] = {"time": now, "data": data}
    return data


# ---------------------------------------------------------------------------
# Chunk cache
# ---------------------------------------------------------------------------

def get_chunk_lock(file_id, index):
    key = (file_id, index)
    with chunk_locks_guard:
        lock = chunk_locks.get(key)
        if lock is None:
            lock = _ChunkLock()
            chunk_locks[key] = lock
        return lock


def cache_dir(file_id):
    ensure_storage()
    path = CACHE_DIR / file_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def chunk_path(file_id, index):
    return cache_dir(file_id) / ("chunk_%08d.bin" % index)


def touch_cache_file(path):
    try:
        os.utime(path, None)
    except OSError:
        pass


def directory_stats(directory, pattern):
    if not directory.exists():
        return 0, 0
    total = 0
    count = 0
    for path in directory.rglob(pattern):
        try:
            total += path.stat().st_size
            count += 1
        except OSError:
            pass
    return total, count


def get_cache_stats():
    return directory_stats(CACHE_DIR, "chunk_*.bin")


def get_disk_usage(target_dir: Path = None):
    target = target_dir or DATA_DIR
    if not target.exists():
        target = target.parent if target.parent.exists() else BASE_DIR
    try:
        usage = shutil.disk_usage(target)
        return usage.total, usage.used, usage.free
    except OSError:
        return 0, 0, 0


def effective_video_limit():
    total, _, _ = get_disk_usage(CACHE_DIR)
    if total > 0:
        return max(32 * 1024 * 1024, min(MAX_CACHE_TOTAL, int(total * 0.52)))
    return MAX_CACHE_TOTAL


def effective_image_limit():
    total, _, _ = get_disk_usage(IMAGE_CACHE_DIR)
    if total > 0:
        return max(8 * 1024 * 1024, min(MAX_IMAGE_CACHE_TOTAL, int(total * 0.09)))
    return MAX_IMAGE_CACHE_TOTAL


def evict_directory(directory, pattern, limit, lock, extra_needed=0):
    with lock:
        if not directory.exists():
            return
        files = []
        total = 0
        for path in directory.rglob(pattern):
            try:
                stat = path.stat()
                total += stat.st_size
                files.append((stat.st_mtime, path, stat.st_size))
            except OSError:
                pass

        _, _, free_bytes = get_disk_usage(directory)
        min_free_target = MIN_FREE_DISK_BYTES + max(0, int(extra_needed))
        need_free = (min_free_target - free_bytes) if free_bytes > 0 and free_bytes < min_free_target else 0

        if total <= limit and need_free <= 0:
            return

        files.sort(key=lambda item: item[0])
        freed = 0
        for _, path, size in files:
            if total <= limit and freed >= need_free:
                break
            try:
                path.unlink()
                total -= size
                freed += size
            except OSError:
                pass


def evict_cache(extra_needed=0, force_limit=None):
    limit = effective_video_limit() if force_limit is None else max(0, int(force_limit))
    evict_directory(CACHE_DIR, "chunk_*.bin", limit, evict_lock, extra_needed=extra_needed)


def evict_images(extra_needed=0, force_limit=None):
    limit = effective_image_limit() if force_limit is None else max(0, int(force_limit))
    evict_directory(IMAGE_CACHE_DIR, "*.img", limit, image_evict_lock, extra_needed=extra_needed)


def clear_cache():
    ensure_storage()
    for directory, lock in ((CACHE_DIR, evict_lock), (IMAGE_CACHE_DIR, image_evict_lock)):
        with lock:
            if not directory.exists():
                continue
            for child in directory.iterdir():
                try:
                    if child.is_dir():
                        shutil.rmtree(child)
                    else:
                        child.unlink()
                except OSError:
                    pass
    SUBTITLE_CACHE_DIR.mkdir(parents=True, exist_ok=True)


def download_chunk(file_id, index, file_size):
    start = index * CHUNK_SIZE
    if file_size <= 0 or start >= file_size:
        return None
    end = min(start + CHUNK_SIZE - 1, file_size - 1)
    expected = end - start + 1
    try:
        path = chunk_path(file_id, index)
    except OSError:
        return False

    with get_chunk_lock(file_id, index):
        try:
            if path.exists() and path.stat().st_size == expected:
                touch_cache_file(path)
                return path
        except OSError:
            pass

        # Ensure cache disk headroom BEFORE downloading 8 MiB chunk to disk.
        evict_cache(extra_needed=expected)
        _, _, free_now = get_disk_usage(CACHE_DIR)
        if 0 < free_now < expected + 16 * 1024 * 1024:
            evict_cache(extra_needed=expected, force_limit=0)
            evict_images(force_limit=0)
            _, _, free_now = get_disk_usage(CACHE_DIR)
            if 0 < free_now < expected + 8 * 1024 * 1024:
                # Disk still full of non-cache files -> signal direct-stream bypass instead of failing!
                return False

        response = get_session().get(
            DRIVE_FILES_URL + file_id,
            params={"alt": "media", "supportsAllDrives": "true", "acknowledgeAbuse": "true"},
            headers=drive_headers({"Range": "bytes=%d-%d" % (start, end)}),
            stream=True,
            timeout=(10, 120),
        )
        if response.status_code != 206:
            response.close()
            raise HTTPException(status_code=502, detail="Google Drive range request failed")

        content_range = response.headers.get("Content-Range", "")
        match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+|\*)", content_range)
        if not match or int(match.group(1)) != start or int(match.group(2)) != end:
            response.close()
            raise HTTPException(status_code=502, detail="Unexpected Google Drive byte range")

        temp = path.with_suffix(f".{threading.get_ident()}.tmp")
        written = 0
        try:
            with open(temp, "wb") as output:
                for block in response.iter_content(chunk_size=1024 * 1024):
                    if block:
                        output.write(block)
                        written += len(block)
            if written != expected:
                raise HTTPException(status_code=502, detail="Incomplete chunk from Google Drive")
            os.replace(temp, path)
            evict_cache()
            return path
        except OSError:
            # ENOSPC / disk write failure: shrink cache and bypass disk cache gracefully!
            evict_cache(force_limit=0)
            return False
        finally:
            response.close()
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass


def prefetch(file_id, first_index, file_size):
    if file_size <= 0:
        return
    _, _, free_now = get_disk_usage(CACHE_DIR)
    if 0 < free_now < MIN_FREE_DISK_BYTES + CHUNK_SIZE * 2:
        return
    last_index = (file_size - 1) // CHUNK_SIZE
    for offset in range(1, PREFETCH_CHUNKS + 1):
        index = first_index + offset
        if index > last_index:
            break
        try:
            download_chunk(file_id, index, file_size)
        except Exception:
            pass


def iter_drive_direct(file_id, start, end):
    """Fallback direct byte-range stream from Google Drive in memory when disk is full."""
    if start > end:
        return
    response = get_session().get(
        DRIVE_FILES_URL + file_id,
        params={"alt": "media", "supportsAllDrives": "true", "acknowledgeAbuse": "true"},
        headers=drive_headers({"Range": "bytes=%d-%d" % (start, end)}),
        stream=True,
        timeout=(10, 120),
    )
    try:
        if response.status_code != 206:
            raise HTTPException(status_code=502, detail="Google Drive direct range request failed")
        for block in response.iter_content(chunk_size=512 * 1024):
            if block:
                yield block
    finally:
        response.close()


def iter_range(file_id, start, end, file_size):
    if file_size <= 0 or start > end:
        return
    for index in range(start // CHUNK_SIZE, end // CHUNK_SIZE + 1):
        chunk_start = index * CHUNK_SIZE
        sub_start = max(start, chunk_start)
        sub_end = min(end, chunk_start + CHUNK_SIZE - 1)
        path = download_chunk(file_id, index, file_size)
        if path is None:
            return
        if path is False:
            # Disk full / read-only fallback: stream directly from Google Drive without failing!
            yield from iter_drive_direct(file_id, sub_start, sub_end)
            continue
        touch_cache_file(path)
        offset = sub_start - chunk_start
        limit = sub_end - chunk_start
        try:
            with open(path, "rb") as source:
                source.seek(offset)
                remaining = limit - offset + 1
                while remaining > 0:
                    block = source.read(min(1024 * 1024, remaining))
                    if not block:
                        return
                    remaining -= len(block)
                    yield block
        except OSError:
            yield from iter_drive_direct(file_id, sub_start, sub_end)


def parse_range(header, file_size):
    if file_size <= 0:
        if header:
            raise HTTPException(status_code=416, detail="Range not satisfiable")
        return 0, -1
    if not header:
        return 0, file_size - 1
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", header.strip())
    if not match:
        raise HTTPException(status_code=416, detail="Invalid Range header")
    start_text, end_text = match.groups()
    if not start_text and not end_text:
        raise HTTPException(status_code=416, detail="Invalid Range header")
    if not start_text:
        length = int(end_text)
        if length <= 0:
            raise HTTPException(status_code=416, detail="Invalid Range header")
        start = max(file_size - length, 0)
        end = file_size - 1
    else:
        start = int(start_text)
        end = int(end_text) if end_text else file_size - 1
        if start >= file_size or start > end:
            raise HTTPException(status_code=416, detail="Range not satisfiable")
        end = min(end, file_size - 1)
    return start, end


# ---------------------------------------------------------------------------
# Images
# ---------------------------------------------------------------------------

def sniff_image_type(data):
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return None


IMAGE_CACHE_HEADERS = {"Cache-Control": "public, max-age=604800, immutable"}


def serve_cached_image(path):
    try:
        data = path.read_bytes()
    except OSError:
        return None
    media_type = sniff_image_type(data)
    if not media_type:
        return None
    touch_cache_file(path)
    return Response(content=data, media_type=media_type, headers=IMAGE_CACHE_HEADERS)


def store_and_serve_image(path, data):
    media_type = sniff_image_type(data)
    if not media_type:
        raise HTTPException(status_code=502, detail="Remote file is not an image")
    evict_images(extra_needed=len(data))
    temp = path.with_suffix(f".{threading.get_ident()}.tmp")
    try:
        temp.write_bytes(data)
        os.replace(temp, path)
    except OSError:
        pass
    finally:
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass
    evict_images()
    return Response(content=data, media_type=media_type, headers=IMAGE_CACHE_HEADERS)


def _fetch_thumb_candidates(raw_link, width):
    if not raw_link:
        return None
    resized_s = re.sub(r"=s\d+(?:-[a-z0-9-]+)?$", f"=s{width}", raw_link)
    resized_w = re.sub(r"=s\d+(?:-[a-z0-9-]+)?$", f"=w{width}", raw_link)
    seen = []
    for candidate in (resized_s, raw_link, resized_w):
        if candidate and candidate not in seen:
            seen.append(candidate)
    for url in seen:
        data, _ = fetch_limited(url, headers=drive_headers())
        if data and sniff_image_type(data):
            return data
        data, _ = fetch_limited(url)
        if data and sniff_image_type(data):
            return data
    return None


def download_drive_image(info, width):
    if info["kind"] == "file":
        if info.get("size", 0) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Image is too large")
        data, _ = fetch_limited(
            DRIVE_FILES_URL + info["id"],
            headers=drive_headers(),
            params={"alt": "media", "supportsAllDrives": "true", "acknowledgeAbuse": "true"},
        )
    else:
        data = _fetch_thumb_candidates(info.get("link"), width)
        if data is None and info.get("id"):
            # Refresh expired thumbnailLink directly from Google Drive metadata
            resp = get_session().get(
                DRIVE_FILES_URL + info["id"],
                params={"fields": "thumbnailLink", "supportsAllDrives": "true"},
                headers=drive_headers(),
                timeout=(10, 20),
            )
            fresh_link = None
            if resp.status_code == 200:
                fresh_link = (resp.json() or {}).get("thumbnailLink")
            resp.close()
            if fresh_link:
                info["link"] = fresh_link
                data = _fetch_thumb_candidates(fresh_link, width)
    if data is None:
        raise HTTPException(status_code=502, detail="Image download failed")
    return data


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------

_asset_version_cache = ("", 0.0)


def get_asset_version():
    global _asset_version_cache
    if not STATIC_DIR.exists():
        return "1"
    files = sorted(p for p in STATIC_DIR.glob("*") if p.is_file())
    latest_mtime = max((p.stat().st_mtime for p in files), default=0.0)
    if _asset_version_cache[0] and _asset_version_cache[1] == latest_mtime:
        return _asset_version_cache[0]
    hasher = hashlib.sha256()
    for path in files:
        hasher.update(path.name.encode("utf-8"))
        hasher.update(path.read_bytes())
    ver = hasher.hexdigest()[:10]
    _asset_version_cache = (ver, latest_mtime)
    return ver


ASSET_VERSION = get_asset_version()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_storage()
    yield
    executor.shutdown(wait=False)
    enrich_executor.shutdown(wait=False)
    scan_executor.shutdown(wait=False)


app = FastAPI(title="Drive Video Streaming", lifespan=lifespan)


@app.middleware("http")
async def cache_control_middleware(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/static/"):
        if request.query_params.get("v") == get_asset_version():
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            response.headers["Cache-Control"] = "no-cache, must-revalidate"
    elif "text/html" in response.headers.get("content-type", ""):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    return response


if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def decode_subtitle_bytes(raw_bytes):
    if raw_bytes.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw_bytes.decode("utf-16", errors="replace")
    try:
        return raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw_bytes.decode("cp1258", errors="replace")


def srt_to_webvtt(text):
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff").strip()
    if normalized.startswith("WEBVTT"):
        return normalized + "\n"

    def _fix(match):
        sh, sm, ss, sms, eh, em, es, ems = match.groups()
        return f"{int(sh):02d}:{sm}:{ss}.{sms} --> {int(eh):02d}:{em}:{es}.{ems}"

    converted = re.sub(
        r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})",
        _fix,
        normalized,
    )
    return "WEBVTT\n\n" + converted + "\n"


def fetch_subtitle_vtt(sub_meta):
    ensure_storage()
    SUBTITLE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached_path = SUBTITLE_CACHE_DIR / f"{sub_meta['id']}.vtt"
    if cached_path.exists():
        return cached_path.read_text(encoding="utf-8")
    if sub_meta.get("size", 0) > MAX_SUBTITLE_BYTES:
        raise HTTPException(status_code=413, detail="Subtitle file is too large")
    raw, _ = fetch_limited(
        DRIVE_FILES_URL + sub_meta["id"],
        headers=drive_headers(),
        params={"alt": "media", "supportsAllDrives": "true", "acknowledgeAbuse": "true"},
        limit=MAX_SUBTITLE_BYTES,
    )
    if raw is None:
        raise HTTPException(status_code=502, detail="Google Drive subtitle download failed")
    vtt_text = srt_to_webvtt(decode_subtitle_bytes(raw))
    try:
        cached_path.write_text(vtt_text, encoding="utf-8")
    except OSError:
        pass
    return vtt_text


def is_valid_admin_token(request: Request):
    if not CACHE_ADMIN_TOKEN:
        return False
    supplied = request.headers.get("X-Cache-Admin-Token", "")
    return bool(supplied) and hmac.compare_digest(supplied, CACHE_ADMIN_TOKEN)


def require_write_permission(request: Request):
    """If CACHE_ADMIN_TOKEN is configured, require X-Cache-Admin-Token; otherwise allow personal use."""
    if not CACHE_ADMIN_TOKEN:
        return
    if not is_valid_admin_token(request):
        raise HTTPException(
            status_code=403,
            detail="Cần nhập Mã quản trị (CACHE_ADMIN_TOKEN) hợp lệ trong phần Cài đặt để thực hiện thao tác này.",
        )


def storage_summary():
    ensure_storage()
    disk_total, disk_used, disk_free = get_disk_usage()
    video_bytes, cached_chunks = get_cache_stats()
    image_bytes, cached_images = directory_stats(IMAGE_CACHE_DIR, "*.img")
    cover_bytes, custom_covers = directory_stats(COVERS_DIR, "*.img")
    custom_sub_bytes, custom_subs_count = directory_stats(CUSTOM_SUBS_DIR, "*.vtt")
    sub_bytes, _ = directory_stats(SUBTITLE_CACHE_DIR, "*.vtt")
    _, _, _, oauth_source = _get_oauth_config()
    db_bytes = 0
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(DB_FILE) + suffix)
        try:
            if p.exists():
                db_bytes += p.stat().st_size
        except OSError:
            pass

    _, _, cache_free = get_disk_usage(CACHE_DIR)
    try:
        cache_separated = CACHE_ROOT.resolve() != DATA_DIR.resolve()
    except OSError:
        cache_separated = CACHE_ROOT != DATA_DIR

    mb = 1024 * 1024
    return {
        "disk_total_mb": round(disk_total / mb, 1),
        "disk_used_mb": round(disk_used / mb, 1),
        "disk_free_mb": round(disk_free / mb, 1),
        "cache_disk_free_mb": round(cache_free / mb, 1),
        "cache_separated": cache_separated,
        "min_free_reserve_mb": round(MIN_FREE_DISK_BYTES / mb, 1),
        "video_cache_mb": round((video_bytes + sub_bytes) / mb, 2),
        "video_limit_mb": round(effective_video_limit() / mb, 1),
        "cached_chunks": cached_chunks,
        "image_cache_mb": round(image_bytes / mb, 2),
        "image_limit_mb": round(effective_image_limit() / mb, 1),
        "cached_images": cached_images,
        "custom_covers_mb": round(cover_bytes / mb, 2),
        "custom_covers": custom_covers,
        "custom_subs_mb": round(custom_sub_bytes / mb, 2),
        "custom_subs_count": custom_subs_count,
        "db_mb": round(db_bytes / mb, 2),
        "admin_required": bool(CACHE_ADMIN_TOKEN),
        "tmdb_enabled": tmdb_enabled(),
        "oauth_configured": bool(oauth_source),
        "oauth_source": oauth_source,
        "drive_upload_mode": drive_upload_mode(),
    }


def safe_json_for_html(data):
    raw = json.dumps(data, ensure_ascii=False)
    return raw.replace("</", "<\\/").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def safe_text(value):
    return html.escape(str(value), quote=True)


def render_template(template_name, replacements, status_code=200):
    content = (TEMPLATES_DIR / template_name).read_text(encoding="utf-8")
    replacements = {
        "__SITE_NAME__": safe_text(SITE_NAME),
        "__ASSET_VERSION__": get_asset_version(),
        **replacements,
    }
    for placeholder, value in replacements.items():
        content = content.replace(placeholder, value)
    return HTMLResponse(content, status_code=status_code)


def not_found_page(message):
    return render_template("404.html", {"__MESSAGE__": safe_text(message)}, status_code=404)


@app.get("/health")
def health():
    stats = storage_summary()
    with meta_lock:
        meta_count = len(title_meta)
        custom_count = len(custom_meta)
    base = {
        "chunk_size_mb": CHUNK_SIZE // 1024 // 1024,
        "cache_used_mb": stats["video_cache_mb"],
        "cache_limit_mb": stats["video_limit_mb"],
        "cache_limit_gb": round(stats["video_limit_mb"] / 1024, 2),
        "cached_chunks": stats["cached_chunks"],
        "image_cache_mb": stats["image_cache_mb"],
        "cached_images": stats["cached_images"],
        "custom_covers_mb": stats["custom_covers_mb"],
        "disk_total_mb": stats["disk_total_mb"],
        "disk_free_mb": stats["disk_free_mb"],
        "credentials_configured": has_credentials_source(),
        "tmdb_enabled": tmdb_enabled(),
        "metadata_entries": meta_count,
        "custom_metadata_entries": custom_count,
    }
    try:
        library = build_library()
        return {
            "status": "ok",
            "movies": len(library["movies"]),
            "series": len(library["series"]),
            "episodes": sum(len(show["episodes"]) for show in library["series"]),
            **base,
        }
    except HTTPException as exc:
        return {"status": "degraded", "error": exc.detail, "movies": 0, "series": 0, "episodes": 0, **base}


@app.get("/api/storage")
def api_storage():
    return storage_summary()


@app.post("/api/cache/clear")
def api_clear_cache(request: Request):
    require_write_permission(request)
    clear_cache()
    return {"ok": True, "message": "Đã dọn sạch bộ nhớ đệm video và ảnh tạm", "storage": storage_summary()}


@app.post("/api/settings/tmdb")
def api_save_tmdb_key(payload: TmdbSettingPayload, request: Request):
    require_write_permission(request)
    ensure_storage()
    cleaned = str(payload.api_key or "").strip()[:512]
    save_app_setting("tmdb_api_key", cleaned)
    if cleaned and library_cache is not None:
        schedule_enrichment(force=True)
    return {"ok": True, "tmdb_enabled": tmdb_enabled()}


@app.post("/api/settings/drive-oauth")
def api_save_drive_oauth(payload: OAuthSettingPayload, request: Request):
    require_write_permission(request)
    ensure_storage()
    cid = str(payload.client_id or "").strip()
    csec = str(payload.client_secret or "").strip()
    rtok = str(payload.refresh_token or "").strip()

    if not cid and not csec and not rtok:
        save_app_setting("oauth_client_id", "")
        save_app_setting("oauth_client_secret", "")
        save_app_setting("oauth_refresh_token", "")
        with oauth_token_lock:
            oauth_token_cache["token"] = ""
            oauth_token_cache["expires_at"] = 0.0
            oauth_token_cache["sig"] = ""
        return {
            "ok": True,
            "oauth_configured": has_oauth_credentials(),
            "drive_upload_mode": drive_upload_mode(),
        }

    if not (cid and csec and rtok):
        raise HTTPException(
            status_code=400,
            detail="Vui lòng nhập đầy đủ cả 3 trường: Client ID, Client Secret và Refresh Token.",
        )

    try:
        token, expires_at = _request_oauth_token(cid, csec, rtok)
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    save_app_setting("oauth_client_id", cid)
    save_app_setting("oauth_client_secret", csec)
    save_app_setting("oauth_refresh_token", rtok)
    sig = hashlib.sha256(f"{cid}:{csec}:{rtok}".encode("utf-8")).hexdigest()[:16]
    with oauth_token_lock:
        oauth_token_cache["token"] = token
        oauth_token_cache["expires_at"] = expires_at
        oauth_token_cache["sig"] = sig

    return {
        "ok": True,
        "oauth_configured": True,
        "drive_upload_mode": drive_upload_mode(),
    }


@app.get("/api/videos")
def api_videos():
    return serialize_public_library(build_library())


@app.post("/api/refresh")
def refresh_library(request: Request):
    global last_manual_refresh
    bypass = is_valid_admin_token(request)
    now = time.time()
    if not bypass:
        with refresh_cooldown_lock:
            elapsed = now - last_manual_refresh
            if library_cache is not None and elapsed < REFRESH_COOLDOWN:
                return {
                    "ok": True,
                    "throttled": True,
                    "retry_after": max(1, int(math.ceil(REFRESH_COOLDOWN - elapsed))),
                    "movies": len(library_cache["movies"]),
                    "series": len(library_cache["series"]),
                    "library": serialize_public_library(library_cache),
                }
            last_manual_refresh = now
    library = build_library(force=True)
    return {
        "ok": True,
        "throttled": False,
        "retry_after": 0,
        "movies": len(library["movies"]),
        "series": len(library["series"]),
        "library": serialize_public_library(library),
    }


@app.post("/admin/clear-cache")
def admin_clear_cache(request: Request):
    if not CACHE_ADMIN_TOKEN:
        raise HTTPException(status_code=404, detail="Not found")
    if not is_valid_admin_token(request):
        raise HTTPException(status_code=403, detail="Forbidden")
    clear_cache()
    return {"ok": True, "message": "Video and image cache cleared"}


@app.post("/admin/refresh-metadata")
def admin_refresh_metadata(request: Request):
    if not CACHE_ADMIN_TOKEN:
        raise HTTPException(status_code=404, detail="Not found")
    if not is_valid_admin_token(request):
        raise HTTPException(status_code=403, detail="Forbidden")
    build_library()
    schedule_enrichment(force=True)
    return {"ok": True, "message": "Metadata refresh scheduled"}


@app.get("/api/progress")
def list_progress(viewer_id: str = ""):
    ensure_storage()
    viewer_id = viewer_id.strip()[:128]
    if not viewer_id:
        return {"items": {}}
    connection = db_connect()
    try:
        rows = connection.execute(
            "SELECT video_key, position, duration, completed, updated_at FROM progress "
            "WHERE viewer_id=? ORDER BY updated_at DESC LIMIT 1000",
            (viewer_id,),
        ).fetchall()
    finally:
        connection.close()
    return {
        "items": {
            key: {
                "position": pos,
                "duration": dur,
                "updated_at": updated,
                "completed": bool(comp),
            }
            for key, pos, dur, comp, updated in rows
        }
    }


@app.get("/api/progress/{video_key}")
def get_progress(video_key: str, viewer_id: str = ""):
    ensure_storage()
    key, _ = get_video(video_key)
    viewer_id = viewer_id.strip()[:128]
    empty = {"position": 0, "duration": 0, "updated_at": 0, "completed": False}
    if not viewer_id:
        return empty
    connection = db_connect()
    try:
        row = connection.execute(
            "SELECT position, duration, completed, updated_at FROM progress WHERE viewer_id=? AND video_key=?",
            (viewer_id, key),
        ).fetchone()
    finally:
        connection.close()
    if row is None:
        return empty
    pos, dur, comp, updated = row
    return {"position": pos, "duration": dur, "updated_at": updated, "completed": bool(comp)}


@app.post("/api/progress/{video_key}")
def save_progress(video_key: str, payload: ProgressPayload):
    ensure_storage()
    key, _ = get_video(video_key)
    viewer_id = str(payload.viewer_id or "").strip()[:128]
    if not viewer_id:
        raise HTTPException(status_code=400, detail="viewer_id is required")
    if not math.isfinite(payload.position) or not math.isfinite(payload.duration):
        raise HTTPException(status_code=400, detail="Invalid position or duration")

    position = max(0.0, float(payload.position))
    duration = max(0.0, float(payload.duration))
    completed = bool(payload.completed)
    if completed or (duration > 0 and position >= max(duration - 2.0, 0.0)):
        position = 0.0
        completed = True

    updated_at = int(time.time())
    _run_db_write(
        lambda conn: conn.execute(
            "INSERT INTO progress (viewer_id, video_key, position, duration, completed, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(viewer_id, video_key) DO UPDATE SET "
            "position=excluded.position, duration=excluded.duration, "
            "completed=excluded.completed, updated_at=excluded.updated_at",
            (viewer_id, key, position, duration, 1 if completed else 0, updated_at),
        )
    )
    return {"ok": True, "position": position, "duration": duration, "updated_at": updated_at, "completed": completed}


@app.delete("/api/progress/{video_key}")
def delete_progress(video_key: str, viewer_id: str = ""):
    ensure_storage()
    key = video_key.strip().lower()[:64]
    viewer_id = viewer_id.strip()[:128]
    if not viewer_id:
        raise HTTPException(status_code=400, detail="viewer_id is required")
    _run_db_write(
        lambda conn: conn.execute("DELETE FROM progress WHERE viewer_id=? AND video_key=?", (viewer_id, key))
    )
    return {"ok": True}


@app.get("/api/meta/status")
def api_meta_status():
    ensure_storage()
    return get_meta_status()


@app.post("/api/meta/auto-fetch")
def api_meta_auto_fetch(payload: AutoFetchPayload, request: Request):
    require_write_permission(request)
    ensure_storage()
    build_library()
    mode = str(payload.mode or "missing").strip().lower()
    if mode == "all":
        started = schedule_enrichment(force=True, missing_only=False)
    else:
        started = schedule_enrichment(force=False, missing_only=True)
    return {"ok": True, "started": started, "status": get_meta_status()}


def _decode_data_url_image(data_url):
    raw = str(data_url or "").strip()
    if not raw:
        return None
    if "," in raw and raw.startswith("data:"):
        raw = raw.split(",", 1)[1]
    try:
        decoded = base64.b64decode(raw, validate=False)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Dữ liệu ảnh tải lên không hợp lệ") from exc
    if len(decoded) > MAX_CUSTOM_COVER_BYTES:
        raise HTTPException(status_code=413, detail="Ảnh bìa sau nén vẫn vượt quá 1 MB, hãy chọn ảnh nhẹ hơn")
    if not sniff_image_type(decoded):
        raise HTTPException(status_code=400, detail="Tệp tải lên không phải định dạng ảnh hợp lệ (JPEG/PNG/WebP)")
    return decoded


def _save_cover_bytes(title_key, slot, img_bytes):
    ensure_storage()
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    evict_cache(extra_needed=len(img_bytes))
    fname = f"{title_key}_{slot}.img"
    target = COVERS_DIR / fname
    temp = target.with_suffix(f".{threading.get_ident()}.tmp")
    try:
        temp.write_bytes(img_bytes)
        os.replace(temp, target)
    except OSError as exc:
        evict_cache(force_limit=0)
        evict_images(force_limit=0)
        try:
            temp.write_bytes(img_bytes)
            os.replace(temp, target)
        except OSError:
            raise HTTPException(status_code=507, detail="Ổ đĩa Railway đã hết chỗ trống, hãy bấm Dọn bộ nhớ đệm trong Cài đặt") from exc
    finally:
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass
    return fname


@app.get("/img/cover/{filename}")
def serve_custom_cover(filename: str):
    ensure_storage()
    if not re.fullmatch(r"[0-9a-f]{24}_(?:poster|backdrop)\.img", filename):
        raise HTTPException(status_code=404, detail="Cover not found")
    path = COVERS_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="Cover not found")
    served = serve_cached_image(path)
    if not served:
        raise HTTPException(status_code=404, detail="Cover not found")
    return served


@app.post("/api/title/{title_key}/meta")
def update_title_custom_meta(title_key: str, payload: CustomMetaPayload, request: Request):
    require_write_permission(request)
    ensure_storage()
    key = title_key.strip().lower()
    library = build_library()
    entry = library["titles_by_key"].get(key)
    if entry is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy phim này trong thư viện")

    with meta_lock:
        record = dict(custom_meta.get(key) or {})

    for text_field, max_len in (("title", 240), ("alt_title", 240), ("tagline", 400), ("overview", 5000)):
        val = str(getattr(payload, text_field) or "").strip()
        if val:
            record[text_field] = val[:max_len]
        else:
            record.pop(text_field, None)

    if payload.year is not None and 1888 <= int(payload.year) <= 2100:
        record["year"] = int(payload.year)
    else:
        record.pop("year", None)

    if payload.rating is not None and math.isfinite(payload.rating) and 0 <= float(payload.rating) <= 10:
        record["rating"] = round(float(payload.rating), 1)
    else:
        record.pop("rating", None)

    raw_genres = payload.genres
    if isinstance(raw_genres, str):
        genre_list = [g.strip()[:40] for g in raw_genres.split(",") if g.strip()]
    elif isinstance(raw_genres, list):
        genre_list = [str(g).strip()[:40] for g in raw_genres if str(g).strip()]
    else:
        genre_list = []
    if genre_list:
        record["genres"] = genre_list[:10]
    else:
        record.pop("genres", None)

    for intro_field in ("intro_start", "intro_end"):
        val = getattr(payload, intro_field)
        if val is not None and math.isfinite(val) and float(val) >= 0:
            record[intro_field] = round(float(val), 1)
        else:
            record.pop(intro_field, None)

    # Poster cover handling (uploaded compressed data OR external HTTPS URL — URL uses 0 disk bytes!)
    if payload.clear_poster:
        old_file = record.pop("poster_file", None)
        record.pop("poster_url", None)
        if old_file:
            (COVERS_DIR / old_file).unlink(missing_ok=True)
    elif payload.poster_data:
        img_bytes = _decode_data_url_image(payload.poster_data)
        record["poster_file"] = _save_cover_bytes(key, "poster", img_bytes)
        record.pop("poster_url", None)
    else:
        p_url = str(payload.poster_url or "").strip()[:1000]
        if p_url.startswith(("https://", "http://", "/img/")):
            old_file = record.pop("poster_file", None)
            if old_file:
                (COVERS_DIR / old_file).unlink(missing_ok=True)
            record["poster_url"] = p_url
        elif not p_url and "poster_url" in record:
            record.pop("poster_url", None)

    # Backdrop handling
    if payload.clear_backdrop:
        old_file = record.pop("backdrop_file", None)
        record.pop("backdrop_url", None)
        if old_file:
            (COVERS_DIR / old_file).unlink(missing_ok=True)
    elif payload.backdrop_data:
        img_bytes = _decode_data_url_image(payload.backdrop_data)
        record["backdrop_file"] = _save_cover_bytes(key, "backdrop", img_bytes)
        record.pop("backdrop_url", None)
    else:
        b_url = str(payload.backdrop_url or "").strip()[:1000]
        if b_url.startswith(("https://", "http://", "/img/")):
            old_file = record.pop("backdrop_file", None)
            if old_file:
                (COVERS_DIR / old_file).unlink(missing_ok=True)
            record["backdrop_url"] = b_url
        elif not b_url and "backdrop_url" in record:
            record.pop("backdrop_url", None)

    meaningful_keys = {k for k in record.keys() if k != "updated_at"}
    if meaningful_keys:
        save_custom_meta_db(key, record)
    else:
        delete_custom_meta_db(key)

    return {"ok": True, "title": public_title(entry)}


@app.delete("/api/title/{title_key}/meta")
def reset_title_custom_meta(title_key: str, request: Request):
    require_write_permission(request)
    ensure_storage()
    key = title_key.strip().lower()
    library = build_library()
    entry = library["titles_by_key"].get(key)
    if entry is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy phim này trong thư viện")
    delete_custom_meta_db(key)
    return {"ok": True, "title": public_title(entry)}


@app.get("/api/meta/search")
def search_external_metadata(q: str = "", kind: str = "movie"):
    query = str(q or "").strip()[:160]
    if not query:
        return {"results": []}

    results = []
    session = get_session()

    # 1. TMDB (Vietnamese metadata + posters + backdrops) when key is available
    if tmdb_enabled():
        try:
            ttype = "tv" if kind == "series" else "movie"
            raw_list = tmdb_get(f"/search/{ttype}", {"query": query, "language": TMDB_LANGUAGE, "include_adult": "false"}).get("results") or []
            for item in raw_list[:6]:
                date = item.get("first_air_date") if ttype == "tv" else item.get("release_date")
                year = int(date[:4]) if date and date[:4].isdigit() else None
                p_path = item.get("poster_path")
                b_path = item.get("backdrop_path")
                vote = item.get("vote_average")
                results.append({
                    "source": "TMDB",
                    "title": (item.get("name") if ttype == "tv" else item.get("title")) or "",
                    "alt_title": (item.get("original_name") if ttype == "tv" else item.get("original_title")) or "",
                    "year": year,
                    "rating": round(float(vote), 1) if vote else None,
                    "genres": [],
                    "overview": item.get("overview") or "",
                    "poster_url": tmdb_img_url(p_path, "w500") if p_path else "",
                    "backdrop_url": tmdb_img_url(b_path, "w1280") if b_path else "",
                })
        except Exception:
            pass

    # 2. TVMaze (Zero API key needed — great for TV series & anime!)
    if kind == "series" or len(results) < 4:
        try:
            resp = session.get("https://api.tvmaze.com/search/shows", params={"q": query}, timeout=(4, 10))
            if resp.status_code == 200:
                for row in (resp.json() or [])[:5]:
                    show = row.get("show") or {}
                    img = show.get("image") or {}
                    prem = show.get("premiered") or ""
                    rate = (show.get("rating") or {}).get("average")
                    poster_https = str(img.get("original") or img.get("medium") or "").replace("http://", "https://")
                    if not show.get("name"):
                        continue
                    results.append({
                        "source": "TVMaze",
                        "title": show.get("name") or "",
                        "alt_title": "",
                        "year": int(prem[:4]) if prem[:4].isdigit() else None,
                        "rating": round(float(rate), 1) if rate else None,
                        "genres": _translate_genres_vi(show.get("genres") or []),
                        "overview": _strip_html_tags(show.get("summary") or ""),
                        "poster_url": poster_https,
                        "backdrop_url": "",
                    })
            resp.close()
        except Exception:
            pass

    # 3. Apple iTunes Search API (Zero API key needed — official high-res movie covers & synopses!)
    if kind != "series" or len(results) < 4:
        for country in ("VN", "US"):
            if len(results) >= 10:
                break
            try:
                resp = session.get(
                    "https://itunes.apple.com/search",
                    params={"term": query, "media": "movie", "entity": "movie", "country": country, "limit": 5},
                    timeout=(4, 10),
                )
                if resp.status_code == 200:
                    for item in (resp.json() or {}).get("results") or []:
                        art = str(item.get("artworkUrl100") or "")
                        hi_poster = re.sub(r"/\d+x\d+bb\.", "/600x900bb.", art) if art else ""
                        rel = str(item.get("releaseDate") or "")
                        genre = item.get("primaryGenreName")
                        t_name = item.get("trackName") or ""
                        if not t_name or any(r["poster_url"] == hi_poster and hi_poster for r in results):
                            continue
                        results.append({
                            "source": f"iTunes ({country})",
                            "title": t_name,
                            "alt_title": "",
                            "year": int(rel[:4]) if rel[:4].isdigit() else None,
                            "rating": None,
                            "genres": _translate_genres_vi([genre] if genre else []),
                            "overview": str(item.get("longDescription") or item.get("shortDescription") or "").strip(),
                            "poster_url": hi_poster,
                            "backdrop_url": "",
                        })
                resp.close()
            except Exception:
                pass

    # 4. Wikipedia Tiếng Việt enrichment for top match so users get a native Vietnamese synopsis without API keys!
    if results and not tmdb_enabled():
        vi_desc = wikipedia_vi_overview(query, year=results[0].get("year"), kind=kind)
        if vi_desc:
            top = dict(results[0])
            top["overview"] = vi_desc
            top["source"] = top["source"] + " + Wiki VI"
            results.insert(0, top)

    return {"results": results[:10]}


@app.get("/api/video/{video_key}/subtitles")
def list_video_subtitles(video_key: str):
    ensure_storage()
    key, video = get_video(video_key)
    return {
        "ok": True,
        "subtitles": get_video_subtitles(key, video.get("subtitles", [])),
        "oauth_configured": has_oauth_credentials(),
        "drive_upload_mode": drive_upload_mode(),
    }


@app.post("/api/video/{video_key}/subtitles")
def upload_video_subtitle(video_key: str, payload: SubtitleUploadPayload, request: Request):
    require_write_permission(request)
    ensure_storage()
    key, video = get_video(video_key)

    orig_name = Path(str(payload.filename or "subtitle.srt").replace("\\", "/")).name.strip()[:200]
    ext = Path(orig_name).suffix.lower()
    if ext not in SUBTITLE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Chỉ hỗ trợ tệp phụ đề định dạng .srt hoặc .vtt")

    raw_b64 = str(payload.content_base64 or "").strip()
    if not raw_b64:
        raise HTTPException(status_code=400, detail="Tệp phụ đề trống")
    if "," in raw_b64 and raw_b64.startswith("data:"):
        raw_b64 = raw_b64.split(",", 1)[1]
    try:
        raw_bytes = base64.b64decode(raw_b64, validate=False)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Dữ liệu tệp phụ đề không hợp lệ") from exc

    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Tệp phụ đề trống")
    if len(raw_bytes) > MAX_SUBTITLE_BYTES:
        raise HTTPException(status_code=413, detail="Tệp phụ đề vượt quá giới hạn 5 MB")

    decoded = decode_subtitle_bytes(raw_bytes)
    vtt_text = srt_to_webvtt(decoded)
    if "-->" not in vtt_text:
        raise HTTPException(status_code=400, detail="Tệp không chứa mốc thời gian phụ đề hợp lệ")

    lang = _sanitize_subtitle_lang(payload.lang)
    default_label = LANGUAGE_LABELS.get(lang, ("Phụ đề", lang))[0]
    label = str(payload.label or "").strip()[:80] or default_label
    target = str(payload.target or "auto").strip().lower()

    fallback_reason = ""
    if target != "server":
        try:
            uploaded = _upload_subtitle_to_drive(video, raw_bytes, ext, lang, label)
            sub_key = make_key("sub:" + uploaded["id"])
            SUBTITLE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            try:
                (SUBTITLE_CACHE_DIR / f"{uploaded['id']}.vtt").write_text(vtt_text, encoding="utf-8")
            except OSError:
                pass

            parsed = parse_subtitle_label(Path(video["name"]).stem, uploaded.get("name", ""))
            final_label, final_lang = parsed if parsed else (label, lang)
            sub_entry = {
                "key": sub_key,
                "id": uploaded["id"],
                "name": uploaded.get("name") or orig_name,
                "size": int(uploaded.get("size") or len(raw_bytes)),
                "label": final_label,
                "lang": final_lang,
            }
            with library_lock:
                if library_cache is not None:
                    library_cache["subtitles_by_key"][sub_key] = sub_entry
                    cached_video = library_cache["by_key"].get(key)
                    if cached_video is not None:
                        existing_subs = list(cached_video.get("subtitles") or [])
                        existing_subs = [s for s in existing_subs if s.get("key") != sub_key]
                        existing_subs.append({
                            "key": sub_key,
                            "label": final_label,
                            "lang": final_lang,
                            "name": sub_entry["name"],
                        })
                        cached_video["subtitles"] = existing_subs
            current_video = (
                library_cache["by_key"].get(key) if library_cache is not None else None
            ) or video
            refreshed_subs = get_video_subtitles(key, current_video.get("subtitles", []))
            chosen = next((s for s in refreshed_subs if s["key"] == sub_key), {
                "key": sub_key,
                "label": final_label,
                "lang": final_lang,
                "source": "drive",
                "is_default": False,
                "name": sub_entry["name"],
            })
            return {
                "ok": True,
                "stored_in": "drive",
                "fallback_reason": "",
                "subtitle": chosen,
                "subtitles": refreshed_subs,
            }
        except DriveUploadFallbackError as exc:
            fallback_reason = str(exc)

    sub_key = make_key(f"csub:{key}:{time.time_ns()}:{len(raw_bytes)}")
    fname, saved_size = _save_custom_subtitle_file(sub_key, vtt_text)
    saved = save_custom_subtitle_db({
        "sub_key": sub_key,
        "video_key": key,
        "label": label,
        "lang": lang,
        "filename": fname,
        "original_name": orig_name,
        "size": saved_size,
        "is_default": bool(payload.set_default),
        "created_at": int(time.time()),
    })
    refreshed_subs = get_video_subtitles(key, video.get("subtitles", []))
    chosen = next((s for s in refreshed_subs if s["key"] == sub_key), {
        "key": saved["sub_key"],
        "label": saved["label"],
        "lang": saved["lang"],
        "source": "server",
        "is_default": saved["is_default"],
        "name": saved["original_name"],
    })
    return {
        "ok": True,
        "stored_in": "server",
        "fallback_reason": fallback_reason,
        "subtitle": chosen,
        "subtitles": refreshed_subs,
    }


@app.delete("/api/video/{video_key}/subtitles/{sub_key}")
def delete_video_subtitle(video_key: str, sub_key: str, request: Request):
    require_write_permission(request)
    ensure_storage()
    key, video = get_video(video_key)
    skey = sub_key.strip().lower()

    with meta_lock:
        server_rec = custom_subtitles_by_key.get(skey)
    if server_rec is not None:
        if server_rec["video_key"] != key:
            raise HTTPException(status_code=404, detail="Không tìm thấy phụ đề này trên video")
        delete_custom_subtitle_db(skey)
        return {
            "ok": True,
            "removed_from": "server",
            "subtitles": get_video_subtitles(key, video.get("subtitles", [])),
        }

    attached = any(s.get("key") == skey for s in (video.get("subtitles") or []))
    lib = build_library()
    drive_meta = lib["subtitles_by_key"].get(skey) if attached else None
    if drive_meta is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy phụ đề này trên video")

    _trash_drive_subtitle(drive_meta["id"])
    with library_lock:
        if library_cache is not None:
            library_cache["subtitles_by_key"].pop(skey, None)
            cached_video = library_cache["by_key"].get(key)
            if cached_video is not None:
                cached_video["subtitles"] = [
                    s for s in (cached_video.get("subtitles") or []) if s.get("key") != skey
                ]
    try:
        (SUBTITLE_CACHE_DIR / f"{drive_meta['id']}.vtt").unlink(missing_ok=True)
    except OSError:
        pass

    current_drive_subs = (
        library_cache["by_key"].get(key, {}).get("subtitles", [])
        if library_cache is not None
        else []
    )
    return {
        "ok": True,
        "removed_from": "drive",
        "subtitles": get_video_subtitles(key, current_drive_subs),
    }


@app.get("/api/subtitle/{sub_key}.vtt")
def get_subtitle_vtt(sub_key: str):
    ensure_storage()
    skey = sub_key.strip().lower()
    with meta_lock:
        custom_sub = custom_subtitles_by_key.get(skey)
    if custom_sub is not None:
        path = CUSTOM_SUBS_DIR / custom_sub["filename"]
        if not path.exists():
            raise HTTPException(status_code=404, detail="Subtitle file not found")
        try:
            vtt_text = path.read_text(encoding="utf-8")
        except OSError as exc:
            raise HTTPException(status_code=500, detail="Could not read subtitle file") from exc
        return Response(
            content=vtt_text,
            media_type="text/vtt; charset=utf-8",
            headers={"Cache-Control": "public, max-age=3600"},
        )
    vtt_text = fetch_subtitle_vtt(get_subtitle_meta(skey))
    return Response(content=vtt_text, media_type="text/vtt; charset=utf-8", headers={"Cache-Control": "public, max-age=3600"})


@app.get("/img/d/{img_key}")
def drive_image(img_key: str, w: int = Query(default=480)):
    ensure_storage()
    key = img_key.strip().lower()
    if not re.fullmatch(r"[0-9a-f]{24}", key):
        raise HTTPException(status_code=404, detail="Image not found")
    width = w if w in THUMB_WIDTHS else 480

    info = build_library()["images_by_key"].get(key)
    if info is None:
        raise HTTPException(status_code=404, detail="Image not found")
    filename = f"{key}.img" if info["kind"] == "file" else f"{key}_{width}.img"
    path = IMAGE_CACHE_DIR / filename

    cached = serve_cached_image(path) if path.exists() else None
    if cached:
        return cached
    with get_chunk_lock("img", filename):
        cached = serve_cached_image(path) if path.exists() else None
        if cached:
            return cached
        return store_and_serve_image(path, download_drive_image(info, width))


@app.get("/img/tmdb/{size}/{filename}")
def tmdb_image(size: str, filename: str):
    ensure_storage()
    if size not in TMDB_IMAGE_SIZES or not re.fullmatch(r"[A-Za-z0-9_-]{4,80}\.(?:jpg|jpeg|png|webp)", filename):
        raise HTTPException(status_code=404, detail="Image not found")
    cache_name = f"tmdb_{size}_{filename}.img"
    path = IMAGE_CACHE_DIR / cache_name
    cached = serve_cached_image(path) if path.exists() else None
    if cached:
        return cached
    with get_chunk_lock("img", cache_name):
        cached = serve_cached_image(path) if path.exists() else None
        if cached:
            return cached
        data, _ = fetch_limited(f"https://image.tmdb.org/t/p/{size}/{filename}")
        if data is None:
            raise HTTPException(status_code=502, detail="TMDB image download failed")
        return store_and_serve_image(path, data)


@app.get("/video/{video_key}")
def stream_video(video_key: str, request: Request, download: int = Query(default=0)):
    _, video = get_video(video_key)
    metadata = get_metadata(video["id"])
    file_size = metadata["size"]
    range_header = request.headers.get("range")
    start, end = parse_range(range_header, file_size)
    status = 206 if range_header else 200
    if file_size > 0:
        executor.submit(prefetch, video["id"], start // CHUNK_SIZE, file_size)

    media_type = resolve_video_mime(video["name"], metadata.get("mimeType"))
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(0 if file_size <= 0 else end - start + 1),
        "Content-Type": media_type,
        "Cache-Control": "public, max-age=3600",
        "X-Accel-Buffering": "no",
    }
    if download:
        headers["Content-Disposition"] = f"attachment; filename*=UTF-8''{quote(video['name'])}"
    if status == 206 and file_size > 0:
        headers["Content-Range"] = "bytes %d-%d/%d" % (start, end, file_size)
    return StreamingResponse(iter_range(video["id"], start, end, file_size), status_code=status, headers=headers, media_type=media_type)


@app.head("/video/{video_key}")
def head_video(video_key: str):
    _, video = get_video(video_key)
    metadata = get_metadata(video["id"])
    return Response(
        status_code=200,
        headers={
            "Accept-Ranges": "bytes",
            "Content-Length": str(metadata["size"]),
            "Content-Type": resolve_video_mime(video["name"], metadata.get("mimeType")),
        },
    )


@app.get("/title/{title_key}", response_class=HTMLResponse)
def title_page(title_key: str):
    try:
        library = build_library()
    except HTTPException as exc:
        return not_found_page(exc.detail)
    key = title_key.strip().lower()
    entry = library["titles_by_key"].get(key)
    if entry is None:
        video = library["by_key"].get(key)
        if video is not None and video.get("series_key"):
            return RedirectResponse(url=f"/title/{video['series_key']}", status_code=302)
        return not_found_page("Không tìm thấy phim này. Có thể tệp đã bị đổi tên hoặc xóa khỏi Google Drive.")

    title = public_title(entry)
    context = {"title": title, "related": related_titles(library, key)}
    return render_template(
        "title.html",
        {
            "__PAGE_TITLE__": safe_text(f"{title['title']} | {SITE_NAME}"),
            "__TITLE_CONTEXT_JSON__": safe_json_for_html(context),
        },
    )


@app.get("/watch/{video_key}", response_class=HTMLResponse)
def watch_page(video_key: str):
    try:
        key, video = get_video(video_key)
        library = build_library()
    except HTTPException as exc:
        if exc.status_code == 404:
            return not_found_page("Không tìm thấy video này. Có thể tệp đã bị đổi tên hoặc xóa khỏi Google Drive.")
        return not_found_page(exc.detail)

    public = public_video(video)
    prev_episode = next_episode = None
    if video.get("type") == "episode":
        title = public_title(library["titles_by_key"][video["series_key"]])
        episodes = title["episodes"]
        index = next((i for i, ep in enumerate(episodes) if ep["key"] == key), -1)
        if index > 0:
            prev_episode = episodes[index - 1]
        if 0 <= index < len(episodes) - 1:
            next_episode = episodes[index + 1]
        page_title = f"{title['title']}: {video['title']}"
    else:
        title = public_title(library["titles_by_key"][key])
        page_title = title["title"]

    context = {"video": public, "title": title, "prev_episode": prev_episode, "next_episode": next_episode}
    return render_template(
        "watch.html",
        {
            "__PAGE_TITLE__": safe_text(f"{page_title} | {SITE_NAME}"),
            "__WATCH_CONTEXT_JSON__": safe_json_for_html(context),
        },
    )


def _ssr_poster_card(item):
    title_txt = safe_text(item.get("title") or item.get("name") or "")
    href = f"/title/{safe_text(item['key'])}"
    img_src = item.get("poster") or item.get("backdrop")
    if img_src:
        art_html = f'<img class="art-img" src="{safe_text(img_src)}" alt="{title_txt}" loading="lazy">'
    else:
        h = sum(ord(c) for c in (item.get("title") or "")) % 360
        h2 = (h + 48) % 360
        art_html = (
            f'<div class="art-fallback" style="--h1:{h};--h2:{h2}" aria-hidden="true">'
            f'<span class="art-fallback-title">{title_txt}</span></div>'
        )
    meta_bits = []
    if item.get("year"):
        meta_bits.append(f'<span>{safe_text(item["year"])}</span>')
    if item.get("kind") == "series":
        meta_bits.append(f'<span>{int(item.get("episode_count", 0))} tập</span>')
    elif item.get("ext"):
        meta_bits.append(f'<span>{safe_text(item["ext"])}</span>')
    meta_html = f'<div class="poster-meta meta-line">{"".join(meta_bits)}</div>' if meta_bits else ""
    return (
        f'<article class="poster-card">'
        f'<a class="poster-link" href="{href}">'
        f'<div class="poster-frame">{art_html}</div>'
        f'<div class="poster-info"><div class="poster-title">{title_txt}</div>{meta_html}</div>'
        f'</a></article>'
    )


@app.get("/", response_class=HTMLResponse)
def index():
    try:
        payload = {"ok": True, "error": None, **serialize_public_library(build_library())}
    except HTTPException as exc:
        payload = {
            "ok": False,
            "error": exc.detail,
            "site_name": SITE_NAME,
            "refreshed_at": int(time.time()),
            "tmdb_enabled": tmdb_enabled(),
            "titles": [],
            "movies": [],
            "series": [],
        }

    titles = payload.get("titles") or []
    has_error = payload.get("ok") is False and bool(payload.get("error"))
    is_empty = not titles and not has_error

    ssr_cards = "".join(_ssr_poster_card(t) for t in titles)
    m_count = sum(1 for t in titles if t.get("kind") == "movie")
    s_count = sum(1 for t in titles if t.get("kind") == "series")
    ep_count = sum(int(t.get("episode_count") or 0) for t in titles)
    ssr_summary = (
        f"Hiển thị {len(titles)} tựa phim ({m_count} phim lẻ, {s_count} phim bộ, {ep_count} tập)"
        if titles else ""
    )

    return render_template(
        "index.html",
        {
            "__INITIAL_LIBRARY_JSON__": safe_json_for_html(payload),
            "__ERROR_HIDDEN__": "" if has_error else " hidden",
            "__ERROR_TEXT__": safe_text(payload.get("error") or ""),
            "__ONBOARD_HIDDEN__": "" if is_empty else " hidden",
            "__CATALOG_HIDDEN__": "" if titles else " hidden",
            "__SSR_SUMMARY__": safe_text(ssr_summary),
            "__SSR_CATALOG_CARDS__": ssr_cards,
        },
    )
