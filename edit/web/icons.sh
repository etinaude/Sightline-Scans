#!/usr/bin/env bash
# Draws the website's app icons (static/*.png) from static/favicon.svg, after changing it. Needs
# ImageMagick. The PNGs are committed, so a build doesn't need it.
set -euo pipefail
cd "$(dirname "$0")/static"
im=$(command -v magick || command -v convert) || {
	echo "icons.sh needs ImageMagick (magick or convert): sudo apt install imagemagick" >&2
	exit 1
}

draw() { # svg size out
	"$im" -background none -density 400 "$1" -resize "$2x$2" -depth 8 -strip "$3"
}

# Rounded corners where the icon is shown as it is (an install prompt, a desktop).
draw favicon.svg 192 icon-192.png
draw favicon.svg 512 icon-512.png

# Square to the edge where the phone cuts its own shape: Android's maskable icon and iOS's home
# screen icon, which mustn't be transparent. The picture stays inside the middle 80% either way.
square=$(mktemp --suffix=.svg)
trap 'rm -f "$square"' EXIT
sed 's/ rx="96"//' favicon.svg >"$square"
if cmp -s favicon.svg "$square"; then
	echo "icons.sh: favicon.svg's background has no rx=\"96\" any more: update the sed above" >&2
	exit 1
fi
draw "$square" 512 icon-maskable-512.png
draw "$square" 180 apple-touch-icon.png

# The picture a link to the site shows when shared (functions/_lib/preview.ts), and a scan's when
# it has none of its own: 1200 × 630, a JPEG, as every site that shows them takes.
"$im" -size 1200x630 xc:'#0d1014' \
	\( +size -background none -density 400 favicon.svg -resize 300x300 \) -geometry +110+165 -composite -density 72 \
	-font DejaVu-Sans-Bold -pointsize 76 -fill '#e6e9ee' -annotate +470+300 'Sightline Scans' \
	-font DejaVu-Sans -pointsize 38 -fill '#98a2b0' -annotate +474+372 '3D lidar scans of caves, buildings' \
	-annotate +474+422 'and places, to view and download' \
	-strip -quality 85 preview.jpg
