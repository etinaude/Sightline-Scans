"""Holder that puts the rig's round display (bare ESP32-2424S012) in a tripod's cold shoe.

    pip install cadquery && python display_mount.py     # rewrites the STEP files beside this script

Two printed parts: a body (the foot is on its right or its left) and a cover, held by four M2
screws. The board drops into the body screen first; the cover's two sprung tongues hold it there.

Axes, as you look at the back of the board: x right, y up, z towards you. z=0 is the front face,
which prints on the bed. Seen from the screen side, x runs the other way.
"""

from pathlib import Path

import cadquery as cq

# --- The board, from the maker's drawing (37 x 38.5 mm). ---
BOARD_R = 18.5
TAB = [(8.86, -15.0), (8.86, -16.3), (7.12, -20.0)]  # half of the tab at the USB end
STACK = 3.6  # glass face to the back of the circuit board; the tongues take up 3.2 to 4.0
VIEW_R = 16.2  # lit area
USB_X = 2.8
USB_TOP = 3.2  # heights above the back of the circuit board
MODULE_TOP = 2.4
BUTTONS = [(11.25, 9.6), (-12.1, 9.5)]  # BOOT, RST
SWITCH_H = 8.0  # its lever sticks out past the board's edge, at +x
UART_PLUG = (-11.7, -10.7)  # the 4-pin connector, facing the corner beside it

# --- The cold shoe: ISO 518 widths; SmallRig's slot looks deeper than ISO's 2.0 mm. ---
FOOT_W = 18.2  # in an 18.6 slot
NECK_W = 12.0  # in a 12.5 opening
WING_T = 1.8
SPRING_REACH = 2.75  # below the lips when relaxed: grips slots 2.0 to 2.6 deep
FOOT_LEN = 17.0  # in a shoe 16 to 19 long
STOP_T = 2.5  # rests against the ends of the lips, so the foot can't slide right through
STOP_W = 23.6
STANDOFF = 3.5  # housing to the underside of the lips, which are up to 1.5 thick

# --- The housing ---
GAP = 0.3  # around the board
HALF = 22.5
CORNER_R = 6.0
LIP_T = 1.6
DEPTH = 10.5
COVER_T = 2.0
SCREWS = [(-16.3, 16.3), (16.3, 16.3), (-12.5, -19.7), (12.5, -19.7)]
SCREW_PILOT = 1.7
SCREW_CLEAR = 2.4
PILOT_DEPTH = 8.3  # M2 x 6 to M2 x 10 all fit under the 2 mm cover
USB_SLOT_W = 14.0
PRELOAD = 0.6  # how far the board bends each tongue

BOARD_BACK = LIP_T + STACK


def box(x0, x1, y0, y1, z0, z1):
    return cq.Workplane("XY").box(x1 - x0, y1 - y0, z1 - z0, centered=False).translate((x0, y0, z0))


def cylinder(x, y, r, z0, z1):
    return cq.Workplane("XY", origin=(x, y, z0)).circle(r).extrude(z1 - z0)


def outline(height, z=0.0):
    plate = cq.Workplane("XY", origin=(0, 0, z)).rect(2 * HALF, 2 * HALF).extrude(height)
    return plate.edges("|Z").fillet(CORNER_R)


def board_shape(gap, z0, z1):
    """The board's outline grown by gap. The tab in its notch is what stops it turning."""
    right = [(x + gap, y) for x, y in TAB[:-1]] + [(TAB[-1][0] + gap, TAB[-1][1] - gap)]
    tab = cq.Workplane("XY", origin=(0, 0, z0)).polyline(
        right + [(-x, y) for x, y in reversed(right)]
    )
    return cylinder(0, 0, BOARD_R + gap, z0, z1).union(tab.close().extrude(z1 - z0))


def foot():
    """The T that slides into the shoe, on the housing's +x side.

    It prints standing up, so its profile is accurate and knocks don't pull its layers apart.
    """
    face = HALF + STANDOFF  # the side of the wings that bears on the lips
    top = STOP_T + FOOT_LEN
    wings = box(face, face + WING_T, -FOOT_W / 2, FOOT_W / 2, 0, top)
    wings = wings.faces(">Z").edges("|X or |Y").chamfer(0.7)
    neck = box(HALF - 1, face + 0.1, -NECK_W / 2, NECK_W / 2, 0, DEPTH)
    # Past the body, the neck stands clear of the cover's edge.
    neck = neck.union(box(HALF + 0.3, face + 0.1, -NECK_W / 2, NECK_W / 2, 0, top))
    stop = box(HALF - 1, face + 0.1, -STOP_W / 2, STOP_W / 2, 0, STOP_T)
    stop = stop.edges("|Z and >X").chamfer(0.8)

    # A tongue, rooted at +y, that presses on the floor of the slot: it takes up the rattle. It
    # runs the foot's whole length, down to the bed, so it prints without support.
    tongue_t, free_y, root_y = 1.0, -3.7, 4.2
    inner = face + WING_T - tongue_t
    slot = box(inner - 1.2, inner, free_y - 0.6, root_y, -1, top + 1).edges("|Z and >Y").fillet(0.5)
    slot = slot.union(box(inner - 1.2, face + WING_T + 1, free_y - 0.6, free_y, -1, top + 1))
    ridge = (
        cq.Workplane("XY")
        .polyline([
            (face + WING_T - 0.1, free_y),
            (face + SPRING_REACH, free_y + 0.3),
            (face + SPRING_REACH, free_y + 1.3),
            (face + WING_T - 0.1, free_y + 3.4),
        ])
        .close()
        .extrude(top)
    )
    # Slope the ridge's leading end, so the foot starts into the shoe without being squeezed.
    ramp = (
        cq.Workplane("XZ", origin=(0, 20, 0))
        .polyline([
            (face + WING_T, top + 0.1),
            (face + WING_T, top - 0.5),
            (face + SPRING_REACH + 0.1, top - 6),
            (face + SPRING_REACH + 0.1, top + 0.1),
        ])
        .close()
        .extrude(40)
    )
    # An M2 screw driven in here from the far end wedges the tongue out and locks the foot.
    lock = cylinder(inner - 0.6, free_y + 1.5, 0.9, top - 10, top + 1)
    return wings.union(neck).union(stop).cut(slot).union(ridge.cut(ramp)).cut(lock)


