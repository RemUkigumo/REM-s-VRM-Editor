"""Draws the title font of REM's VRM Editor: heavy Art Nouveau capitals, all from code.
usage: python3 make_font.py OUT.woff2 [OUT.png]"""
import sys
import numpy as np
from scipy.interpolate import PchipInterpolator, CubicSpline
from shapely.geometry import Polygon, box
from shapely.affinity import rotate, scale, translate
from shapely.ops import unary_union

H = 1000          # height of the capitals
W = 196           # thickness of a stem at its waist
R = 13            # softness of the corners

def stem(x, y0=0, y1=H, w=W, flare=30, lean=0):
    t = np.linspace(0, 1, 40); half = w / 2 + flare * np.abs(2 * t - 1) ** 2.4
    y = y0 + (y1 - y0) * t; c = x + lean * (t - .5)
    return Polygon([*zip(c - half, y), *zip((c + half)[::-1], y[::-1])])

def stroke(points, widths):
    """A brush line through the points, with a width at each point."""
    p = np.array(points, float); d = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    s = np.linspace(0, d[-1], 90); f = CubicSpline(d, p); c = f(s); n = f(s, 1); n = np.c_[-n[:, 1], n[:, 0]] / np.hypot(*n.T)[:, None]
    w = PchipInterpolator(d, widths)(s)[:, None] / 2
    return Polygon(np.r_[c + n * w, (c - n * w)[::-1]]).buffer(0)

def egg(cx, cy, rx, ry, tilt=0, power=2.0):
    t = np.linspace(0, 2 * np.pi, 160, endpoint=False); c, s = np.cos(t), np.sin(t)
    e = Polygon(np.c_[rx * np.sign(c) * np.abs(c) ** (2 / power), ry * np.sign(s) * np.abs(s) ** (2 / power)])
    return translate(rotate(e, tilt, origin=(0, 0)), cx, cy)

def arm(x0, x1, tall=270, thin=92, top=False):
    """The foot of an L; upside down for the head of a T."""
    t = np.linspace(0, 1, 30); y = thin + (tall - thin) * t ** 2.6
    p = Polygon([(x0, 0), (x1, 0), *zip((x0 + (x1 - x0) * t)[::-1], y[::-1])])
    return scale(p, 1, -1, origin=(0, H / 2)) if top else p

def mid(x0, x1, y=400):
    return stroke([(x0, y), ((x0 + x1) / 2, y + 22), (x1, y + 62)], [84, 84, 190])

def bowl(x, y0, y1, reach, w=W):
    m = (y0 + y1) / 2
    return stroke([(x, y1 - 50), (x + reach * .5, y1 - 62), (x + reach - w / 2, m + (y1 - y0) * .06), (x + reach * .5, y0 + 60), (x, y0 + 56)], [92, 104, w + 8, 100, 84])

O = lambda cx=300, rx=300: egg(cx, H / 2, rx, H / 2 + 14, power=2.25).difference(egg(cx + 4, H / 2, rx * .40, H * .395, 9))

