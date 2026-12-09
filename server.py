import hashlib
import hmac
import html
import json
import math
import os
import re
import shutil
import sqlite3
import threading
import time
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

# /var/data on Linux/Railway; ./data when testing on Windows without DATA_DIR.
DEFAULT_DATA_DIR = "/var/data" if os.name != "nt" else str(BASE_DIR / "data")
DATA_DIR = Path(os.getenv("DATA_DIR", DEFAULT_DATA_DIR))
CACHE_DIR = DATA_DIR / "cache"
SUBTITLE_CACHE_DIR = CACHE_DIR / "_subtitles"
IMAGE_CACHE_DIR = DATA_DIR / "images"
DB_FILE = DATA_DIR / "progress.db"
LOCAL_SERVICE_ACCOUNT_FILE = BASE_DIR / "service-account.json"

SITE_NAME = os.getenv("SITE_NAME", "Rạp Nhà").strip() or "Rạp Nhà"
DRIVE_ROOT_FOLDER_ID = os.getenv("DRIVE_ROOT_FOLDER_ID", "1-l0SF3-SpaN3GopA5R2Aezqc17y539C9")
DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files/"
CHUNK_SIZE = 8 * 1024 * 1024
MAX_CACHE_TOTAL = int(os.getenv("MAX_CACHE_BYTES", str(2 * 1024 * 1024 * 1024)))
MAX_IMAGE_CACHE_TOTAL = int(os.getenv("MAX_IMAGE_CACHE_BYTES", str(256 * 1024 * 1024)))
MAX_SUBTITLE_BYTES = 5 * 1024 * 1024
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_INFO_BYTES = 256 * 1024
PREFETCH_CHUNKS = 2
PREFETCH_WORKERS = 3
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
    "videoMediaMetadata(width,height,durationMillis))"
)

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

YEAR_PATTERN = re.compile(r"(?<!\d)(19\d{2}|20\d{2})(?!\d)")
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


storage_lock = threading.Lock()
storage_initialized = False

credentials_instance = None
credentials_lock = threading.Lock()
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
meta_lock = threading.Lock()
enrich_guard = threading.Lock()
enrich_pending = False

executor = ThreadPoolExecutor(max_workers=PREFETCH_WORKERS)
enrich_executor = ThreadPoolExecutor(max_workers=1)


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def ensure_storage():
    global storage_initialized
    if storage_initialized:
        return
    with storage_lock:
        if storage_initialized:
            return
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        SUBTITLE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        IMAGE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        DB_FILE.parent.mkdir(parents=True, exist_ok=True)
        init_db()
        load_title_meta()
        storage_initialized = True


def db_connect():
    return sqlite3.connect(DB_FILE, timeout=30)


