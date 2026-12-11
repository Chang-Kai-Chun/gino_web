import json
import os
import re
import shutil
import sys
import zlib
from pathlib import Path

import pymupdf
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = ROOT / "photos_original"
OUT_DIR = ROOT / "site" / "images"
MANIFEST = ROOT / "site" / "data" / "photos.js"
PHOTO_NAMES = ROOT / "photo_name.md"  # source of truth: cover, order, title, subtitle
JOURNAL_OUT = ROOT / "site" / "journal" / "files"
JOURNAL_MANIFEST = ROOT / "site" / "data" / "journal.js"
SERIES_DIR = SRC_DIR / "proj2" / "series"  # 攝影專題: one folder = one series (info.md + pic/ + layout.json)
SERIES_MANIFEST = ROOT / "site" / "data" / "series.js"
ID_RE = re.compile(r"[a-z0-9][a-z0-9-]*")  # 代號 in info.md: the URL id, independent of the folder name

PROJ2_CATEGORIES = ["stages", "events", "sports", "portrait", "daily", "projects"]
SIZES = (800, 1600)  # long-edge px
COVER_SIZES = (800, 1600, 2400)  # covers are shown full-width, so they get an extra large size
QUALITY = 82
EXTS = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"}


def slug(stem: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")
    return s or f"p{zlib.crc32(stem.encode()):08x}"


def journal_id(folder: str) -> str:
    """URL id of a journal folder: its slug, plus a hash when non-ASCII chars were dropped (so names can't collide)."""
    base = re.sub(r"[^a-z0-9]+", "-", folder.lower()).strip("-")
    if not base or folder.isascii():
        return slug(folder)
    return f"{base}-{zlib.crc32(folder.encode()):08x}"


def list_images(folder: Path) -> list[Path]:
    return sorted(
        (p for p in folder.glob("*") if p.suffix.lower() in EXTS),
        key=lambda p: p.name.casefold(),
    )


def parse_photo_names(path: Path) -> dict[str, dict[str, list[tuple[str, str, str]]]]:
    """Read the tables in photo_name.md -> {category: {"cover": rows, "list": rows}}.

    A row is (檔名, 標題, 副標題). Layout: "## Stages　舞台" starts a category, "### 封面" /
    "### 橫幅" / "### 直幅" start a table, and each table row is "| # | 檔名 | 標題 | 副標題 |".
    """
    result: dict[str, dict[str, list[tuple[str, str, str]]]] = {}
    cat = sub = None
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("## "):
            name = line[3:].split()[0].lower()
            cat = {"project": "projects"}.get(name, name)  # tolerate the singular
            result[cat] = {"cover": [], "list": []}
            sub = None
        elif cat and line.startswith("### "):
            sub = "cover" if line[4:].startswith("封面") else "list"
        elif cat and sub and line.startswith("|"):
            cells = [c.strip() for c in line.strip("|").split("|")]
            if len(cells) < 4 or not cells[0].isdigit():
                continue  # header or separator row
            blank = lambda t: "" if t == "/" else t
            result[cat][sub].append((cells[1], blank(cells[2]), blank(cells[3])))
    return result


def oriented_size(img: Image.Image) -> tuple[int, int]:
    w, h = img.size
    if img.getexif().get(0x0112) in (5, 6, 7, 8):
        w, h = h, w
    return w, h


def convert(path: Path, out_dir: Path, name: str, sizes: tuple[int, ...] = SIZES) -> tuple[int, int]:
    """Write name-<size>.webp for each size unless up to date; return (w, h)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    targets = [out_dir / f"{name}-{s}.webp" for s in sizes]
    with Image.open(path) as img:
        size = oriented_size(img)
        if all(t.exists() and t.stat().st_mtime >= path.stat().st_mtime for t in targets):
            return size
        img = ImageOps.exif_transpose(img).convert("RGB")
        w, h = img.size
        for long_edge, target in zip(sizes, targets):
            scale = min(1.0, long_edge / max(w, h))
            resized = img.resize((round(w * scale), round(h * scale)), Image.LANCZOS)
            # exif is not passed to save(): GPS and other metadata are stripped
            resized.save(target, "WEBP", quality=QUALITY)
    return size


def prune(out_dir: Path, keep: set[str]) -> None:
    for f in out_dir.glob("*.webp"):
        if f.name.rsplit("-", 1)[0] not in keep:
            f.unlink()


def parse_info(path: Path) -> dict[str, str]:
    """Read a journal folder's info.md: front matter (`key: value` lines between `---`), plus the first image
    embedded in the body (`![[name]]` or `![](path)`) as info["_cover"]."""
    info: dict[str, str] = {}
    if not path.exists():
        return info
    lines = path.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0].strip() != "---":
        return info
    body_start = len(lines)
    for i, raw in enumerate(lines[1:], 1):
        if raw.strip() == "---":
            body_start = i + 1
            break
        key, sep, value = raw.partition(":")
        if sep:
            info[key.strip()] = value.strip()
    m = re.search(r"!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\(<?([^)>]+)>?\)", "\n".join(lines[body_start:]))
    if m:
        info["_cover"] = (m.group(1) or m.group(2)).strip()
    return info


def find_cover(vault: Path, folder: Path, ref: str) -> Path | None:
    """Resolve an Obsidian image reference: relative to the vault or the folder, else by file name (own folder first)."""
    for base in (vault, folder):
        if (base / ref).is_file():
            return base / ref
    name = Path(ref).name
    for base in (folder, vault):
        found = sorted(base.rglob(name))
        if found:
            return found[0]
    return None


def apply_cover(src: Path, name: str, section: str = "proj3") -> tuple[int, int]:
    """Make src the card cover (<section>/<name>-<size>.webp); always re-encoded so it replaces the default cover."""
    out = OUT_DIR / section
    for size in SIZES:
        (out / f"{name}-{size}.webp").unlink(missing_ok=True)
    return convert(src, out, name, SIZES)


def entry_id(info: dict[str, str], fallback: str, label: str, reminders: list[str]) -> str:
    """The URL id: info.md's 代號 (written once by the editor, so renaming the folder keeps the URL), else fallback."""
    given = info.get("代號", "")
    if given and ID_RE.fullmatch(given):
        return given
    if given:
        reminders.append(f"{label} 的代號「{given}」只能用小寫英文、數字和 -，暫時改用 {fallback}")
    return fallback


def date_key(e: dict) -> tuple[bool, str]:
    return (bool(e["date"]), e["date"])  # newest first when reversed; undated entries go last


def prune_dirs(section_dir: Path, used: set[str]) -> None:
    """Remove per-entry image folders whose entry no longer exists (generated output only)."""
    if section_dir.exists():
        for d in section_dir.iterdir():
            if d.is_dir() and d.name not in used:
                shutil.rmtree(d)


def build_pdf(src: Path, name: str, publish: bool) -> dict:
    """Render page 1 as the cover; if publish, also compress the PDF into site/journal/files/. Skip if up to date."""
    pdf_out = JOURNAL_OUT / f"{name}.pdf"
    cover_dir = OUT_DIR / "proj3"
    cover_targets = [cover_dir / f"{name}-{s}.webp" for s in SIZES]
    needed = [*cover_targets, *([pdf_out] if publish else [])]
    fresh = all(t.exists() and t.stat().st_mtime >= src.stat().st_mtime for t in needed)
    with pymupdf.open(src) as doc:
        pages = len(doc)
        if not fresh:
            cover_dir.mkdir(parents=True, exist_ok=True)
            page = doc[0]
            for width, target in zip(SIZES, cover_targets):
                zoom = width / page.rect.width
                pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom))
                Image.frombytes("RGB", (pix.width, pix.height), pix.samples).save(target, "WEBP", quality=QUALITY)
            if publish:
                JOURNAL_OUT.mkdir(parents=True, exist_ok=True)
                doc.rewrite_images(dpi_threshold=170, dpi_target=130, quality=72)
                doc.set_metadata({})
                doc.save(pdf_out, garbage=4, deflate=True)
    if not publish:
        return {"pages": pages}
    return {"pdf": f"journal/files/{name}.pdf", "pages": pages, "size_mb": round(pdf_out.stat().st_size / 1e6, 1)}


