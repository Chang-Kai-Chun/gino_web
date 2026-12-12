"""網站工具 (double-click 網站工具.bat, or `uv run gino-web editor`).

Serves a small web app at http://127.0.0.1:8765 with these tabs:
- 排版: edits <folder>/layout.json and <folder>/info.md for photos_original/proj3/<札記>/ and
  photos_original/proj2/series/<專題>/. Photos come from <folder>/pic/; thumbnails are cached in .cache/editor/
  (originals are never touched). The draft is rendered with the site's own CSS and site/js/journal-render.js.
- 照片 / 更新網站 / 預覽 / 發布: see tools.py (photo_name.md, optimize, site/ preview, git commit + push).
"""

import hashlib
import json
import mimetypes
import re
import secrets
import shutil
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from PIL import Image, ImageOps

from . import EXTS, ID_RE, LAYOUT, PROJ2_CATEGORIES, ROOT, SERIES_DIR, SRC_DIR, journal_id, oriented_size, parse_info
from . import tools

VAULT = SRC_DIR / "proj3"
BASES = {"proj3": VAULT, "series": SERIES_DIR}  # key prefix -> folder holding one subfolder per entry
GROUP = {"proj3": "札記", "series": "攝影專題"}
# info.md fields the editor writes, in order (代號 = URL id, assigned once on the first save)
FIELDS = {
    "proj3": ["標題", "日期", "簡介", "連結", "封面", "代號"],
    "series": ["標題", "日期", "地點", "簡介", "模特兒", "合作者", "封面", "代號"],
}
STATIC = Path(__file__).parent / "editor_static"
SITE = ROOT / "site"
CACHE = ROOT / ".cache" / "editor"
BACKUPS = ROOT / ".cache" / "editor-backups"
PIC = "pic"
THUMB_SIZES = {"s": 360, "l": 1400}
PORT = 8765
HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}  # other websites must not be able to drive this tool

mimetypes.add_type("text/javascript", ".js")  # Windows' registry sometimes maps .js to text/plain
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/webp", ".webp")

_size_cache: dict[tuple[str, float], tuple[int, int]] = {}
_thumb_lock = threading.Lock()


def entry_dir(key: str) -> tuple[str, Path] | tuple[None, None]:
    """'proj3/<folder>' or 'series/<folder>' -> (kind, folder path); (None, None) if it isn't an entry folder."""
    kind, _, name = key.partition("/")
    base = BASES.get(kind)
    if base is None or not name:
        return None, None
    p = (base / name).resolve()
    if p.parent != base.resolve() or not p.is_dir() or p.name.startswith("."):
        return None, None
    return kind, p


def inside(base: Path, rel: str) -> Path | None:
    p = (base / rel).resolve()
    return p if p.is_file() and base.resolve() in p.parents else None


def image_size(path: Path) -> tuple[int, int]:
    key = (str(path), path.stat().st_mtime)
    if key not in _size_cache:
        with Image.open(path) as img:
            _size_cache[key] = oriented_size(img)
    return _size_cache[key]


def thumbnail(path: Path, size: str) -> Path:
    edge = THUMB_SIZES[size]
    st = path.stat()
    key = hashlib.sha1(f"{path}|{st.st_mtime}|{st.st_size}|{edge}".encode()).hexdigest()[:20]
    out = CACHE / f"{key}.jpg"
    if not out.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        with Image.open(path) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            img.thumbnail((edge, edge), Image.LANCZOS)
            tmp = out.with_suffix(f".{threading.get_ident()}.tmp")
            img.save(tmp, "JPEG", quality=82)
            with _thumb_lock:
                try:
                    tmp.replace(out)
                except PermissionError:  # another request wrote it first (Windows file lock)
                    tmp.unlink(missing_ok=True)
    return out


def list_entries() -> list[dict]:
    items = []
    for kind, base in BASES.items():
        group = []
        folders = sorted(x for x in base.glob("*") if x.is_dir() and not x.name.startswith(".")) if base.exists() else []
        for p in folders:
            info = parse_info(p / "info.md")
            if (p / LAYOUT).exists():
                state = "layout"
            elif kind == "proj3" and (p / "index.md").exists():
                state = "markdown"  # written as index.md: the editor must not take it over
            elif kind == "proj3" and list(p.glob("*.pdf")):
                state = "pdf"
            else:
                state = "new"
            group.append({"key": f"{kind}/{p.name}", "kind": kind, "group": GROUP[kind], "folder": p.name,
                          "title": info.get("標題") or p.name, "date": info.get("日期", ""), "state": state,
                          "editable": state in ("layout", "new"), "hasTitle": bool(info.get("標題"))})
        group.sort(key=lambda j: (bool(j["date"]), j["date"]), reverse=True)
        items += group
    return items


