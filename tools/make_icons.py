"""
Athar's mark: the trace left behind.

A play triangle with a tapering streak behind it - the mark a thing makes as it
moves on. Two shapes only, so it survives 16 px: at that size the streak reads
as motion and the triangle still reads as play, which is what the extension is
about. Drawn at 8x and downsampled, so the small sizes keep clean edges.
"""
from PIL import Image, ImageDraw

INK = (20, 20, 20, 255)        # background
MARK = (229, 9, 20, 255)       # the one accent colour
EDGE = (58, 58, 58, 255)
TRAIL = (168, 8, 16, 255)

SS = 8  # supersample factor


def rounded(size, radius_frac=0.22):
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    r = int(size * radius_frac)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=INK)
    return im


def draw_mark(size):
    s = size * SS
    # Small sizes get a fatter mark: at 16 px the tile eats the design, so the
    # mark grows into it rather than shrinking with it.
    k = 1.0 if size >= 48 else 1.26

    def sx(v):
        return 0.5 + (v - 0.5) * k
    im = rounded(s)
    d = ImageDraw.Draw(im)

    # Geometry in fractions of the tile. Everything is deliberately fat: the
    # mark has to survive being 16 pixels wide.
    cy = s * 0.5
    # At 16 px the trail and the triangle merge into one blob, so the smallest
    # size drops the trail and keeps only the play mark, inset enough to leave a
    # ring of tile around it. A trail that reads as a smudge is worse than no
    # trail: the mark has to be recognisable before it is clever.
    if size > 16:
        streak_x0 = s * sx(0.12)
        streak_x1 = s * sx(0.47)
        thick = s * 0.125 * k
        d.polygon([
            (streak_x0, cy),
            (streak_x1, cy - thick),
            (streak_x1, cy + thick),
        ], fill=TRAIL)

    # The play triangle.
    if size <= 16:
        tx0, tx1, half = s * 0.34, s * 0.78, s * 0.21
    else:
        tx0, tx1, half = s * sx(0.38), s * sx(0.88), s * 0.245 * k
    d.polygon([(tx0, cy - half), (tx1, cy), (tx0, cy + half)], fill=MARK)

    return im.resize((size, size), Image.LANCZOS)


for px in (128, 48, 32, 16):
    draw_mark(px).save("icons/icon%d.png" % px)
    print("icons/icon%d.png" % px)