def inline_html(text: str) -> str:
    """Tiny inline-markdown -> HTML: **bold**, *italic*, [text](url)."""
    t = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    t = re.sub(r"\[([^\]]*)\]\((https?://[^)\s]+)\)", r'<a href="\2" target="_blank" rel="noopener">\1</a>', t)
    t = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", t)
    t = re.sub(r"\*(.+?)\*", r"<em>\1</em>", t)
    return t.replace("  \n", "<br>")


def parse_md_article(folder: Path) -> list[dict]:
    """<folder>/index.md -> blocks; image blocks hold {"src", "cap"} entries (consecutive image lines = one row)."""
    blocks: list[dict] = []
    for para in re.split(r"\n\s*\n", (folder / "index.md").read_text(encoding="utf-8").strip()):
        para = para.strip()
        lines = para.splitlines()
        shots = [re.fullmatch(r"!\[(.*?)\]\(img/([^)]+)\)", l.strip()) for l in lines]
        if all(shots):
            blocks.append({"t": "img", "imgs": [{"src": folder / "img" / m.group(2), "cap": m.group(1).strip()} for m in shots]})
        elif all(l.startswith("- ") for l in lines):
            blocks.append({"t": "ul", "items": [inline_html(l[2:]) for l in lines]})
        elif para.startswith("> "):
            blocks.append({"t": "h", "l": 2, "x": inline_html(para[2:])})
        else:
            blocks.append({"t": "p", "x": inline_html(para)})
    return blocks