def load_entry(kind: str, folder: Path) -> dict:
    info = parse_info(folder / "info.md")
    if not info.get("封面") and info.get("_cover"):
        info["封面"] = info["_cover"]  # older files embed the cover image in the body
    pic = folder / PIC
    photos = []
    if pic.is_dir():
        for p in sorted((x for x in pic.rglob("*") if x.suffix.lower() in EXTS), key=lambda x: x.name.casefold()):
            try:
                w, h = image_size(p)
            except OSError:
                continue
            photos.append({"f": p.relative_to(folder).as_posix(), "w": w, "h": h})
    layout = {"version": 1, "blocks": []}
    if (folder / LAYOUT).exists():
        layout = json.loads((folder / LAYOUT).read_text(encoding="utf-8"))
    return {
        "key": f"{kind}/{folder.name}",
        "kind": kind,
        "folder": folder.name,
        "fields": FIELDS[kind],
        "info": {k: v for k, v in info.items() if not k.startswith("_")},
        "photos": photos,
        "layout": layout,
        "pic": (pic.relative_to(ROOT)).as_posix(),
    }


def backup(kind: str, target: Path, stem: str) -> None:
    """Keep the last 30 versions of target outside the photo folders, just in case."""
    if not target.exists():
        return
    folder = target.parent.name
    bdir = BACKUPS / folder if kind == "proj3" else BACKUPS / kind / folder
    bdir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(target, bdir / time.strftime(f"{stem}-%Y%m%d-%H%M%S{target.suffix}"))
    for old in sorted(bdir.glob(f"{stem}-*{target.suffix}"))[:-30]:
        old.unlink()


def write_atomic(target: Path, text: str) -> None:
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(target)


def save_layout(kind: str, folder: Path, layout: dict) -> None:
    target = folder / LAYOUT
    backup(kind, target, "layout")
    write_atomic(target, json.dumps(layout, ensure_ascii=False, indent=1) + "\n")


def used_ids(kind: str) -> set[str]:
    base = BASES[kind]
    return {parse_info(p / "info.md").get("代號", "") for p in base.glob("*") if p.is_dir()} if base.exists() else set()


def new_id(kind: str, folder: Path) -> str:
    """URL id for an entry saved for the first time. A journal already on the site keeps its old id (so its URL
    doesn't change); everything else gets a random one, so the folder name never shows up in the URL."""
    if kind == "proj3":
        old = journal_id(folder.name)
        if (SITE / "data" / f"journal-{old}.js").exists() or (SITE / "journal" / "files" / f"{old}.pdf").exists():
            return old
    taken = used_ids(kind)
    while True:
        cand = ("j" if kind == "proj3" else "s") + secrets.token_hex(4)
        if cand not in taken:
            return cand


