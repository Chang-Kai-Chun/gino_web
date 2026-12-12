"""Server side of the 網站工具 tabs beyond the layout editor (served by editor.py):

- 照片: read / write photo_name.md (titles, order, cover of the photography page)
- 更新網站: run `gino-web optimize` in the background and keep its output and [提醒]
- 發布: summarize the git changes, write a commit message, commit + push, and check the GitHub Pages deploy
"""

import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

from . import EXTS, MANIFEST, PHOTO_NAMES, PROJ2_CATEGORIES, ROOT, SRC_DIR, list_images, oriented_size

from PIL import Image

BACKUPS = ROOT / ".cache" / "editor-backups" / "photo_name"
CAT_HEADINGS = {
    "stages": "Stages　舞台", "events": "Events　活動", "sports": "Sports　運動",
    "portrait": "Portrait　人像", "daily": "Daily　生活", "projects": "Projects　專案",
}
CAT_LABEL = {k: v.split("　")[1] for k, v in CAT_HEADINGS.items()}
SECTIONS = {"cover": "封面", "land": "橫幅", "port": "直幅"}
TABLE_HEAD = ["| # | 檔名 | 標題 | 副標題 |", "|---|------|------|--------|"]


# ---------- 照片 (photo_name.md) ----------

_sizes: dict[tuple[str, float], tuple[int, int]] = {}


def photo_size(path: Path) -> tuple[int, int]:
    key = (str(path), path.stat().st_mtime)
    if key not in _sizes:
        with Image.open(path) as img:
            _sizes[key] = oriented_size(img)
    return _sizes[key]


def read_photo_names() -> tuple[list[str], dict[str, dict], list[str]]:
    """photo_name.md -> (lines before the first category, {cat: {heading, cover, land, port}}, lines of unknown sections).
    Unlike parse_photo_names (used by optimize), this keeps which table (封面/橫幅/直幅) a row is in."""
    head: list[str] = []
    tail: list[str] = []
    cats: dict[str, dict] = {}
    cat = sec = None
    in_tail = False
    for raw in PHOTO_NAMES.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("## "):
            name = line[3:].split()[0].lower() if line[3:].split() else ""
            name = {"project": "projects"}.get(name, name)
            if name in PROJ2_CATEGORIES:
                cat, sec, in_tail = name, None, False
                cats[cat] = {"heading": line[3:].strip(), "cover": [], "land": [], "port": []}
                continue
            if cats:
                cat, in_tail = None, True
        if in_tail:
            tail.append(raw)
        elif cat is None:
            head.append(raw)
        elif line.startswith("### "):
            t = line[4:]
            sec = "cover" if t.startswith("封面") else "port" if t.startswith("直幅") else "land"
        elif sec and line.startswith("|"):
            cells = [c.strip() for c in line.strip("|").split("|")]
            if len(cells) < 4 or not cells[0].isdigit():
                continue
            blank = lambda t: "" if t == "/" else t
            cats[cat][sec].append({"f": cells[1], "title": blank(cells[2]), "sub": blank(cells[3])})
    while head and not head[-1].strip():
        head.pop()
    return head, cats, tail


def photos_data() -> dict:
    _, cats, _ = read_photo_names()
    out = []
    for key in PROJ2_CATEGORIES:
        c = cats.get(key) or {"heading": CAT_HEADINGS[key], "cover": [], "land": [], "port": []}
        files = {p.stem: p for p in list_images(SRC_DIR / "proj2" / key)}
        def info(stem: str) -> dict:
            p = files.get(stem)
            if p is None:
                return {"file": None, "w": 0, "h": 0}
            try:
                w, h = photo_size(p)
            except OSError:
                w, h = 0, 0
            return {"file": p.name, "w": w, "h": h}
        listed = {r["f"] for s in SECTIONS for r in c[s]}
        rows = {s: [{**r, **info(r["f"])} for r in c[s]] for s in SECTIONS}
        unlisted = [{"f": stem, "title": "", "sub": "", **info(stem)} for stem in files if stem not in listed]
        out.append({"key": key, "label": CAT_LABEL[key], "heading": c["heading"], **rows, "unlisted": unlisted})
    return {"cats": out}