LAYOUT = "layout.json"  # written by the layout editor (uv run gino-web editor)
FRAME_SLOTS = {"full": 1, "single": 1, "side": 1, "big2": 3, "grid": 4}  # "row" takes any number


def para_html(text: str) -> str:
    """Multi-paragraph text -> <p>…</p><p>…</p> (blank line = new paragraph, single newline = <br>)."""
    return "".join(f"<p>{inline_html(p.strip()).replace(chr(10), '<br>')}</p>" for p in re.split(r"\n\s*\n", text.strip()) if p.strip())


def parse_layout(folder: Path, reminders: list[str], label: str = "journal") -> list[dict]:
    """<folder>/layout.json (made by the layout editor) -> blocks. Photo paths are relative to the folder."""
    data = json.loads((folder / LAYOUT).read_text(encoding="utf-8"))
    blocks: list[dict] = []
    for b in data.get("blocks", []):
        t = b.get("t")
        c = {"c": 1} if b.get("align") == "center" else {}
        text = (b.get("text") or "").strip()
        if t == "h" and text:
            blocks.append({"t": "h", "l": b.get("l", 2), "x": inline_html(text), "raw": text, **c})
        elif t == "p" and text:
            for para in re.split(r"\n\s*\n", text):
                if para.strip():
                    blocks.append({"t": "p", "x": inline_html(para.strip()).replace("\n", "<br>"), "raw": para.strip(), **c})
        elif t == "ul" and text:
            items = [re.sub(r"^\s*-\s*", "", l) for l in text.splitlines() if l.strip()]
            blocks.append({"t": "ul", "items": [inline_html(i) for i in items], "raw": items})
        elif t == "hr":
            blocks.append({"t": "hr"})
        elif t == "img":
            frame = b.get("frame") or "row"
            imgs = list(b.get("imgs") or [])
            slots = FRAME_SLOTS.get(frame)
            if slots:
                imgs = (imgs + [None] * slots)[:slots]
            else:
                imgs = [im for im in imgs if im]
            out = []
            for im in imgs:
                if not im:
                    out.append(None)
                    continue
                src = folder / im["f"]
                if not src.exists():
                    reminders.append(f"{label}: {folder.name}/{LAYOUT} 的照片「{im['f']}」找不到")
                    out.append(None)
                    continue
                out.append({"src": src, "cap": "", **({"pos": im["pos"]} if im.get("pos") else {})})
            if not any(out):
                continue
            if None in out:
                if not slots:
                    out = [im for im in out if im]
                else:
                    reminders.append(f"{label}: {folder.name} 有照片框還有空格（{frame}）")
            block = {"t": "img", "frame": frame, "imgs": out, "cap": (b.get("cap") or "").strip()}
            if b.get("flip"):
                block["flip"] = 1
            if frame == "side":
                block["x"] = para_html(text)
                block["raw"] = text
            blocks.append(block)
    return blocks


