"""Render Aurum's original icon artwork. Requires Pillow."""
from pathlib import Path
from math import atan2, cos, hypot, pi, sin
from PIL import Image, ImageDraw

OUTPUT = Path("public")
(OUTPUT / "brand").mkdir(parents=True, exist_ok=True)
SIZE = 768
CENTER = SIZE / 2


def metal(variant):
    image = Image.new("RGB", (SIZE, SIZE))
    pixels = image.load()
    for y in range(SIZE):
        for x in range(SIZE):
            u, v = (x - CENTER) / CENTER, (y - CENTER) / CENTER
            r = hypot(u, v)
            a = atan2(v, u)
            background = 13 + int(max(0, 1 - hypot(u + .27, v + .33)) * 19)
            rgb = (background, background + 1, background + 3)
            if variant == "hallmark" and max(abs(u), abs(v)) < .58:
                r = max(abs(u), abs(v))
            if r <= .68 and variant != "hallmark":
                grain = (sin(r * 510) + sin(a * 147 + r * 88)) * .9
                tilt = cos(a + 2.05)
                if r > .647:
                    l = 118 + tilt * 41 + grain * 3
                elif r > .624:
                    l = 83 + tilt * 18
                elif r > .601:
                    l = 171 + tilt * 28
                elif r > .574:
                    l = 106 + tilt * 22
                else:
                    l = 155 - v * 31 - u * 7 + grain + 12 * cos(13 * v + 2 * u)
                if variant == "bearing" and r < .575:
                    rgb = (int(l * .25), int(l * .25), int(l * .255))
                else:
                    rgb = (int(l + 43), int(l + 22), int(l - 12))
            pixels[x, y] = tuple(max(0, min(255, c)) for c in rgb)
    return image


def path(draw, coords, color, width=8):
    draw.line([(round(CENTER + x * CENTER), round(CENTER + y * CENTER)) for x, y in coords],
              fill=color, width=width, joint="curve")


def emblem(variant):
    image = metal(variant)
    draw = ImageDraw.Draw(image)
    if variant == "meridian":
        # A rising oblique stroke and a shorter inset bar form a die-struck A.
        for shift, color in [(0.018, "#ead2a6"), (0, "#342919")]:
            for line in [
                [(-.30, .30), (-.045, -.33), (.030, -.33), (.30, .30)],
                [(-.18, .105), (.155, .105)],
                [(-.09, .34), (.09, .34)],
            ]:
                path(draw, [(x, y + shift) for x, y in line], color, 19 if line[0][1] != .34 else 4)
        for i in range(36):
            angle = i * 2 * pi / 36
            if i in [8, 9, 10, 26, 27, 28]:
                continue
            path(draw, [(cos(angle)*.527, sin(angle)*.527), (cos(angle)*.555, sin(angle)*.555)], "#745832", 3)
    elif variant == "hallmark":
        # Flat rectangular assay stamp, outlined and deliberately untextured.
        draw.rounded_rectangle((137, 184, 631, 584), radius=35, outline="#bfab84", width=8)
        draw.rounded_rectangle((154, 201, 614, 567), radius=25, outline="#655a4a", width=2)
        path(draw, [(-.42,.235),(-.25,-.24),(-.20,-.24),(-.02,.235)], "#eee3cf", 15)
        path(draw, [(-.36,.08),(-.10,.08)], "#eee3cf", 12)
        path(draw, [(.105,-.095),(.105,.154),(.151,.221),(.248,.221),(.352,.12),(.352,-.095)], "#eee3cf", 15)
        path(draw, [(.352,.12),(.352,.22),(.405,.22)], "#eee3cf", 15)
    else:
        # Four short cardinal marks and an intentionally asymmetric rising needle.
        for i in range(12):
            angle = i * 2 * pi / 12
            path(draw, [(cos(angle)*.47, sin(angle)*.47), (cos(angle)*.53, sin(angle)*.53)], "#c8ad77", 5)
        points = [(.26,-.35),(.08,.08),(-.26,.35),(-.08,-.085)]
        points = [(round(CENTER+x*CENTER), round(CENTER+y*CENTER)) for x,y in points]
        draw.polygon([points[0],points[1],points[2]], fill="#b99762")
        draw.polygon([points[0],points[2],points[3]], fill="#f1dfb7")
        draw.ellipse((374,374,394,394),fill="#28251f")
    return image


for candidate in ("meridian", "hallmark", "bearing"):
    art = emblem(candidate)
    art.resize((192,192), Image.Resampling.LANCZOS).save(OUTPUT / "brand" / f"{candidate}.png", optimize=True)
    if candidate == "meridian":
        for size in (180, 192, 512):
            art.resize((size,size), Image.Resampling.LANCZOS).save(OUTPUT / f"icon-{size}.png", optimize=True)
