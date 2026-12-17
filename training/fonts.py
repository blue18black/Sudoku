"""学習用フォントを集めて一覧(fonts_cache/manifest.json)を作る。

  - OS(Windows / macOS / Linux)に入っている、数字が読みやすいフォント(許可リスト方式)
  - Google Fonts(GitHub の google/fonts リポジトリ)から指定のファミリーをダウンロード
  - DejaVu フォント(GitHub のリリース)

フォント自体はリポジトリに含めない(fonts_cache/ は .gitignore 済み)。
フォントごとに 1〜9 を描いて、字形がない・すべて同じ形(記号フォントなど)のものは除外する。
ファミリー単位で一部を検証用に回し、学習に使わないフォントで精度を測れるようにする。

使い方:
  python fonts.py              # ダウンロードと一覧作成
  python fonts.py --offline    # ダウンロードせず、手元のフォントだけで一覧を作る
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import platform
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
CACHE = HERE / "fonts_cache"
MANIFEST = CACHE / "manifest.json"
USER_AGENT = "sudoku-training-font-fetch"

# Google Fonts のファミリー(google/fonts リポジトリのディレクトリ名)
GOOGLE_FAMILIES = [
    # サンセリフ
    "roboto", "robotocondensed", "opensans", "lato", "sourcesans3", "montserrat", "inter",
    "poppins", "oswald", "ptsans", "ubuntu", "notosans", "firasans", "nunito", "quicksand",
    "raleway", "worksans", "barlow", "archivo", "titilliumweb", "exo2", "josefinsans", "rubik",
    "karla", "cabin", "arimo", "kanit", "manrope", "dosis", "mulish", "heebo", "hind",
    "overpass", "publicsans", "dmsans", "oxygen", "signika", "asap", "catamaran", "saira",
    "anton", "bebasneue", "comfortaa", "varelaround", "ibmplexsans", "notosansdisplay",
    "chakrapetch", "lexend", "outfit", "sora", "urbanist", "figtree", "plusjakartasans",
    # セリフ
    "notoserif", "merriweather", "ptserif", "sourceserif4", "librebaskerville",
    "playfairdisplay", "lora", "crimsontext", "ebgaramond", "bitter", "zillaslab", "tinos",
    "robotoslab", "spectral", "cormorantgaramond", "alegreya", "vollkorn", "ibmplexserif",
    "domine", "cardo", "arvo", "oldstandardtt",
    # 等幅
    "robotomono", "ibmplexmono", "firamono", "inconsolata", "spacemono", "courierprime",
    "cousine", "jetbrainsmono", "sourcecodepro", "ptmono", "sharetechmono", "notosansmono",
    "overpassmono", "dmmono",
    # 日本語
    "kosugimaru", "kosugi", "mplus1p", "mplusrounded1c", "sawarabimincho", "sawarabigothic",
    "zenmarugothic", "zenkakugothicnew", "shipporimincho", "bizudpgothic", "bizudpmincho",
    "kleeone", "zenoldmincho", "dotgothic16",
    # 手書き風(自分で書き込んだ数字・手書き風アプリ向け)
    "patrickhand", "kalam", "caveat", "indieflower", "architectsdaughter", "gloriahallelujah",
    "shadowsintolight", "handlee", "neucha", "coveredbyyourgrace", "justanotherhand",
    "nothingyoucoulddo", "schoolbell", "comingsoon", "gaegu", "yomogi", "zeyada",
]

# OS に入っているフォントの許可リスト(ファイル名の小文字、TTC は先頭のフェイスを使う)
WINDOWS_FONTS = [
    "arial.ttf", "arialbd.ttf", "ariali.ttf", "arialn.ttf", "arialnb.ttf", "ariblk.ttf",
    "calibri.ttf", "calibrib.ttf", "calibril.ttf", "cambria.ttc", "cambriab.ttf",
    "candara.ttf", "candarab.ttf", "consola.ttf", "consolab.ttf", "constan.ttf", "constanb.ttf",
    "corbel.ttf", "corbelb.ttf", "cour.ttf", "courbd.ttf", "framd.ttf", "georgia.ttf",
    "georgiab.ttf", "impact.ttf", "lucon.ttf", "micross.ttf", "pala.ttf", "palab.ttf",
    "segoeui.ttf", "segoeuib.ttf", "segoeuil.ttf", "seguisb.ttf", "tahoma.ttf", "tahomabd.ttf",
    "times.ttf", "timesbd.ttf", "timesi.ttf", "trebuc.ttf", "trebucbd.ttf", "verdana.ttf",
    "verdanab.ttf", "bahnschrift.ttf", "biz-udgothicr.ttc", "biz-udgothicb.ttc",
    "biz-udminchom.ttc", "msgothic.ttc", "msmincho.ttc", "meiryo.ttc", "meiryob.ttc",
    "yugothr.ttc", "yugothm.ttc", "yugothb.ttc", "yugothl.ttc", "yumin.ttf", "yumindb.ttf",
    "yuminl.ttf", "uddigikyokashon-r.ttc", "uddigikyokashon-b.ttc", "notosansjp-vf.ttf",
    "notoserifjp-vf.ttf", "hgrgm.ttc", "hgrge.ttc", "hgrme.ttc", "hgrmb.ttc", "hgrsgu.ttc",
    "hgrkk.ttc", "hgrpre.ttc", "bookos.ttf", "bookosb.ttf", "century.ttf", "gara.ttf",
    "garabd.ttf", "rock.ttf", "rockb.ttf", "gothic.ttf", "gothicb.ttf", "frabk.ttf",
    "bkant.ttf", "baskvill.ttf", "bod_r.ttf", "bod_b.ttf", "lsans.ttf", "gil_____.ttf",
    "tcm_____.ttf", "erasmd.ttf", "brlnsr.ttf", "maian.ttf", "gadugi.ttf", "gadugib.ttf",
    "ebrima.ttf", "leelawui.ttf", "malgun.ttf", "malgunbd.ttf", "msyh.ttc", "simsun.ttc",
    "mingliub.ttc", "msjh.ttc", "sylfaen.ttf", "dubai-regular.ttf", "dubai-bold.ttf",
    "comic.ttf", "comicbd.ttf", "segoepr.ttf", "inkfree.ttf", "ocrb.ttf", "sitkavf.ttf",
    "centaur.ttf", "calist.ttf", "perb____.ttf", "per_____.ttf", "goudos.ttf", "lhandw.ttf",
    "schlbkb.ttf", "censcbk.ttf", "elephnt.ttf", "coopbl.ttf", "coprgtl.ttf", "agencyr.ttf",
]

MAC_FONT_DIRS = ["/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/Library/Fonts"]
LINUX_FONT_DIRS = ["/usr/share/fonts", "/usr/local/share/fonts"]
# macOS / Linux はファイル名にこれらを含むものを使う(小文字で比較)
UNIX_KEYWORDS = [
    "helvetica", "arial", "times", "georgia", "verdana", "courier", "menlo", "monaco",
    "avenir", "futura", "gillsans", "optima", "palatino", "hiragino", "osaka", "sfns",
    "sfpro", "dejavu", "liberation", "noto", "ubuntu", "droid", "takao", "ipa", "vl-gothic",
]

DEJAVU_ZIP = "https://github.com/dejavu-fonts/dejavu-fonts/releases/download/version_2_37/dejavu-fonts-ttf-2.37.zip"
DEJAVU_KEEP = {
    "DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSerif.ttf", "DejaVuSerif-Bold.ttf",
    "DejaVuSansMono.ttf", "DejaVuSansCondensed.ttf", "DejaVuSans-ExtraLight.ttf",
}

VAL_FRACTION = 0.12


def http_get(url: str, retries: int = 3) -> bytes:
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=60) as res:
                return res.read()
        except Exception as e:  # noqa: BLE001 - 再試行してから報告する
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"ダウンロードに失敗しました: {url} ({last})")


def pick_google_files(paths: list[str], family: str) -> list[str]:
    files = []
    for prefix in ("ofl", "apache", "ufl"):
        files = [p for p in paths if p.startswith(f"{prefix}/{family}/") and p.endswith(".ttf")]
        if files:
            break
    files = [p for p in files if "italic" not in p.lower()]
    if not files:
        return []
    variable = [p for p in files if "[" in p]
    if variable:
        return variable[:1]
    # 太さ違いの静的フォントは、標準・太字・もう1つ程度にしぼる
    def weight_rank(p: str) -> int:
        name = p.rsplit("/", 1)[-1].lower()
        for i, key in enumerate(["-regular", "-bold.", "-medium", "-light", "-black", "-semibold", "-thin"]):
            if key in name:
                return i
        return 10

    files.sort(key=weight_rank)
    return files[:3]


def download_google(cache: Path) -> None:
    tree_path = cache / "google_tree.json"
    if not tree_path.exists():
        print("Google Fonts のファイル一覧を取得しています…")
        data = http_get("https://api.github.com/repos/google/fonts/git/trees/main?recursive=1")
        tree_path.write_bytes(data)
    tree = json.loads(tree_path.read_text(encoding="utf-8"))
    paths = [t["path"] for t in tree["tree"] if t.get("type") == "blob"]
    out_dir = cache / "google"
    out_dir.mkdir(parents=True, exist_ok=True)
    missing = []
    for family in GOOGLE_FAMILIES:
        files = pick_google_files(paths, family)
        if not files:
            missing.append(family)
            continue
        for p in files:
            dest = out_dir / family / p.rsplit("/", 1)[-1]
            if dest.exists() and dest.stat().st_size > 0:
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            url = "https://raw.githubusercontent.com/google/fonts/main/" + urllib.request.quote(p)
            print(f"  ダウンロード: {p}")
            dest.write_bytes(http_get(url))
    if missing:
        print("見つからなかったファミリー(スキップ):", ", ".join(missing))


def download_dejavu(cache: Path) -> None:
    out_dir = cache / "dejavu"
    if out_dir.exists() and any(out_dir.glob("*.ttf")):
        return
    print("DejaVu フォントをダウンロードしています…")
    data = http_get(DEJAVU_ZIP)
    out_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            name = info.filename.rsplit("/", 1)[-1]
            if name in DEJAVU_KEEP:
                (out_dir / name).write_bytes(z.read(info))


def system_font_files() -> list[Path]:
    found: list[Path] = []
    system = platform.system()
    if system == "Windows":
        dirs = [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"]
        local = os.environ.get("LOCALAPPDATA")
        if local:
            dirs.append(Path(local) / "Microsoft/Windows/Fonts")
        allowed = set(WINDOWS_FONTS)
        for d in dirs:
            if d.is_dir():
                found += [p for p in d.iterdir() if p.name.lower() in allowed]
    else:
        roots = MAC_FONT_DIRS if system == "Darwin" else LINUX_FONT_DIRS
        for root in roots:
            for p in Path(root).rglob("*") if Path(root).is_dir() else []:
                low = p.name.lower()
                if p.suffix.lower() in (".ttf", ".otf", ".ttc") and any(k in low for k in UNIX_KEYWORDS):
                    if "italic" in low or "oblique" in low:
                        continue
                    found.append(p)
    return found


def render_digit(font: ImageFont.FreeTypeFont, ch: str) -> np.ndarray | None:
    img = Image.new("L", (96, 96), 0)
    draw = ImageDraw.Draw(img)
    try:
        draw.text((48, 48), ch, font=font, fill=255, anchor="mm")
    except Exception:  # noqa: BLE001 - 描けないフォントは除外する
        return None
    a = np.asarray(img)
    ys, xs = np.nonzero(a > 100)
    if len(ys) < 15:
        return None
    crop = a[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return np.asarray(Image.fromarray(crop).resize((16, 16), Image.BILINEAR), dtype=np.float32) / 255


def validate_font(path: Path, index: int = 0) -> dict | None:
    """1〜9 がそれぞれ別の形で描けるフォントだけを使う"""
    try:
        font = ImageFont.truetype(str(path), 64, index=index)
    except Exception:  # noqa: BLE001
        return None
    glyphs = []
    for ch in "123456789":
        g = render_digit(font, ch)
        if g is None:
            return None
        glyphs.append(g)
    for i in range(9):
        for j in range(i + 1, 9):
            if np.abs(glyphs[i] - glyphs[j]).mean() < 0.04:
                return None
    # 1〜9 の高さがそろっていない(古風な数字)フォントも使える。ただし極端なものは除外
    family, style = font.getname()
    axes = []
    try:
        for ax in font.get_variation_axes():
            name = ax.get("name")
            name = name.decode() if isinstance(name, bytes) else str(name)
            axes.append({"name": name, "min": ax["minimum"], "max": ax["maximum"], "default": ax["default"]})
    except Exception:  # noqa: BLE001 - 可変フォントでなければ例外になる
        axes = []
    return {"family": family, "style": style, "axes": axes}


def family_split(family: str) -> str:
    h = int(hashlib.sha1(family.lower().encode()).hexdigest()[:8], 16)
    return "val" if (h % 1000) / 1000 < VAL_FRACTION else "train"


def build_manifest(paths: list[tuple[Path, str]]) -> list[dict]:
    entries = []
    seen = set()
    for path, source in paths:
        info = validate_font(path)
        if info is None:
            print(f"  除外: {path.name}")
            continue
        key = (info["family"], info["style"])
        if key in seen:
            continue
        seen.add(key)
        entries.append(
            {
                "path": str(path),
                "index": 0,
                "source": source,
                "family": info["family"],
                "style": info["style"],
                "axes": info["axes"],
                "split": family_split(info["family"]),
            }
        )
    return entries


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--offline", action="store_true", help="ダウンロードしない")
    args = ap.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    if not args.offline:
        try:
            download_google(CACHE)
        except Exception as e:  # noqa: BLE001 - 手元のフォントだけで続ける
            print(f"Google Fonts の取得に失敗しました。手元のフォントだけで続けます: {e}")
        try:
            download_dejavu(CACHE)
        except Exception as e:  # noqa: BLE001
            print(f"DejaVu の取得に失敗しました: {e}")

    candidates: list[tuple[Path, str]] = [(p, "system") for p in sorted(system_font_files())]
    candidates += [(p, "google") for p in sorted((CACHE / "google").rglob("*.ttf"))]
    candidates += [(p, "dejavu") for p in sorted((CACHE / "dejavu").glob("*.ttf"))]
    print(f"候補 {len(candidates)} 個のフォントを確認しています…")
    entries = build_manifest(candidates)
    MANIFEST.write_text(json.dumps(entries, ensure_ascii=False, indent=1), encoding="utf-8")
    n_val = sum(e["split"] == "val" for e in entries)
    families = len({e["family"] for e in entries})
    print(f"使えるフォント: {len(entries)} 個({families} ファミリー、うち検証用 {n_val} 個)")
    print(f"一覧: {MANIFEST}")
    if len(entries) < 10:
        print("フォントが少なすぎます。--offline を外して再実行するか、フォントを追加してください。")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