def write_local_md(folder: Path, info: dict[str, str], blocks: list[dict]) -> None:
    """Write <folder>/<folder name>-本地瀏覽用.md: a plain Markdown copy of a layout.json journal / series, kept
    for reading on this computer (regenerated every run; not used by the website)."""
    lines = ["<!-- 此檔由 `uv run gino-web optimize` 從 layout.json（排版工具）自動產生，供本機留存閱讀，請勿手動編輯；要修改請用 `uv run gino-web editor` -->", ""]
    lines += [f"# {info.get('標題') or folder.name}", ""]
    meta = "｜".join(x for x in (info.get("日期"), info.get("地點"), info.get("簡介")) if x)
    if meta:
        lines += [f"> {meta}", ""]
    credits = ([f"模特兒：{info['模特兒']}"] if info.get("模特兒") else []) + split_list(info.get("合作者", ""))
    if credits:
        lines += ["  \n".join(credits), ""]
    lines += ["---", ""]
    for b in blocks:
        if b["t"] == "img":
            for im in b["imgs"]:
                if not im:
                    continue
                rel = Path(os.path.relpath(im["src"], folder)).as_posix()
                lines += [f"![](<{rel}>)" if " " in rel else f"![]({rel})", ""]
            if b.get("cap"):
                lines += [f"*{b['cap']}*", ""]
            if b.get("raw"):
                lines += [b["raw"], ""]
        elif b["t"] == "h":
            lines += ["#" * b["l"] + " " + b["raw"], ""]
        elif b["t"] == "ul":
            lines += [f"- {i}" for i in b["raw"]] + [""]
        elif b["t"] == "hr":
            lines += ["---", ""]
        else:
            lines += [b["raw"], ""]
    target = folder / f"{folder.name}-本地瀏覽用.md"
    text = "\n".join(lines)
    if not target.exists() or target.read_text(encoding="utf-8") != text:
        target.write_text(text, encoding="utf-8")