def glyphs():
    g = {}
    a, caps = 120, box(-100, 0, 1000, H)
    g['I'] = [stem(a)]
    g['L'] = [stem(a), arm(a, 510)]
    g['E'] = [stem(a), arm(a, 510), arm(a, 495, top=True), mid(a, 440)]
    g['F'] = [stem(a), arm(a, 510, top=True), mid(a, 440)]
    g['T'] = [stem(300), arm(300, 600, top=True), arm(300, 0, top=True)]
    g['H'] = [stem(a), stem(500), stroke([(a, 372), (310, 392), (500, 470)], [96, 80, 110])]
    g['N'] = [stem(a, w=150), stem(550, w=150), stroke([(20, 1060), (220, 700), (420, 300), (610, -60)], [170, 190, 200, 170]).intersection(box(45, 0, 625, H))]
    g['M'] = [stem(a, w=150), stem(690), stroke([(80, 1080), (250, 640), (420, 90)], [180, 190, 110]).intersection(box(45, 0, 700, H)), stroke([(735, 1080), (560, 620), (420, 90)], [160, 110, 100]).intersection(box(300, 0, 780, H))]
    g['A'] = [stroke([(84, -40), (112, 420), (215, 780), (370, 1060)], [150, 138, 128, 130]).intersection(caps), stroke([(270, 1060), (420, 770), (490, 400), (514, -40)], [150, 205, 200, 250]).intersection(caps), stroke([(110, 285), (300, 300), (490, 350)], [84, 78, 96])]
    g['V'] = [stroke([(100, 1040), (122, 600), (205, 220), (345, -60)], [246, 200, 205, 150]).intersection(caps), stroke([(522, 1040), (498, 580), (410, 220), (270, -60)], [150, 128, 128, 130]).intersection(caps)]
    g['W'] = [stroke([(100, 1040), (118, 600), (190, 220), (315, -60)], [240, 196, 196, 140]).intersection(caps), stroke([(442, 860), (430, 560), (370, 220), (245, -60)], [130, 110, 116, 124]).intersection(caps),
              stroke([(440, 860), (455, 560), (520, 220), (640, -60)], [150, 184, 192, 140]).intersection(caps), stroke([(802, 1040), (780, 580), (705, 220), (570, -60)], [150, 124, 124, 124]).intersection(caps)]
    g['U'] = [stroke([(a, 1050), (a - 4, 520), (150, 190), (310, 52), (470, 180), (510, 420)], [250, W, 190, 118, 104, 100]).intersection(box(-50, -14, 700, H)), stem(530, w=150)]
    g['Y'] = [stroke([(80, 1050), (125, 720), (310, 400)], [240, 200, 170]).intersection(caps), stroke([(548, 1050), (505, 740), (320, 400)], [150, 124, 130]).intersection(caps), stem(310, 0, 520, flare=26)]
    g['X'] = [stroke([(85, 1060), (210, 690), (370, 310), (512, -60)], [240, 200, 200, 244]).intersection(caps), stroke([(510, 1060), (400, 700), (195, 300), (72, -60)], [154, 116, 116, 160]).intersection(caps)]
    g['Z'] = [arm(60, 520), scale(arm(0, 460, top=True), -1, 1, origin=(230, 0)), stroke([(470, 1080), (300, 560), (110, -80)], [190, 196, 190]).intersection(box(50, 0, 470, H))]
    g['K'] = [stem(a), stroke([(520, 1050), (440, 740), (180, 470)], [170, 130, 84]).intersection(caps), stroke([(190, 560), (400, 480), (415, 170), (560, 62)], [90, 190, 186, 100])]
    g['P'] = [stem(a), bowl(a, 360, H, 440)]
    g['B'] = [stem(a), bowl(a, 500, H, 400), bowl(a, 0, 560, 450)]
    g['D'] = [stem(a), bowl(a, 0, H, 500, W + 12)]
    g['R'] = [stem(a), bowl(a, 430, H, 420), stroke([(170, 470), (380, 430), (412, 190), (570, 66)], [84, 184, 190, 96])]
    g['J'] = [stroke([(330, 1050), (330, 480), (285, 140), (130, 54), (50, 200)], [250, W, 170, 104, 150]).intersection(box(-60, -20, 600, H))]
    g['O'] = [O()]
    g['Q'] = [O(), stroke([(300, 250), (420, 90), (640, -70)], [90, 150, 80])]
    cut = Polygon([(330, 640), (800, 740), (800, 270), (330, 330)])
    g['C'] = [O().difference(cut)]
    g['G'] = [O().difference(Polygon([(330, 640), (800, 740), (800, 60), (420, 330)])), stem(500, 20, 440, flare=24)]
    g['S'] = [stroke([(500, 730), (440, 925), (260, 945), (112, 770), (255, 540), (425, 290), (300, 55), (110, 80), (62, 290)], [170, 118, 100, 196, 232, 208, 104, 118, 176])]
    g["'"] = [stroke([(100, H), (95, 860), (50, 720)], [190, 140, 40])]
    g['.'] = [egg(105, 95, 105, 105)]
    g['?'] = [stroke([(70, 730), (130, 920), (300, 945), (420, 760), (300, 540), (232, 330)], [170, 118, 104, 200, 150, 120]), egg(236, 105, 108, 108)]
    return {k: unary_union([p.buffer(0) for p in v]).buffer(-R).buffer(2 * R, 12).buffer(-R, 12).simplify(.7) for k, v in g.items()}

def font(shapes, out):
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    names = {' ': 'space', "'": 'quotesingle', '.': 'period', '?': 'question'}
    order, cmap, glyf, metrics = ['.notdef', 'space'], {32: 'space'}, {}, {'.notdef': (500, 0), 'space': (300, 0)}
    for n in order: glyf[n] = TTGlyphPen(None).glyph()
    for ch, s in shapes.items():
        name = names.get(ch, ch); order.append(name); cmap[ord(ch)] = name
        if ch.isalpha(): cmap[ord(ch.lower())] = name
        if ch == "'": cmap[0x2019] = name
        side = 14 if ch in 'AVWYTXOCGQ' else 30
        x0, _, x1, _ = s.bounds; s = translate(s, side - x0, 0); pen = TTGlyphPen(None)
        for poly in getattr(s, 'geoms', [s]):
            for ring, ccw in [(poly.exterior, False), *((r, True) for r in poly.interiors)]:
                pts = list(ring.coords)[:-1]
                if ring.is_ccw != ccw: pts = pts[::-1]
                pen.moveTo(tuple(map(round, pts[0])))
                for p in pts[1:]: pen.lineTo(tuple(map(round, p)))
                pen.closePath()
        glyf[name] = pen.glyph(); metrics[name] = (round(x1 - x0 + 2 * side), side)
    fb = FontBuilder(1400, isTTF=True); fb.setupGlyphOrder(order); fb.setupCharacterMap(cmap); fb.setupGlyf(glyf); fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=1130, descent=-270); fb.setupOS2(sTypoAscender=1130, sTypoDescender=-270, usWinAscent=1130, usWinDescent=270, sCapHeight=H)
    fb.setupNameTable({'familyName': 'Rem Nouveau', 'styleName': 'Regular'}); fb.setupPost(); fb.font.flavor = 'woff2'; fb.save(out)

if __name__ == '__main__':
    font(glyphs(), sys.argv[1])
