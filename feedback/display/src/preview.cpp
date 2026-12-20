// Draws every screen, from status lines like rig.py's, into one picture:
// feedback/display/preview.png.
//   pio run -e preview -t exec
#include <stdio.h>
#include <stdlib.h>

#include "status.hpp"
#include "ui.hpp"

namespace {

struct Shot {
  const char* caption;
  const char* json;  // nullptr: nothing heard yet
  bool live;
  uint32_t ageMs, nowMs;
};

const Shot SHOTS[] = {
    {"power on", nullptr, false, 0, 700},
    {"ready",
     R"({"v":1,"state":"idle","mode":"record","t":754,"hold":0,"size":3210,"rate":0,"free":812345,"total":953869,"left":3240,"lidar":1,"temp":47.5,"n":1,"msg":"","warn":""})",
     true, 300, 0},
    {"ready, lidar unplugged",
     R"({"v":1,"state":"idle","mode":"record","t":0,"hold":0,"size":0,"rate":0,"free":812345,"total":953869,"left":3240,"lidar":0,"temp":44.0,"n":0,"msg":"","warn":""})",
     true, 300, 0},
    {"starting",
     R"({"v":1,"state":"starting","mode":"record","t":4,"hold":0,"size":0,"rate":0,"free":812345,"total":953869,"left":3240,"lidar":1,"temp":48.0,"n":0,"msg":"","warn":""})",
     true, 300, 400},
    {"hold still",
     R"({"v":1,"state":"rec","mode":"record","t":3,"hold":7,"size":14,"rate":4100,"free":812300,"total":953869,"left":3240,"lidar":1,"temp":49.0,"n":2,"msg":"","warn":""})",
     true, 300, 0},
    {"recording",
     R"({"v":1,"state":"rec","mode":"record","t":754,"hold":0,"size":3210,"rate":4170,"free":809100,"total":953869,"left":3230,"lidar":1,"temp":52.3,"n":2,"msg":"","warn":""})",
     true, 200, 0},
    {"recording, mapping",
     R"({"v":1,"state":"rec","mode":"slam","t":4523,"hold":0,"size":18842,"rate":4160,"free":790000,"total":953869,"left":3160,"lidar":1,"temp":71.0,"n":3,"msg":"","warn":""})",
     true, 700, 0},
    {"recording, warning",
     R"({"v":1,"state":"rec","mode":"record","t":1325,"hold":0,"size":5470,"rate":0,"free":806800,"total":953869,"left":3220,"lidar":0,"temp":53.0,"n":2,"msg":"","warn":"LiDAR unplugged"})",
     true, 200, 0},
    {"saving",
     R"({"v":1,"state":"stopping","mode":"record","t":1802,"hold":0,"size":7514,"rate":0,"free":804800,"total":953869,"left":3210,"lidar":1,"temp":50.0,"n":2,"msg":"","warn":""})",
     true, 300, 250},
    {"error",
     R"({"v":1,"state":"error","mode":"record","t":0,"hold":0,"size":0,"rate":0,"free":812345,"total":953869,"left":3240,"lidar":1,"temp":46.0,"n":0,"msg":"LiDAR not found","warn":""})",
     true, 300, 400},
    {"error, long",
     R"({"v":1,"state":"error","mode":"record","t":0,"hold":0,"size":0,"rate":0,"free":812345,"total":953869,"left":3240,"lidar":0,"temp":46.0,"n":0,"msg":"Software not installed","warn":""})",
     true, 300, 400},
    {"SSD nearly full",
     R"({"v":1,"state":"idle","mode":"record","t":2410,"hold":0,"size":10050,"rate":0,"free":7600,"total":953869,"left":22,"lidar":1,"temp":83.0,"n":4,"msg":"","warn":"SSD almost full"})",
     true, 300, 0},
    {"no signal", nullptr, false, 14000, 0},
    {"rig off",
     R"({"v":1,"state":"off"})", true, 300, 0},
};

constexpr int N = sizeof SHOTS / sizeof SHOTS[0], COLS = 5, SIDE = 240, PAD = 28, CAPTION = 30;
constexpr uint32_t PAGE = 0x15171Au, BEZEL = 0x3A3E45u, INK = 0xB8BEC6u;

}  // namespace

int main() {
  const int rows = (N + COLS - 1) / COLS;
  LGFX_Sprite sheet, screen;
  sheet.setColorDepth(24);
  screen.setColorDepth(16);  // as on the ESP32
  if (!sheet.createSprite(COLS * (SIDE + PAD) + PAD, rows * (SIDE + PAD + CAPTION) + PAD) ||
      !screen.createSprite(SIDE, SIDE)) {
    fprintf(stderr, "out of memory\n");
    return 1;
  }
  sheet.fillScreen(PAGE);

  Status last;
  for (int i = 0; i < N; ++i) {
    const Shot& shot = SHOTS[i];
    Status s = last;
    Link link;
    if (shot.json) {
      if (!parseStatus(shot.json, s)) {
        fprintf(stderr, "can't parse: %s\n", shot.json);
        return 1;
      }
      last = s;
      link.heard = true;
    }
    link.heard = link.heard || i > 0;
    link.live = shot.live;
    link.ageMs = shot.ageMs;
    drawScreen(screen, s, link, shot.nowMs);

    int x = PAD + (i % COLS) * (SIDE + PAD), y = PAD + (i / COLS) * (SIDE + PAD + CAPTION);
    screen.pushSprite(&sheet, x, y);
    // The panel is round: hide the corners, as the glass does.
    for (int row = 0; row < SIDE; ++row) {
      float dy = row + 0.5f - SIDE / 2.0f;
      int half = (int)(sqrtf(fmaxf(0, (SIDE / 2.0f) * (SIDE / 2.0f) - dy * dy)) + 0.5f);
      sheet.drawFastHLine(x, y + row, SIDE / 2 - half, PAGE);
      sheet.drawFastHLine(x + SIDE / 2 + half, y + row, SIDE / 2 - half, PAGE);
    }
    sheet.drawCircle(x + SIDE / 2, y + SIDE / 2, SIDE / 2 + 2, BEZEL);
    sheet.setFont(&fonts::DejaVu18);
    sheet.setTextColor(INK);
    sheet.setTextDatum(textdatum_t::middle_center);
    sheet.drawString(shot.caption, x + SIDE / 2, y + SIDE + CAPTION / 2 + 6);
  }

  size_t len = 0;
  void* png = sheet.createPng(&len, 0, 0, sheet.width(), sheet.height());
  const char* path = "feedback/display/preview.png";
  FILE* f = png ? fopen(path, "wb") : nullptr;
  if (!f || fwrite(png, 1, len, f) != len) {
    fprintf(stderr, "couldn't write %s\n", path);
    return 1;
  }
  fclose(f);
  free(png);
  printf("Wrote %s (%d screens)\n", path, N);
  return 0;
}
