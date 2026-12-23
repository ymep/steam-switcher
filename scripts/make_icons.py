"""Генерация иконок Steam Switcher (PNG/ICO) в стиле Cloudflare: оранжевый знак с белым облаком и стрелками обмена."""

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "src" / "renderer" / "assets"
BUILD = ROOT / "build"
ASSETS.mkdir(parents=True, exist_ok=True)
BUILD.mkdir(parents=True, exist_ok=True)

SS = 4  # supersampling
SIZE = 256
N = SIZE * SS

TOP = (255, 138, 50)
BOTTOM = (232, 84, 10)
ARROW = (240, 98, 16)


def s(v):
    return int(round(v * SS))


def build_master(padding=0, radius=54):
    """Рисует мастер-иконку 256x256 с supersampling."""
    # Градиентный фон
    bg = Image.new("RGB", (N, N), TOP)
    px = bg.load()
    for y in range(N):
        t = y / max(1, N - 1)
        # лёгкий диагональный сдвиг для живости градиента
        r = int(TOP[0] + (BOTTOM[0] - TOP[0]) * (t ** 0.9))
        g = int(TOP[1] + (BOTTOM[1] - TOP[1]) * (t ** 1.05))
        b = int(TOP[2] + (BOTTOM[2] - TOP[2]) * (t ** 1.1))
        for x in range(N):
            u = x / max(1, N - 1)
            shift = (u - 0.5) * 14 * (1 - abs(t - 0.5) * 2)
            px[x, y] = (max(0, min(255, int(r + shift))), max(0, min(255, int(g + shift * 0.5))), max(0, min(255, b)))
    bg = bg.convert("RGBA")

    # Маска скруглённого квадрата
    mask = Image.new("L", (N, N), 0)
    md = ImageDraw.Draw(mask)
    pad = s(padding)
    md.rounded_rectangle([pad, pad, N - pad - 1, N - pad - 1], radius=s(radius), fill=255)
    img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    img.paste(bg, (0, 0), mask)

    draw = ImageDraw.Draw(img)

    # Верхний блик
    highlight = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    hd = ImageDraw.Draw(highlight)
    hd.ellipse([s(-70), s(-150), s(330), s(120)], fill=(255, 255, 255, 26))
    highlight.putalpha(Image.composite(highlight.getchannel("A"), Image.new("L", (N, N), 0), mask))
    img = Image.alpha_composite(img, highlight)
    draw = ImageDraw.Draw(img)

    white = (255, 255, 255, 255)

    # Облако: объединение скруглённой базы и трёх кругов
    draw.rounded_rectangle([s(46), s(132), s(210), s(198)], radius=s(33), fill=white)
    draw.ellipse([s(50), s(94), s(134), s(178)], fill=white)
    draw.ellipse([s(88), s(56), s(206), s(174)], fill=white)
    draw.ellipse([s(154), s(106), s(230), s(182)], fill=white)
    # Выравниваем нижнюю кромку
    draw.rounded_rectangle([s(46), s(160), s(210), s(198)], radius=s(19), fill=white)

    # Стрелки обмена внутри облака (цвет фона)
    arrow = (*ARROW, 255)
    y1, y2 = 143, 171
    # верхняя стрелка вправо
    draw.rounded_rectangle([s(92), s(y1 - 6), s(156), s(y1 + 6)], radius=s(6), fill=arrow)
    draw.polygon([(s(150), s(y1 - 17)), (s(174), s(y1)), (s(150), s(y1 + 17))], fill=arrow)
    # нижняя стрелка влево
    draw.rounded_rectangle([s(100), s(y2 - 6), s(164), s(y2 + 6)], radius=s(6), fill=arrow)
    draw.polygon([(s(106), s(y2 - 17)), (s(82), s(y2)), (s(106), s(y2 + 17))], fill=arrow)

    return img


def resize(master, size):
    return master.resize((size, size), Image.LANCZOS)


def save_ico(master, path, sizes):
    frames = [resize(master, size) for size in sizes]
    largest = frames[-1]
    largest.save(path, format="ICO", sizes=[(size, size) for size in sizes])


def main():
    master = build_master(padding=5, radius=54)

    # Основные ассеты
    resize(master, 512).save(ASSETS / "icon.png")
    resize(master, 256).save(ASSETS / "icon-256.png")
    save_ico(master, ASSETS / "icon.ico", [16, 24, 32, 48, 64, 128, 256])
    resize(master, 32).save(ASSETS / "tray.png")

    # Для трея — чуть более контрастная версия без больших полей.
    tray_master = build_master(padding=2, radius=60)
    save_ico(tray_master, ASSETS / "tray.ico", [16, 20, 24, 32, 40, 48, 64, 256])
    resize(tray_master, 256).save(ASSETS / "tray-256.png")

    # Копии для electron-builder
    (BUILD / "icon.ico").write_bytes((ASSETS / "icon.ico").read_bytes())
    resize(master, 512).save(BUILD / "icon.png")
    (BUILD / "tray.ico").write_bytes((ASSETS / "tray.ico").read_bytes())

    print("Icons generated:")
    for path in sorted(ASSETS.glob("*.ico")) + sorted(ASSETS.glob("icon*.png")) + sorted(ASSETS.glob("tray*.png")):
        print(" ", path.relative_to(ROOT), path.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