def build_article(blocks: list[dict], name: str, cover: str, reminders: list[str],
                  section: str = "proj3", prefix: str = "journal") -> dict:
    """Convert the article's photos to WebP (images/<section>/<name>/), write site/data/<prefix>-<name>.js,
    and copy the cover to images/<section>/<name>-<size>.webp; return {"images", "cover": {w, h}}."""
    out = OUT_DIR / section / name
    used: set[str] = set()
    first_image = None
    dims: dict[str, tuple[int, int]] = {}
    final: list[dict] = []
    for b in blocks:
        if b["t"] != "img":
            final.append({k: v for k, v in b.items() if k != "raw"})
            continue
        row = []
        for im in b["imgs"]:
            if im is None:  # empty slot of a fixed frame (big2 / grid)
                row.append(None)
                continue
            src = im["src"]
            if not src.exists():
                reminders.append(f"{prefix}: {name} 的照片「{src.name}」找不到")
                continue
            key = slug(src.stem)
            w, h = convert(src, out, key, SIZES)
            dims[key] = (w, h)
            used.add(key)
            first_image = first_image or key
            if cover and src.stem == Path(cover).stem:
                first_image = key
            entry = {"n": key, "w": w, "h": h}
            if im.get("cap"):
                entry["cap"] = im["cap"]
            if im.get("pos"):
                entry["pos"] = im["pos"]
            row.append(entry)
        if any(row):
            extra = {k: b[k] for k in ("frame", "flip", "cap", "x") if b.get(k)}
            final.append({"t": "img", "imgs": row, **extra})
    if out.exists():
        prune(out, used)
    data = JOURNAL_MANIFEST.parent / f"{prefix}-{name}.js"
    data.write_text("window.ARTICLE = " + json.dumps({"id": name, "blocks": final}, ensure_ascii=False) + ";\n", encoding="utf-8")
    # the card cover reuses the article image: copy up one level as <section>/<name>-<size>.webp
    for size in SIZES:
        if first_image:
            (OUT_DIR / section / f"{name}-{size}.webp").write_bytes((out / f"{first_image}-{size}.webp").read_bytes())
    w, h = dims.get(first_image, (3, 2))
    return {"images": sum(sum(1 for im in b["imgs"] if im) for b in final if b["t"] == "img"), "cover": {"w": w, "h": h}}


def cover_ref(info: dict[str, str]) -> str:
    """Cover image: an image embedded in info.md's body (older hand-written files) or the 封面 field (written by the editor)."""
    return info.get("_cover") or info.get("封面", "")


def optimize_journal() -> list[str]:
    """Build site/data/journal.js from photos_original/proj3/<札記>/ (one folder = one journal, described by its info.md)."""
    reminders: list[str] = []
    vault = SRC_DIR / "proj3"
    entries, used = [], set()
    for path in sorted(p for p in vault.glob("*") if p.is_dir() and not p.name.startswith(".")):
        folder = path.name
        info = parse_info(path / "info.md")
        if not info:
            reminders.append(f"journal: {folder} 在 photos_original/proj3 但沒有 info.md 說明（不會放上網站）")
            continue
        title, date, summary = info.get("標題") or folder, info.get("日期", ""), info.get("簡介", "")
        link, cover = info.get("連結", ""), cover_ref(info)
        name = entry_id(info, journal_id(folder), f"journal: {folder}", reminders)
        if name in used:
            reminders.append(f"journal: {folder} 的代號「{name}」跟別篇重複（複製資料夾時會發生），請刪掉這篇 info.md 的「代號」那行再用排版工具存檔一次")
            continue
        cover_src = None
        if cover:
            cover_src = find_cover(vault, path, cover)
            if cover_src is None:
                reminders.append(f"journal: {folder}/info.md 的封面圖「{cover}」找不到")
        canvases = sorted(path.glob("*.canvas"))
        has_layout = (path / LAYOUT).exists()
        if canvases:
            reminders.append(
                f"journal: {folder} 有 canvas（{canvases[0].name}），canvas 已不再使用"
                + ("，可以刪除" if has_layout else "；請改用 `uv run gino-web editor` 排版")
            )
        if has_layout or (path / "index.md").exists():
            if has_layout:
                blocks = parse_layout(path, reminders)
                write_local_md(path, info, blocks)
            else:
                blocks = parse_md_article(path)
            used.add(name)
            built = build_article(blocks, name, cover, reminders)
            if cover_src:
                apply_cover(cover_src, name)
            entries.append({"id": name, "type": "article", "title": title, "date": date, "summary": summary, "link": link})
            print(f"journal: {folder} -> {name} (article, {built['images']} images)")
            continue
        pdfs = sorted(path.glob("*.pdf"))
        if len(pdfs) != 1:
            reminders.append(f"journal: 「{folder}」需要 layout.json（排版工具）、index.md 或剛好一份 PDF（目前 PDF {len(pdfs)} 份），暫不處理")
            continue
        used.add(name)
        built = build_pdf(pdfs[0], name, publish=not link)
        if cover_src:
            apply_cover(cover_src, name)
        entries.append({"id": name, "type": "pdf", "title": title, "date": date, "summary": summary, "link": link, **built})
        print(f"journal: {folder} -> {name} ({built['pages']} pages{', link' if link else ''})")
    entries.sort(key=date_key, reverse=True)  # newest first
    for f in JOURNAL_OUT.glob("*.pdf"):
        if f.stem not in {e["id"] for e in entries if not e["link"]}:
            f.unlink()
    if (OUT_DIR / "proj3").exists():
        prune(OUT_DIR / "proj3", used)
        prune_dirs(OUT_DIR / "proj3", used)
    for f in JOURNAL_MANIFEST.parent.glob("journal-*.js"):
        if f.stem.removeprefix("journal-") not in used:
            f.unlink()
    JOURNAL_MANIFEST.write_text(
        "window.JOURNAL = " + json.dumps(entries, ensure_ascii=False, indent=2) + ";\n", encoding="utf-8"
    )
    print(f"wrote {JOURNAL_MANIFEST.relative_to(ROOT)}")
    return reminders