def init_db():
    connection = db_connect()
    try:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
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
        connection.commit()
    finally:
        connection.close()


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
    connection = db_connect()
    try:
        connection.execute(
            "INSERT INTO title_meta (title_key, data, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(title_key) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at",
            (key, json.dumps(data, ensure_ascii=False), int(time.time())),
        )
        connection.commit()
    finally:
        connection.close()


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
            info, scopes=["https://www.googleapis.com/auth/drive.readonly"]
        )
        return credentials_instance

    if LOCAL_SERVICE_ACCOUNT_FILE.exists():
        credentials_instance = service_account.Credentials.from_service_account_file(
            str(LOCAL_SERVICE_ACCOUNT_FILE), scopes=["https://www.googleapis.com/auth/drive.readonly"]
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


def drive_list(query, fields):
    page_token = None
    items = []
    while True:
        response = get_session().get(
            "https://www.googleapis.com/drive/v3/files",
            params={
                "q": query,
                "spaces": "drive",
                "pageSize": 1000,
                "orderBy": "name_natural",
                "fields": fields + ",nextPageToken",
                "pageToken": page_token,
            },
            headers=drive_headers(),
            timeout=(10, 30),
        )
        if response.status_code != 200:
            response.close()
            raise HTTPException(status_code=502, detail="Google Drive library listing failed")
        data = response.json()
        response.close()
        items.extend(data.get("files", []))
        page_token = data.get("nextPageToken")
        if not page_token:
            break
    return items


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


def classify_items(items):
    groups = {"folders": [], "videos": [], "subs": [], "images": [], "json": []}
    for item in items:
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
            token = suffix.split(".")[0].casefold()
            if token in LANGUAGE_LABELS:
                return LANGUAGE_LABELS[token]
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
            matched.append({"key": sub_key, "label": label, "lang": lang})
        video["subtitles"] = matched


# ---------------------------------------------------------------------------
# Library
# ---------------------------------------------------------------------------

def build_video_entry(item, entry_type, images, image_files=(), series_info=None, season_name=None):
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


def build_library(force=False):
    global library_cache, library_cache_time
    now = time.time()
    if not force and library_cache is not None and now - library_cache_time < LIBRARY_TTL:
        return library_cache

    with library_lock:
        now = time.time()
        if not force and library_cache is not None and now - library_cache_time < LIBRARY_TTL:
            return library_cache

        root = classify_items(drive_list(f"'{DRIVE_ROOT_FOLDER_ID}' in parents and trashed = false", DRIVE_FIELDS))
        images = {}
        subtitles_by_key = {}

        movies = []
        for item in root["videos"]:
            entry = build_video_entry(item, "movie", images)
            stem = Path(item["name"]).stem
            entry["kind"] = "movie"
            entry["poster_img"] = register_file_image(images, find_image(stem, root["images"], POSTER_SUFFIXES))
            entry["backdrop_img"] = register_file_image(images, find_image(stem, root["images"], BACKDROP_SUFFIXES))
            stem_fold = stem.casefold()
            entry["info_file"] = find_info_file(root["json"], {stem_fold + ".json", stem_fold + ".info.json"})
            movies.append(entry)
        attach_subtitles(movies, root["subs"], subtitles_by_key)
        movies.sort(key=lambda item: natural_sort_key(item["name"]))

        series = []
        for folder in sorted(root["folders"], key=lambda item: natural_sort_key(item["name"])):
            series_key = make_key("series:" + folder["id"])
            series_meta = {"id": folder["id"], "name": folder["name"], "key": series_key}
            children = classify_items(drive_list(f"'{folder['id']}' in parents and trashed = false", DRIVE_FIELDS))

            episodes = [
                build_video_entry(item, "episode", images, children["images"], series_info=series_meta)
                for item in children["videos"]
            ]
            attach_subtitles(episodes, children["subs"], subtitles_by_key)
            episodes.sort(key=lambda item: natural_sort_key(item["name"]))

            # One nested season level: Series / Season 1 / E01.mp4
            for season_folder in sorted(children["folders"], key=lambda item: natural_sort_key(item["name"])):
                season = classify_items(
                    drive_list(f"'{season_folder['id']}' in parents and trashed = false", DRIVE_FIELDS)
                )
                season_eps = [
                    build_video_entry(
                        item, "episode", images, season["images"],
                        series_info=series_meta, season_name=season_folder["name"],
                    )
                    for item in season["videos"]
                ]
                attach_subtitles(season_eps, season["subs"], subtitles_by_key)
                season_eps.sort(key=lambda item: natural_sort_key(item["name"]))
                episodes.extend(season_eps)

            if not episodes:
                continue

            title, year = clean_title(folder["name"], strip_ext=False)
            latest = max([folder.get("modifiedTime", "")] + [ep.get("modified_time", "") for ep in episodes])
            series.append({
                "key": series_key,
                "kind": "series",
                "name": folder["name"],
                "title": title,
                "year": year,
                "id": folder["id"],
                "modified_time": latest,
                "total_size": sum(ep["size"] for ep in episodes),
                "episodes": episodes,
                "poster_img": register_file_image(images, find_named_image(children["images"], POSTER_NAMES)),
                "backdrop_img": register_file_image(images, find_named_image(children["images"], BACKDROP_NAMES)),
                "info_file": find_info_file(children["json"], INFO_NAMES),
            })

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

def tmdb_enabled():
    return bool(TMDB_API_KEY or TMDB_READ_TOKEN)


def tmdb_get(path, params):
    params = dict(params or {})
    headers = {"Accept": "application/json"}
    if TMDB_READ_TOKEN:
        headers["Authorization"] = "Bearer " + TMDB_READ_TOKEN
    else:
        params["api_key"] = TMDB_API_KEY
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
        DRIVE_FILES_URL + file_id, headers=drive_headers(), params={"alt": "media"}, limit=MAX_INFO_BYTES
    )
    if data is None:
        raise RuntimeError(f"info.json download failed ({status})")
    return sanitize_info(json.loads(data.decode("utf-8-sig")))


def meta_needs_refresh(entry, existing, now):
    if existing is None:
        return True
    if existing.get("info_version", "") != entry.get("info_version", ""):
        return True
    status = existing.get("tmdb_status")
    age = now - int(existing.get("fetched_at", 0))
    if not tmdb_enabled():
        return status != "disabled"
    if status == "disabled":
        return True
    if status == "found":
        return age > META_TTL_FOUND
    if status == "not_found":
        return age > META_TTL_MISSING
    return age > META_TTL_ERROR