def save_info(kind: str, folder: Path, given: dict) -> None:
    """Write info.md from the editor's header fields. Keeps the existing 代號 (or assigns one), and any body text;
    an image embedded in the body (the old way to set the cover) is replaced by the 封面 field."""
    target = folder / "info.md"
    old = parse_info(target)
    def clean(k: str) -> str:  # front matter is one line per field; 合作者 (one person per line) is joined with ；
        v = str(given.get(k) or "").strip()
        return re.sub(r"\s*\n\s*", "；" if k == "合作者" else " ", v)

    values = {k: clean(k) for k in FIELDS[kind] if k != "代號"}
    values["代號"] = old.get("代號") if ID_RE.fullmatch(old.get("代號", "")) else new_id(kind, folder)
    body: list[str] = []
    if target.exists():
        lines = target.read_text(encoding="utf-8").splitlines()
        if lines and lines[0].strip() == "---":
            end = next((i for i, l in enumerate(lines[1:], 1) if l.strip() == "---"), len(lines))
            for l in lines[1:end]:  # front matter keys the editor doesn't know: keep them
                k, sep, v = l.partition(":")
                if sep and k.strip() not in FIELDS[kind]:
                    values[k.strip()] = v.strip()
            lines = lines[end + 1:]
        body = [l for l in lines if not re.fullmatch(r"\s*!\[\[[^\]]+\]\]\s*|\s*!\[[^\]]*\]\([^)]+\)\s*", l)]
    while body and not body[0].strip():
        body.pop(0)
    text = "---\n" + "".join(f"{k}: {v}\n" for k, v in values.items()) + "---\n" + ("\n".join(body) + "\n" if body else "")
    backup(kind, target, "info")
    write_atomic(target, text)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # keep the console quiet
        pass

    def send(self, status: int, body: bytes, ctype: str, cache: bool = False) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=86400" if cache else "no-store")
        self.end_headers()
        self.wfile.write(body)

    def json(self, data, status: int = 200) -> None:
        self.send(status, json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def file(self, path: Path | None, cache: bool = False) -> None:
        if path is None or not path.is_file():
            return self.send(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype == "application/json":
            ctype += "; charset=utf-8"
        self.send(200, path.read_bytes(), ctype, cache)

    def allowed(self, post: bool) -> bool:
        """Only this tool's own page may use it: checks Host (DNS rebinding) and, for POST, Origin (other sites)."""
        ok = self.headers.get("Host", "") in HOSTS
        origin = self.headers.get("Origin")
        if post and origin and origin.removeprefix("http://") not in HOSTS:
            ok = False
        if not ok:
            self.send(403, b"forbidden", "text/plain")
        return ok

    def body(self) -> dict:
        data = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if not isinstance(data, dict):
            raise ValueError("body")
        return data

    def do_GET(self):
        if not self.allowed(post=False):
            return
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        path = unquote(url.path)
        try:
            if path == "/api/info":
                return self.json({"live": tools.live_url()})
            if path == "/api/photos":
                return self.json(tools.photos_data())
            if path == "/api/pthumb":
                cat = q.get("c", "")
                src = inside(SRC_DIR / "proj2" / cat, q.get("f", "")) if cat in PROJ2_CATEGORIES else None
                if src is None or src.suffix.lower() not in EXTS:
                    return self.send(404, b"not found", "text/plain")
                return self.file(thumbnail(src, "s"), cache=True)
            if path == "/api/job":
                job = tools.JOBS.get(q.get("name", ""))
                return self.json(job.view() if job else {"running": False, "lines": [], "none": True})
            if path == "/api/state":
                running = next((j.name for j in tools.JOBS.values() if j.running), None)
                return self.json({"stale": tools.source_changes(), "last": tools.LAST_OPTIMIZE or None, "running": running})
            if path == "/api/git":
                return self.json(tools.git_status())
            if path == "/api/deploy":
                return self.json(tools.deploy_status(q.get("sha", "")))
            if path in ("/", "/index.html"):
                return self.file(STATIC / "index.html")
            if path.startswith("/static/"):
                return self.file(inside(STATIC, path[len("/static/"):]))
            if path.startswith("/site/"):
                return self.file(inside(SITE, path[len("/site/"):]))
            if path == "/api/entries":
                return self.json(list_entries())
            if path == "/api/entry":
                kind, folder = entry_dir(q.get("j", ""))
                return self.json(load_entry(kind, folder)) if folder else self.json({"error": "找不到這個資料夾"}, 404)
            if path == "/api/thumb":
                _, folder = entry_dir(q.get("j", ""))
                src = inside(folder, q.get("f", "")) if folder else None
                if src is None or q.get("s", "s") not in THUMB_SIZES:
                    return self.send(404, b"not found", "text/plain")
                return self.file(thumbnail(src, q.get("s", "s")), cache=True)
            self.send(404, b"not found", "text/plain")
        except ConnectionError:  # browser closed / reloaded mid-request
            pass

    def do_POST(self):
        if not self.allowed(post=True):
            return
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        try:
            if url.path == "/api/photos":
                cats = self.body().get("cats")
                if not isinstance(cats, list):
                    raise ValueError("cats")
                tools.save_photo_names(cats)
                return self.json({"ok": True, "saved": time.strftime("%H:%M:%S")})
            if url.path == "/api/optimize":
                tools.start_job("optimize", tools.run_optimize)
                return self.json({"ok": True})
            if url.path == "/api/publish":
                tools.start_job("publish", tools.run_publish, str(self.body().get("message") or ""))
                return self.json({"ok": True})
            if url.path == "/api/shutdown":
                self.json({"ok": True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
        except RuntimeError as e:  # another job is running
            return self.json({"error": str(e)}, 409)
        except (ValueError, json.JSONDecodeError):
            return self.json({"error": "資料格式錯誤"}, 400)
        if url.path != "/api/save":
            return self.send(404, b"not found", "text/plain")
        key = q.get("j", "")
        kind, folder = entry_dir(key)
        if folder is None:
            return self.json({"error": "找不到這個資料夾"}, 404)
        if not next((e for e in list_entries() if e["key"] == f"{kind}/{folder.name}"), {}).get("editable"):
            return self.json({"error": "這篇不是用排版工具做的（index.md 或 PDF），不能用排版工具存檔"}, 400)
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            if not isinstance(body.get("blocks"), list):
                raise ValueError("blocks")
            info = body.get("info")
            if info is not None and not isinstance(info, dict):
                raise ValueError("info")
        except (ValueError, json.JSONDecodeError):
            return self.json({"error": "資料格式錯誤"}, 400)
        save_layout(kind, folder, {"version": 1, "blocks": body["blocks"]})
        out = {"ok": True, "saved": time.strftime("%H:%M:%S")}
        if info is not None:
            if str(info.get("標題") or "").strip():
                save_info(kind, folder, info)
                out["info"] = {k: v for k, v in parse_info(folder / "info.md").items() if not k.startswith("_")}
            else:
                out["warn"] = "標題還沒填：只存了排版，表頭資料（info.md）要填標題後才會存"
        self.json(out)


def serve() -> None:
    url = f"http://127.0.0.1:{PORT}/"
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:  # already running (e.g. 網站工具.bat double-clicked twice): just open the page again
        print(f"網站工具已經在執行：{url}")
        webbrowser.open(url)
        return
    print(f"網站工具：{url}（在網頁按「關閉工具」或 Ctrl+C 結束）")
    threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        print("已結束網站工具")