def split_list(text: str) -> list[str]:
    """合作者 is stored on one line, separated by ；（the editor shows one person per line)."""
    return [x.strip() for x in re.split(r"[；;\n]", text) if x.strip()]


def optimize_series() -> list[str]:
    """Build site/data/series.js from photos_original/proj2/series/<專題>/ (info.md + pic/ + layout.json, made with the editor)."""
    reminders: list[str] = []
    entries, used = [], set()
    folders = sorted(p for p in SERIES_DIR.glob("*") if p.is_dir() and not p.name.startswith(".")) if SERIES_DIR.exists() else []
    for path in folders:
        folder = path.name
        info = parse_info(path / "info.md")
        if not info.get("標題"):
            reminders.append(f"series: {folder} 還沒有標題（請用排版工具填寫並存檔），不會放上網站")
            continue
        if not (path / LAYOUT).exists():
            reminders.append(f"series: {folder} 還沒有排版（layout.json），不會放上網站")
            continue
        name = entry_id(info, f"s{zlib.crc32(folder.encode()):08x}", f"series: {folder}", reminders)
        if name in used:
            reminders.append(f"series: {folder} 的代號「{name}」跟別篇重複（複製資料夾時會發生），請刪掉這篇 info.md 的「代號」那行再用排版工具存檔一次")
            continue
        blocks = parse_layout(path, reminders, "series")
        write_local_md(path, info, blocks)
        if not any(b["t"] == "img" for b in blocks):
            reminders.append(f"series: {folder} 的排版裡還沒有照片，不會放上網站")
            continue
        used.add(name)
        cover = cover_ref(info)
        built = build_article(blocks, name, cover, reminders, section="series", prefix="series")
        cover_src = None
        if cover:
            cover_src = find_cover(path, path, cover)
            if cover_src is None:
                reminders.append(f"series: {folder} 的封面圖「{cover}」找不到，先用第一張照片")
            else:
                w, h = apply_cover(cover_src, name, "series")
                built["cover"] = {"w": w, "h": h}
        placed = {im["src"].resolve() for b in blocks if b["t"] == "img" for im in b["imgs"] if im}
        if cover_src:
            placed.add(cover_src.resolve())  # a cover used only on the card is fine
        unused = [p for p in (path / "pic").rglob("*") if p.suffix.lower() in EXTS and p.resolve() not in placed] if (path / "pic").is_dir() else []
        if unused:
            reminders.append(f"series: {folder} 的 pic/ 有 {len(unused)} 張照片還沒排進去（{'、'.join(p.name for p in unused[:5])}{'…' if len(unused) > 5 else ''}）")
        entries.append({
            "id": name, "title": info["標題"], "date": info.get("日期", ""), "place": info.get("地點", ""),
            "summary": info.get("簡介", ""), "model": info.get("模特兒", ""), "credits": split_list(info.get("合作者", "")),
            "cover": built["cover"], "images": built["images"],
        })
        print(f"series: {folder} -> {name} ({built['images']} images)")
    entries.sort(key=date_key, reverse=True)
    section = OUT_DIR / "series"
    if section.exists():
        prune(section, used)
        prune_dirs(section, used)
    for f in SERIES_MANIFEST.parent.glob("series-*.js"):
        if f.stem.removeprefix("series-") not in used:
            f.unlink()
    SERIES_MANIFEST.write_text("window.SERIES = " + json.dumps(entries, ensure_ascii=False, indent=2) + ";\n", encoding="utf-8")
    print(f"wrote {SERIES_MANIFEST.relative_to(ROOT)}")
    return reminders