def enrich_title(entry):
    data = {"info_version": entry.get("info_version", ""), "fetched_at": int(time.time()), "info": {}, "tmdb": {}}
    if entry.get("info_file"):
        try:
            data["info"] = fetch_info_json(entry["info_file"]["id"])
        except Exception:
            data["info"] = {}
    if not tmdb_enabled():
        data["tmdb_status"] = "disabled"
        return data
    info = data["info"]
    try:
        found = tmdb_lookup(
            entry.get("kind", "movie"),
            info.get("title") or entry.get("title") or entry.get("name"),
            info.get("year") or entry.get("year"),
            tmdb_id=info.get("tmdb_id"),
            tmdb_type=info.get("tmdb_type"),
        )
        data["tmdb"] = found or {}
        data["tmdb_status"] = "found" if found else "not_found"
    except Exception:
        data["tmdb_status"] = "error"
    return data


def run_enrichment(force=False):
    global enrich_pending
    try:
        library = library_cache
        if library is None:
            return
        ensure_storage()
        now = time.time()
        for key, entry in list(library["titles_by_key"].items()):
            with meta_lock:
                existing = title_meta.get(key)
            if not force and not meta_needs_refresh(entry, existing, now):
                continue
            data = enrich_title(entry)
            with meta_lock:
                title_meta[key] = data
            try:
                save_title_meta(key, data)
            except sqlite3.Error:
                pass
    finally:
        with enrich_guard:
            enrich_pending = False


def schedule_enrichment(force=False):
    global enrich_pending
    with enrich_guard:
        if enrich_pending:
            return
        enrich_pending = True
    enrich_executor.submit(run_enrichment, force)