def clean_cell(v) -> str:
    v = re.sub(r"\s*\n\s*", " ", str(v or "")).strip()
    return v.replace("|", "｜")  # a half-width | would break the table (photo_name.md rule 6)


def save_photo_names(given: list[dict]) -> None:
    """Rewrite the category sections of photo_name.md from the 照片 tab; the text before them (rules) is kept."""
    head, cats, tail = read_photo_names()
    by_key = {c.get("key"): c for c in given if isinstance(c, dict)}
    lines = head + ["", ""]
    order = list(cats) + [k for k in PROJ2_CATEGORIES if k not in cats]  # keep the file's category order
    for key in order:
        old = cats.get(key)
        c = by_key.get(key)
        if c is None and old is None:
            continue
        if lines[-1]:
            lines.append("")
        lines += [f"## {(old or {}).get('heading') or CAT_HEADINGS[key]}", ""]
        for sec, name in SECTIONS.items():
            rows = c.get(sec, []) if c is not None else old[sec]
            rows = [r for r in rows if isinstance(r, dict) and clean_cell(r.get("f"))]
            if not rows and sec != "cover":
                continue
            lines += [f"### {name}", ""] + TABLE_HEAD
            lines += [f"| {i} | {clean_cell(r.get('f'))} | {clean_cell(r.get('title'))} | {clean_cell(r.get('sub'))} |"
                      for i, r in enumerate(rows, 1)]
            lines.append("")
    if tail:
        lines += [""] + tail
    text = "\n".join(lines).rstrip() + "\n"
    BACKUPS.mkdir(parents=True, exist_ok=True)
    if PHOTO_NAMES.exists():
        (BACKUPS / time.strftime("photo_name-%Y%m%d-%H%M%S.md")).write_bytes(PHOTO_NAMES.read_bytes())
        for old_b in sorted(BACKUPS.glob("photo_name-*.md"))[:-30]:
            old_b.unlink()
    tmp = PHOTO_NAMES.with_name(PHOTO_NAMES.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(PHOTO_NAMES)


# ---------- background jobs (optimize / publish) ----------

class Job:
    def __init__(self, name: str):
        self.name, self.lines, self.running = name, [], True
        self.ok, self.result, self.error = False, {}, ""
        self.started, self.finished = time.time(), 0.0

    def log(self, line: str) -> None:
        self.lines.append(line.rstrip("\r\n"))

    def view(self) -> dict:
        return {"name": self.name, "running": self.running, "ok": self.ok, "lines": self.lines[-2000:],
                "result": self.result, "error": self.error, "finished": self.finished}


JOBS: dict[str, Job] = {}
LAST_OPTIMIZE: dict = {}
_job_lock = threading.Lock()


def start_job(name: str, fn, *args) -> Job:
    with _job_lock:
        busy = next((j for j in JOBS.values() if j.running), None)
        if busy:
            raise RuntimeError(f"「{ {'optimize': '更新網站', 'publish': '發布'}.get(busy.name, busy.name) }」還在進行中，請等它完成")
        job = JOBS[name] = Job(name)

    def run():
        try:
            job.result = fn(job, *args) or {}
            job.ok = not job.result.get("failed")
        except Exception as e:  # shown in the page instead of killing the server
            job.error = str(e)
            job.log(f"錯誤：{e}")
        finally:
            job.running, job.finished = False, time.time()

    threading.Thread(target=run, daemon=True).start()
    return job


def stream(job: Job, cmd: list[str], env: dict | None = None) -> int:
    """Run cmd in ROOT, copying its output (stdout + stderr) into the job log line by line."""
    proc = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            env={**os.environ, **(env or {})}, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    for raw in proc.stdout:
        job.log(raw.decode("utf-8", errors="replace"))
    return proc.wait()


def run_optimize(job: Job) -> dict:
    code = "import sys, gino_web; sys.argv = ['gino-web', 'optimize']; gino_web.main()"
    rc = stream(job, [sys.executable, "-c", code], {"PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8"})
    reminders, seen = [], False
    for line in job.lines:
        if line.strip() == "[提醒]":
            seen = True
        elif seen and line.startswith(" - "):
            reminders.append(line[3:])
    LAST_OPTIMIZE.clear()
    LAST_OPTIMIZE.update({"time": time.strftime("%H:%M"), "reminders": reminders, "ok": rc == 0})
    return {"reminders": reminders, "failed": rc != 0}


def source_changes() -> dict:
    """Files under photos_original (and photo_name.md) changed after the last optimize: the site may be out of date."""
    if not MANIFEST.exists():
        return {"count": 1, "examples": ["（還沒有更新過網站）"]}
    since = MANIFEST.stat().st_mtime
    newer = []
    if PHOTO_NAMES.exists() and PHOTO_NAMES.stat().st_mtime > since:
        newer.append(PHOTO_NAMES.name)
    for p in SRC_DIR.rglob("*"):
        rel = p.relative_to(SRC_DIR)
        if any(part.startswith(".") for part in rel.parts) or p.name.endswith("-本地瀏覽用.md") or not p.is_file():
            continue
        if p.suffix.lower() not in EXTS | {".md", ".json", ".pdf"}:
            continue
        if p.stat().st_mtime > since:
            newer.append(rel.as_posix())
    return {"count": len(newer), "examples": newer[:6]}


# ---------- git ----------

GIT_ENV = {"GIT_TERMINAL_PROMPT": "0"}


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-c", "core.quotepath=off", *args], cwd=ROOT, capture_output=True,
                          env={**os.environ, **GIT_ENV}, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def git_out(*args: str) -> str:
    return git(*args).stdout.decode("utf-8", errors="replace")


def changed_files() -> list[dict]:
    raw = git("status", "--porcelain=v1", "-z", "--untracked-files=all").stdout.decode("utf-8", errors="replace")
    parts = raw.split("\0")
    files, i = [], 0
    names = {"?": "新增", "A": "新增", "M": "修改", "D": "刪除", "R": "改名", "C": "複製", "T": "修改", "U": "衝突"}
    while i < len(parts):
        e = parts[i]
        i += 1
        if len(e) < 4:
            continue
        xy, path = e[:2], e[3:]
        if "R" in xy or "C" in xy:
            i += 1  # the old name follows
        code = next((c for c in xy if c != " "), "M")
        files.append({"st": names.get(code, "修改"), "path": path})
    return files


def js_json(text: str | None):
    if not text:
        return None
    try:
        return json.loads(text[text.index("=") + 1:].strip().rstrip(";"))
    except (ValueError, IndexError):
        return None


def head_file(rel: str) -> str | None:
    r = git("show", f"HEAD:{rel}")
    return r.stdout.decode("utf-8", errors="replace") if r.returncode == 0 else None


def work_file(rel: str) -> str | None:
    p = ROOT / rel
    return p.read_text(encoding="utf-8") if p.exists() else None


def entry_changes(paths: list[str], manifest: str, section: str, prefix: str, label: str) -> list[str]:
    """Which journals / series were added, updated or removed, by title (for the commit message)."""
    new = {e["id"]: e for e in js_json(work_file(manifest)) or []}
    old = {e["id"]: e for e in js_json(head_file(manifest)) or []}
    ids = {i for i in set(new) | set(old) if new.get(i) != old.get(i)}
    pat = re.compile(rf"site/(?:data/{prefix}-([^/]+)\.js|images/{section}/([^/]+)/|images/{section}/(.+)-\d+\.webp|journal/files/([^/]+)\.pdf)")
    for p in paths:
        m = pat.match(p)
        if m:
            ids.add(next(g for g in m.groups() if g))
    out = {"新增": [], "更新": [], "移除": []}
    for i in sorted(ids):
        e = new.get(i) or old.get(i)
        if e is None:
            continue
        kind = "新增" if i in new and i not in old else "移除" if i not in new else "更新"
        out[kind].append(e.get("title") or i)
    return [f"{k}{label}：{'、'.join(v)}" for k, v in out.items() if v]


def summary(files: list[dict]) -> list[str]:
    paths = [f["path"] for f in files]
    lines = entry_changes(paths, "site/data/journal.js", "proj3", "journal", "札記")
    lines += entry_changes(paths, "site/data/series.js", "series", "series", "攝影專題")
    new_p, old_p = js_json(work_file("site/data/photos.js")) or {}, js_json(head_file("site/data/photos.js")) or {}
    cats = [k for k in PROJ2_CATEGORIES
            if (new_p.get("proj2") or {}).get(k) != (old_p.get("proj2") or {}).get(k)
            or any(p.startswith(f"site/images/proj2/{k}/") for p in paths)]
    if cats:
        lines.append("更新攝影作品：" + "、".join(CAT_LABEL[k] for k in cats))
    if new_p.get("proj1") != old_p.get("proj1") or any(p.startswith("site/images/proj1/") for p in paths):
        lines.append("更新首頁照片")
    if "site/data/projects.js" in paths:
        lines.append("更新專案影片")
    if any(p.startswith(("src/", ".github/")) or p in ("pyproject.toml", "uv.lock") or p.endswith(".bat") for p in paths):
        lines.append("更新網站工具")
    if any(re.match(r"site/(css/|js/|.*\.html$|photography/.*\.js$)", p) for p in paths):
        lines.append("更新網站版面")
    known = re.compile(r"(site/|src/|\.github/|pyproject\.toml|uv\.lock|.*\.bat$)")
    if any(not known.match(p) for p in paths):
        lines.append("更新其他檔案")
    return lines


def git_status() -> dict:
    files = changed_files()
    ahead = git_out("rev-list", "--count", "@{u}..HEAD").strip()
    lines = summary(files) if files else []
    return {
        "branch": git_out("rev-parse", "--abbrev-ref", "HEAD").strip(),
        "files": files,
        "summary": lines,
        "message": "；".join(lines) or "更新網站",
        "ahead": int(ahead) if ahead.isdigit() else 0,
    }


def run_publish(job: Job, message: str) -> dict:
    message = message.strip() or "更新網站"
    job.log("$ git add -A")
    if stream(job, ["git", "add", "-A"], GIT_ENV):
        return {"failed": True}
    committed = False
    if git("diff", "--cached", "--quiet").returncode == 1:
        job.log(f"$ git commit -m \"{message}\"")
        if stream(job, ["git", "commit", "-m", message], GIT_ENV):
            return {"failed": True}
        committed = True
    else:
        job.log("（沒有新的變更要 commit）")
    job.log("$ git push")
    if stream(job, ["git", "push"], GIT_ENV):
        job.log("push 失敗：檔案已經 commit 在這台電腦，網路或 GitHub 登入正常後再按一次「發布」即可")
        return {"failed": True, "committed": committed}
    sha = git_out("rev-parse", "HEAD").strip()
    job.log(f"完成：{sha[:7]} 已上傳到 GitHub，接著由 GitHub Pages 自動發布")
    return {"sha": sha, "committed": committed}


def repo() -> tuple[str, str] | None:
    url = git_out("remote", "get-url", "origin").strip()
    m = re.search(r"github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?$", url)
    return (m.group(1), m.group(2)) if m else None


def live_url() -> str:
    cname = ROOT / "site" / "CNAME"
    if cname.exists() and cname.read_text(encoding="utf-8").strip():
        return f"https://{cname.read_text(encoding='utf-8').strip()}/"
    r = repo()
    return f"https://{r[0].lower()}.github.io/{r[1]}/" if r else ""


def deploy_status(sha: str) -> dict:
    """Status of the GitHub Pages workflow run for this commit (public API, no login needed for a public repo)."""
    r = repo()
    if not r or not re.fullmatch(r"[0-9a-f]{7,40}", sha):
        return {"error": "找不到 GitHub repo"}
    url = f"https://api.github.com/repos/{r[0]}/{r[1]}/actions/runs?head_sha={sha}&per_page=10"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "site-tool", "Accept": "application/vnd.github+json"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            runs = json.loads(resp.read()).get("workflow_runs", [])
    except Exception as e:
        return {"error": f"查不到發布狀態（{e}）"}
    run = next((x for x in runs if x.get("path", "").endswith("pages.yml")), None) or (runs[0] if runs else None)
    if run is None:
        return {"status": "waiting"}
    return {"status": run.get("status"), "conclusion": run.get("conclusion"), "url": run.get("html_url"), "live": live_url()}