def optimize() -> None:
    """Resize originals to WebP and write site/data/photos.js."""
    names = parse_photo_names(PHOTO_NAMES)
    manifest: dict = {"proj1": [], "proj2": {}}
    reminders: list[str] = []

    out1 = OUT_DIR / "proj1"
    used: set[str] = set()
    for path in list_images(SRC_DIR / "proj1"):
        name = slug(path.stem)
        w, h = convert(path, out1, name)
        used.add(name)
        manifest["proj1"].append({"name": name, "w": w, "h": h})
        print(f"proj1: {path.name} -> {name}")
    if out1.exists():
        prune(out1, used)

    for cat in PROJ2_CATEGORIES:
        out = OUT_DIR / "proj2" / cat
        files = {p.stem: p for p in list_images(SRC_DIR / "proj2" / cat)}
        entries = [(e, True) for e in names.get(cat, {}).get("cover", [])] + [
            (e, False) for e in names.get(cat, {}).get("list", [])
        ]
        items, used, listed = [], set(), set()
        for entry, is_cover in entries:
            stem, title, subtitle = entry
            path = files.get(stem)
            if path is None:
                reminders.append(f"{cat}: photo_name.md 的「{stem}」找不到對應的照片檔")
                continue
            name = slug(path.stem)
            while name in used:
                name += "x"
            w, h = convert(path, out, name, COVER_SIZES if is_cover else SIZES)
            used.add(name)
            listed.add(path.stem)
            items.append(
                {"name": name, "w": w, "h": h, "title": title, "subtitle": subtitle, "cover": is_cover}
            )
        for stem, path in files.items():
            if stem not in listed:
                reminders.append(f"{cat}: {path.name} 在 photos_original 但 photo_name.md 沒有說明（不會放上網站）")
        verticals = [i for i in items if not i["cover"] and i["w"] < i["h"]]
        if verticals and len(verticals) % 2 == 0:
            reminders.append(f"{cat}: 直幅有 {len(verticals)} 張（偶數），第一張無法剛好在正中間")
        if out.exists():
            prune(out, used)
        manifest["proj2"][cat] = items
        print(f"{cat}: {len(items)} photos, {sum(i['cover'] for i in items)} cover")

    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    reminders += optimize_series()
    reminders += optimize_journal()
    MANIFEST.write_text(
        "window.PHOTOS = " + json.dumps(manifest, ensure_ascii=False, indent=2) + ";\n",
        encoding="utf-8",
    )
    print(f"wrote {MANIFEST.relative_to(ROOT)}")
    if reminders:
        print("\n[提醒]")
        for r in reminders:
            print(" -", r)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    cmd = sys.argv[1] if len(sys.argv) > 1 else "optimize"
    if cmd == "optimize":
        optimize()
    elif cmd == "editor":
        from .editor import serve

        serve()
    else:
        sys.exit(f"unknown command: {cmd} (available: optimize, editor)")