def body(foot_side):
    """foot_side: "right" or "left" of the screen, as you look at the screen."""
    shell = outline(DEPTH).faces("<Z").edges().chamfer(0.5)
    mount = foot() if foot_side == "left" else foot().mirror("YZ")
    shell = shell.union(mount)

    shell = shell.cut(board_shape(GAP, LIP_T, DEPTH + 1))
    window_r = VIEW_R + 0.4
    shell = shell.cut(cylinder(0, 0, window_r, -1, LIP_T + 1))
    bevel = cq.Workplane("XY").circle(window_r + 1.1).workplane(offset=1.1).circle(window_r).loft()
    shell = shell.cut(bevel)

    # Open to the back, so the socket drops in with the board and nothing needs bridging.
    half = USB_SLOT_W / 2
    shell = shell.cut(box(USB_X - half, USB_X + half, -HALF - 1, -18, LIP_T + 1.2, DEPTH + 1))
    shell = shell.cut(
        box(15, BOARD_R + 1.7, -SWITCH_H / 2, SWITCH_H / 2, BOARD_BACK - 1, DEPTH + 1)
    )
    uart = box(0, 25, -3.3, 3.3, BOARD_BACK - 0.6, DEPTH + 1)
    shell = shell.cut(uart.rotate((0, 0, 0), (0, 0, 1), -133).translate((*UART_PLUG, 0)))
    for x, y in SCREWS:
        shell = shell.cut(cylinder(x, y, SCREW_PILOT / 2, DEPTH - PILOT_DEPTH, DEPTH + 1))
    return shell


def cover():
    """Modelled in place; export() turns it over, outside face on the bed."""
    plate = outline(COVER_T, DEPTH).faces(">Z").edges().chamfer(0.5)
    half = USB_SLOT_W / 2
    plate = plate.cut(box(USB_X - half, USB_X + half, -HALF - 1, -20.3, DEPTH - 1, DEPTH + 3))
    for x, y in SCREWS:
        plate = plate.cut(cylinder(x, y, SCREW_CLEAR / 2, DEPTH - 1, DEPTH + 3))
    for x, y in BUTTONS:
        plate = plate.cut(cylinder(x, y, 1.6, DEPTH - 1, DEPTH + 3))

    # Two tongues, side by side: one rests on the ESP32 module's metal lid, one on the USB socket.
    # They are the tallest flat, sturdy things on the board, and leave its small parts alone.
    slits = [
        (6.6, 7.2, -21, -3),
        (0.0, 0.6, -21, 11.6),
        (-7.1, -6.5, -6, 11.6),
        (-7.1, 0.6, 11.0, 11.6),
    ]
    for x0, x1, y0, y1 in slits:
        plate = plate.cut(box(x0, x1, y0, y1, DEPTH - 1, DEPTH + 3))
    pads = [((-5.4, -1.0, 6.8, 10.8), MODULE_TOP), ((1.4, 5.8, -18.3, -14.3), USB_TOP)]
    for (x0, x1, y0, y1), top in pads:
        pad = box(x0, x1, y0, y1, BOARD_BACK + top - PRELOAD, DEPTH + 0.1)
        plate = plate.union(pad.faces("<Z").edges().chamfer(0.4))
    return plate


def fit_test():
    """The foot alone on a stub: a few minutes' print to check the fit in the shoe."""
    return foot().union(box(HALF - 3, HALF, -STOP_W / 2, STOP_W / 2, 0, STOP_T + FOOT_LEN))


def export(folder):
    parts = {
        "body_foot_right": body("right"),
        "body_foot_left": body("left"),
        "cover": cover().rotate((0, 0, 0), (1, 0, 0), 180).translate((0, 0, DEPTH + COVER_T)),
        "fit_test_foot": fit_test(),
    }
    for name, part in parts.items():
        cq.exporters.export(part, str(folder / f"{name}.step"))


if __name__ == "__main__":
    export(Path(__file__).parent)