def merged_meta(key):
    with meta_lock:
        raw = title_meta.get(key)
    if not raw:
        return {}
    merged = {}
    for source in (raw.get("tmdb") or {}, raw.get("info") or {}):
        for field, value in source.items():
            if value not in (None, "", []):
                merged[field] = value
    return merged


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
        "subtitles": item.get("subtitles", []),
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
    display = meta.get("title") or entry["title"]
    alt_title = None
    for candidate in (meta.get("tmdb_title"), meta.get("original_title")):
        if candidate and fold(candidate) != fold(display):
            alt_title = candidate
            break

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
        "poster": img_url(entry.get("poster_img")) or tmdb_img_url(meta.get("poster_path"), "w500"),
        "backdrop": img_url(entry.get("backdrop_img")) or tmdb_img_url(meta.get("backdrop_path"), "w1280"),
        "modified_time": entry.get("modified_time", ""),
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
    return {
        "site_name": SITE_NAME,
        "refreshed_at": library.get("refreshed_at", int(time.time())),
        "tmdb_enabled": tmdb_enabled(),
        "titles": all_public_titles(library),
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


def get_metadata(file_id):
    now = time.time()
    with metadata_lock:
        cached = metadata_cache.get(file_id)
        if cached and now - cached["time"] < METADATA_TTL:
            return cached["data"]
    response = get_session().get(
        DRIVE_FILES_URL + file_id,
        params={"fields": "id,name,size,mimeType"},
        headers=drive_headers(),
        timeout=(10, 30),
    )
    if response.status_code != 200:
        response.close()
        raise HTTPException(status_code=502, detail="Google Drive metadata error")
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


def evict_directory(directory, pattern, limit, lock):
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
        if total <= limit:
            return
        files.sort(key=lambda item: item[0])
        for _, path, size in files:
            if total <= limit:
                break
            try:
                path.unlink()
                total -= size
            except OSError:
                pass


def evict_cache():
    evict_directory(CACHE_DIR, "chunk_*.bin", MAX_CACHE_TOTAL, evict_lock)


def clear_cache():
    ensure_storage()
    for directory, lock in ((CACHE_DIR, evict_lock), (IMAGE_CACHE_DIR, image_evict_lock)):
        with lock:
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
    path = chunk_path(file_id, index)

    with get_chunk_lock(file_id, index):
        try:
            if path.exists() and path.stat().st_size == expected:
                touch_cache_file(path)
                return path
        except OSError:
            pass

        response = get_session().get(
            DRIVE_FILES_URL + file_id,
            params={"alt": "media"},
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
        finally:
            response.close()
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass


def prefetch(file_id, first_index, file_size):
    if file_size <= 0:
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


def iter_range(file_id, start, end, file_size):
    if file_size <= 0 or start > end:
        return
    for index in range(start // CHUNK_SIZE, end // CHUNK_SIZE + 1):
        path = download_chunk(file_id, index, file_size)
        if path is None:
            return
        touch_cache_file(path)
        chunk_start = index * CHUNK_SIZE
        offset = max(start, chunk_start) - chunk_start
        limit = min(end, chunk_start + CHUNK_SIZE - 1) - chunk_start
        with open(path, "rb") as source:
            source.seek(offset)
            remaining = limit - offset + 1
            while remaining > 0:
                block = source.read(min(1024 * 1024, remaining))
                if not block:
                    return
                remaining -= len(block)
                yield block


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
    evict_directory(IMAGE_CACHE_DIR, "*.img", MAX_IMAGE_CACHE_TOTAL, image_evict_lock)
    return Response(content=data, media_type=media_type, headers=IMAGE_CACHE_HEADERS)


def download_drive_image(info, width):
    if info["kind"] == "file":
        if info.get("size", 0) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Image is too large")
        data, _ = fetch_limited(DRIVE_FILES_URL + info["id"], headers=drive_headers(), params={"alt": "media"})
    else:
        link = re.sub(r"=s\d+(?:-[a-z0-9-]+)?$", f"=w{width}", info["link"])
        data, _ = fetch_limited(link, headers=drive_headers())
        if data is None:
            data, _ = fetch_limited(link)
    if data is None:
        raise HTTPException(status_code=502, detail="Image download failed")
    return data


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_storage()
    yield
    executor.shutdown(wait=False)
    enrich_executor.shutdown(wait=False)


app = FastAPI(title="Drive Video Streaming", lifespan=lifespan)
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
        DRIVE_FILES_URL + sub_meta["id"], headers=drive_headers(), params={"alt": "media"}, limit=MAX_SUBTITLE_BYTES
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


def safe_json_for_html(data):
    raw = json.dumps(data, ensure_ascii=False)
    return raw.replace("</", "<\\/").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def safe_text(value):
    return html.escape(str(value), quote=True)


def render_template(template_name, replacements, status_code=200):
    content = (TEMPLATES_DIR / template_name).read_text(encoding="utf-8")
    replacements = {"__SITE_NAME__": safe_text(SITE_NAME), **replacements}
    for placeholder, value in replacements.items():
        content = content.replace(placeholder, value)
    return HTMLResponse(content, status_code=status_code)


def not_found_page(message):
    return render_template("404.html", {"__MESSAGE__": safe_text(message)}, status_code=404)


@app.get("/health")
def health():
    ensure_storage()
    cache_bytes, cached_chunks = get_cache_stats()
    image_bytes, cached_images = directory_stats(IMAGE_CACHE_DIR, "*.img")
    with meta_lock:
        meta_count = len(title_meta)
    base = {
        "chunk_size_mb": CHUNK_SIZE // 1024 // 1024,
        "cache_used_mb": round(cache_bytes / 1024 / 1024, 2),
        "cache_limit_gb": round(MAX_CACHE_TOTAL / 1024 / 1024 / 1024, 2),
        "cached_chunks": cached_chunks,
        "image_cache_mb": round(image_bytes / 1024 / 1024, 2),
        "cached_images": cached_images,
        "credentials_configured": has_credentials_source(),
        "tmdb_enabled": tmdb_enabled(),
        "metadata_entries": meta_count,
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
    connection = db_connect()
    try:
        connection.execute(
            "INSERT INTO progress (viewer_id, video_key, position, duration, completed, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(viewer_id, video_key) DO UPDATE SET "
            "position=excluded.position, duration=excluded.duration, "
            "completed=excluded.completed, updated_at=excluded.updated_at",
            (viewer_id, key, position, duration, 1 if completed else 0, updated_at),
        )
        connection.commit()
    finally:
        connection.close()
    return {"ok": True, "position": position, "duration": duration, "updated_at": updated_at, "completed": completed}


@app.delete("/api/progress/{video_key}")
def delete_progress(video_key: str, viewer_id: str = ""):
    ensure_storage()
    key = video_key.strip().lower()[:64]
    viewer_id = viewer_id.strip()[:128]
    if not viewer_id:
        raise HTTPException(status_code=400, detail="viewer_id is required")
    connection = db_connect()
    try:
        connection.execute("DELETE FROM progress WHERE viewer_id=? AND video_key=?", (viewer_id, key))
        connection.commit()
    finally:
        connection.close()
    return {"ok": True}


@app.get("/api/subtitle/{sub_key}.vtt")
def get_subtitle_vtt(sub_key: str):
    vtt_text = fetch_subtitle_vtt(get_subtitle_meta(sub_key))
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

    media_type = metadata.get("mimeType") or "video/mp4"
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
            "Content-Type": metadata.get("mimeType") or "video/mp4",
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
        }
    return render_template("index.html", {"__INITIAL_LIBRARY_JSON__": safe_json_for_html(payload)})
