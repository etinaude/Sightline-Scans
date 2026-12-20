// The round screen. Every state keeps the same rows so the eye knows where to look:
//
//   ring      the state at a glance: red ticking seconds while recording, teal ready,
//             a spinner while busy, pulsing red on an error
//   label     the state's name
//   hero      the one thing that matters most now (the timer, the countdown, the problem)
//   sub, note what goes with it, and any warning in amber
//   footer    SSD space and time left, the lidar's link and the SBC's temperature
//
// Colours are uint32_t on purpose: LovyanGFX reads uint32_t as RGB888 but int as RGB565.
#include "ui.hpp"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include <initializer_list>

namespace {

constexpr int CX = 120, CY = 120;
constexpr int RING_OUT = 119, RING_IN = 113;
constexpr int Y_LABEL = 44, Y_HERO = 92, Y_SUB = 132, Y_NOTE = 154, Y_RULE = 167, Y_SSD = 189,
              Y_INFO = 210;  // centre lines; the footer's are baselines
constexpr uint32_t HOLD_S = 10;  // rig.py's HOLD: how long the countdown runs

constexpr uint32_t BLACK = 0x000000u, WHITE = 0xF2F2F2u, GREY = 0x8A9099u, FAINT = 0x2A2E35u,
                   TEAL = 0x3FB6A8u, RED = 0xFF3B30u, AMBER = 0xFFB020u, BLUE = 0x5AC8FAu,
                   GREEN = 0x34C759u;

const lgfx::IFont* const SMALL = &fonts::DejaVu12;
const lgfx::IFont* const BODY = &fonts::DejaVu18;
const lgfx::IFont* const LARGE = &fonts::DejaVu24;
const lgfx::IFont* const BIG = &fonts::DejaVu40;
const lgfx::IFont* const HUGE_ = &fonts::DejaVu56;
const lgfx::IFont* const LABEL = &fonts::FreeSansBold9pt7b;

uint32_t dim(uint32_t rgb, float k) {
  auto ch = [&](int shift) { return (uint32_t)(((rgb >> shift) & 0xFF) * k) << shift; };
  return ch(16) | ch(8) | ch(0);
}

void text(LGFX_Sprite& c, const char* s, int y, const lgfx::IFont* f, uint32_t col,
          int x = CX) {
  c.setFont(f);
  c.setTextColor(col);
  c.setTextDatum(textdatum_t::middle_center);
  c.drawString(s, x, y);
}

// The state's name, letter-spaced, with an optional dot before it.
void label(LGFX_Sprite& c, const char* s, uint32_t col, bool dot = false, bool dotLit = true) {
  constexpr int GAP = 2, DOT_R = 4, DOT_W = 2 * DOT_R + 7;
  c.setFont(LABEL);
  c.setTextColor(col);
  c.setTextDatum(textdatum_t::middle_left);
  char ch[2] = {0, 0};
  int w = dot ? DOT_W : 0;
  for (const char* p = s; *p; ++p) ch[0] = *p, w += c.textWidth(ch) + GAP;
  int x = CX - (w - GAP) / 2;
  if (dot) {
    c.fillSmoothCircle(x + DOT_R, Y_LABEL, DOT_R, dotLit ? col : dim(col, 0.25f));
    x += DOT_W;
  }
  for (const char* p = s; *p; ++p) {
    ch[0] = *p;
    c.drawString(ch, x, Y_LABEL);
    x += c.textWidth(ch) + GAP;
  }
}

// A line of mixed pieces sharing one baseline, centred: text, dots and a degree sign.
struct Piece {
  enum Kind { Text, Dot, Degree } kind;
  const char* s;
  const lgfx::IFont* font;
  uint32_t col;
  int r;          // a dot's radius
  int after = -1; // space after it; -1: the line's
};
Piece txt(const char* s, const lgfx::IFont* f, uint32_t col, int after = -1) {
  return {Piece::Text, s, f, col, 0, after};
}
Piece dot(uint32_t col, int r) { return {Piece::Dot, nullptr, nullptr, col, r}; }
Piece degree(uint32_t col) { return {Piece::Degree, nullptr, nullptr, col, 2, 1}; }

void line(LGFX_Sprite& c, int baseline, std::initializer_list<Piece> pieces, int gap = 4,
          int lift = 5) {
  auto width = [&](const Piece& p) {
    if (p.kind != Piece::Text) return 2 * p.r + 1;
    c.setFont(p.font);
    return (int)c.textWidth(p.s);
  };
  auto space = [&](const Piece& p) { return p.after < 0 ? gap : p.after; };
  int w = 0;
  for (const auto& p : pieces) w += width(p) + space(p);
  w -= space(*(pieces.end() - 1));
  int x = CX - w / 2;
  c.setTextDatum(textdatum_t::baseline_left);
  for (const auto& p : pieces) {
    if (p.kind == Piece::Text) {
      c.setFont(p.font);
      c.setTextColor(p.col);
      c.drawString(p.s, x, baseline);
    } else if (p.kind == Piece::Dot) {
      c.fillSmoothCircle(x + p.r, baseline - lift, p.r, p.col);
    } else {
      c.drawCircle(x + p.r, baseline - 9, p.r, p.col);
    }
    x += width(p) + space(p);
  }
}

// Up to two lines, split at the space nearest the middle if it's too wide for `maxW`.
int wrap(LGFX_Sprite& c, const char* s, const lgfx::IFont* f, int maxW, char out[2][40]) {
  c.setFont(f);
  snprintf(out[0], sizeof out[0], "%s", s);
  out[1][0] = '\0';
  if (c.textWidth(s) <= maxW) return 1;
  int len = strlen(s), best = -1;
  for (int i = 0; i < len; ++i)
    if (s[i] == ' ' && (best < 0 || abs(i - len / 2) < abs(best - len / 2))) best = i;
  if (best < 0) return 1;
  snprintf(out[0], sizeof out[0], "%.*s", best, s);
  snprintf(out[1], sizeof out[1], "%s", s + best + 1);
  return 2;
}

// Writes the number into buf and returns its unit.
const char* size(char* buf, size_t n, uint32_t mb) {
  if (mb < 1000) return snprintf(buf, n, "%u", (unsigned)mb), "MB";
  if (mb < 10000) return snprintf(buf, n, "%.2f", mb / 1e3), "GB";
  if (mb < 100000) return snprintf(buf, n, "%.1f", mb / 1e3), "GB";
  if (mb < 1000000) return snprintf(buf, n, "%u", (unsigned)(mb / 1000)), "GB";
  return snprintf(buf, n, "%.1f", mb / 1e6), "TB";
}

void clock(char* buf, size_t n, uint32_t s) {
  if (s >= 3600)
    snprintf(buf, n, "%u:%02u:%02u", (unsigned)(s / 3600), (unsigned)(s / 60 % 60),
             (unsigned)(s % 60));
  else
    snprintf(buf, n, "%u:%02u", (unsigned)(s / 60), (unsigned)(s % 60));
}

// Number and unit in two sizes, centred together.
void quantity(LGFX_Sprite& c, int y, const char* num, const char* unit, const lgfx::IFont* nf,
              const lgfx::IFont* uf, uint32_t col) {
  c.setFont(nf);
  int nw = c.textWidth(num), baseline = y + c.fontHeight() * 3 / 10;
  c.setFont(uf);
  int uw = c.textWidth(unit), gap = 5, x = CX - (nw + gap + uw) / 2;
  c.setTextDatum(textdatum_t::baseline_left);
  c.setFont(nf);
  c.setTextColor(col);
  c.drawString(num, x, baseline);
  c.setFont(uf);
  c.setTextColor(GREY);
  c.drawString(unit, x + nw + gap, baseline);
}

// LovyanGFX's angles: degrees clockwise from 3 o'clock, so the top is -90.
void arc(LGFX_Sprite& c, float from, float sweep, uint32_t col, int rin = RING_IN,
         int rout = RING_OUT) {
  if (sweep <= 0) return;
  if (sweep >= 359.5f) {
    c.fillArc(CX, CY, rin, rout, 0, 360, col);
    return;
  }
  c.fillArc(CX, CY, rin, rout, from, from + sweep, col);
  float mid = (rin + rout) / 2.0f;
  int cap = (rout - rin) / 2;
  for (float a : {from, from + sweep}) {
    float rad = a * (float)M_PI / 180;
    c.fillSmoothCircle(lroundf(CX + mid * cosf(rad)), lroundf(CY + mid * sinf(rad)), cap, col);
  }
}

void ring(LGFX_Sprite& c, uint32_t col) { arc(c, 0, 360, col, RING_OUT - 3, RING_OUT); }

void spinner(LGFX_Sprite& c, uint32_t col, uint32_t now, uint32_t periodMs = 1200) {
  arc(c, 0, 360, FAINT);
  arc(c, (now % periodMs) * 360.0f / periodMs - 90, 70, col);
}

// The note row: a warning if there is one (amber, readable), else `quiet` in small grey.
void note(LGFX_Sprite& c, const Status& s, const char* quiet) {
  if (s.warn[0])
    text(c, s.warn, Y_NOTE, BODY, AMBER);
  else if (quiet && quiet[0])
    text(c, quiet, Y_NOTE, SMALL, GREY);
}

void footer(LGFX_Sprite& c, const Status& s) {
  c.drawFastHLine(CX - 50, Y_RULE, 100, FAINT);

  char free[12], left[12];
  const char* unit = size(free, sizeof free, s.freeMb);
  bool hours = s.leftMin >= 60;
  snprintf(left, sizeof left, "%u", (unsigned)(hours ? s.leftMin / 60 : s.leftMin));
  // rig.py stops recording below MIN_FREE (2 GB) and warns below LOW_FREE (10 GB).
  uint32_t col = s.freeMb < 2000 ? RED : (s.freeMb < 10000 || s.leftMin < 60) ? AMBER : WHITE;
  if (s.totalMb == 0)
    line(c, Y_SSD, {txt("SSD", SMALL, GREY), txt("not found", BODY, AMBER)}, 6);
  else
    line(c, Y_SSD, {txt("SSD", SMALL, GREY), txt(free, BODY, col), txt(unit, SMALL, GREY),
                    dot(FAINT, 2), txt(left, BODY, col), txt(hours ? "h" : "min", SMALL, GREY)});

  uint32_t lidarCol = s.lidar > 0 ? GREEN : s.lidar == 0 ? RED : GREY;
  if (s.hasTemp) {
    char temp[8];
    snprintf(temp, sizeof temp, "%d", (int)lroundf(s.temp));
    uint32_t tcol = s.temp >= 80 ? RED : s.temp >= 70 ? AMBER : GREY;
    line(c, Y_INFO,
         {dot(lidarCol, 4), txt("LiDAR", SMALL, GREY), txt("   ", SMALL, GREY),
          txt(temp, SMALL, tcol, 2), degree(tcol), txt("C", SMALL, tcol)},
         4, 4);
  } else {
    line(c, Y_INFO, {dot(lidarCol, 4), txt("LiDAR", SMALL, GREY)}, 4, 4);
  }
}

void ready(LGFX_Sprite& c, const Status& s) {
  ring(c, TEAL);
  label(c, "READY", TEAL);
  bool noLidar = s.lidar == 0;
  // The record symbol: what the button does.
  c.fillArc(CX, Y_HERO - 4, 21, 23, 0, 360, noLidar ? FAINT : dim(WHITE, 0.55f));
  c.fillSmoothCircle(CX, Y_HERO - 4, 13, noLidar ? dim(RED, 0.35f) : RED);
  if (noLidar)
    text(c, "Connect the LiDAR", Y_SUB, BODY, AMBER);
  else
    text(c, "Press to record", Y_SUB, BODY, WHITE);
  char last[40] = "";
  if (s.t || s.sizeMb) {
    char t[12], num[12];
    clock(t, sizeof t, s.t);
    const char* unit = size(num, sizeof num, s.sizeMb);
    snprintf(last, sizeof last, "Last  %s  %s %s", t, num, unit);
  }
  note(c, s, last);
  footer(c, s);
}

void starting(LGFX_Sprite& c, const Status& s, uint32_t now) {
  spinner(c, BLUE, now);
  label(c, "STARTING", BLUE);
  text(c, "Connecting", Y_HERO, LARGE, WHITE);
  text(c, "to the LiDAR", Y_SUB - 10, BODY, GREY);
  note(c, s, "Hold to cancel");
  footer(c, s);
}

void holdStill(LGFX_Sprite& c, const Status& s, uint32_t ageMs) {
  float left = s.hold - fminf(ageMs, 1000) / 1000.0f;  // smooth between updates
  arc(c, 0, 360, dim(AMBER, 0.2f));
  arc(c, -90, 360.0f * fmaxf(left, 0) / HOLD_S, AMBER);
  label(c, "HOLD STILL", AMBER);
  char n[4];
  snprintf(n, sizeof n, "%u", (unsigned)s.hold);
  text(c, n, Y_HERO, HUGE_, AMBER);
  text(c, "Recording started", Y_SUB, BODY, GREY);
  note(c, s, nullptr);
  footer(c, s);
}

void recording(LGFX_Sprite& c, const Status& s, uint32_t ageMs) {
  uint32_t ms = s.t * 1000 + (ageMs < 2000 ? ageMs : 2000);
  arc(c, 0, 360, dim(RED, 0.22f));
  arc(c, -90, (ms % 60000) * 360.0f / 60000, RED);  // a seconds hand: it's alive

  char title[16];
  snprintf(title, sizeof title, s.count ? "REC  #%u" : "REC", (unsigned)s.count);
  label(c, title, RED, true, ms % 1000 < 600);

  char t[12];
  clock(t, sizeof t, ms / 1000);
  text(c, t, Y_HERO, ms >= 3600000 ? BIG : HUGE_, WHITE);

  char num[12];
  const char* unit = size(num, sizeof num, s.sizeMb);
  quantity(c, Y_SUB, num, unit, LARGE, BODY, WHITE);

  char rate[24];
  snprintf(rate, sizeof rate, "%.1f MB/s%s", s.rateKb / 1e3, s.slam ? "  mapping" : "");
  note(c, s, rate);
  footer(c, s);
}

void saving(LGFX_Sprite& c, const Status& s, uint32_t now) {
  spinner(c, AMBER, now);
  label(c, "SAVING", AMBER);
  char num[12];
  const char* unit = size(num, sizeof num, s.sizeMb);
  quantity(c, Y_HERO, num, unit, BIG, LARGE, WHITE);
  text(c, "Don't power off", Y_SUB, BODY, AMBER);
  if (s.t) {
    char t[12];
    clock(t, sizeof t, s.t);
    text(c, t, Y_NOTE, SMALL, GREY);
  }
  footer(c, s);
}

void error(LGFX_Sprite& c, const Status& s, uint32_t now) {
  float pulse = 0.55f + 0.45f * sinf(now * 2 * (float)M_PI / 1600);
  ring(c, dim(RED, pulse));
  label(c, "ERROR", RED);
  c.fillSmoothCircle(CX, 80, 16, RED);
  text(c, "!", 81, &fonts::FreeSansBold18pt7b, BLACK);
  char lines[2][40];
  if (wrap(c, s.msg[0] ? s.msg : "Unknown", BODY, 170, lines) == 2) {
    text(c, lines[0], 111, BODY, WHITE);
    text(c, lines[1], 131, BODY, WHITE);
  } else {
    text(c, lines[0], 121, BODY, WHITE);
  }
  text(c, "Press to retry", Y_NOTE, SMALL, GREY);
  footer(c, s);
}

void message(LGFX_Sprite& c, const char* title, const char* sub, uint32_t subCol,
             const char* note = nullptr) {
  text(c, title, 106, LARGE, WHITE);
  text(c, sub, 136, BODY, subCol);
  if (note) text(c, note, 162, SMALL, GREY);
}

}  // namespace

void drawScreen(LGFX_Sprite& c, const Status& s, const Link& link, uint32_t now) {
  c.fillScreen(BLACK);
  if (!link.heard) {
    spinner(c, GREY, now, 2000);
    message(c, "Starting up", "Waiting for the rig", GREY);
    return;
  }
  if (!link.live && s.state != State::Off) {
    ring(c, dim(GREY, 0.5f));
    char ago[24];
    uint32_t sec = link.ageMs / 1000;
    if (sec < 120)
      snprintf(ago, sizeof ago, "Silent for %u s", (unsigned)sec);
    else
      snprintf(ago, sizeof ago, "Silent for %u min", (unsigned)(sec / 60));
    message(c, "No signal", "Check the rig", GREY, ago);
    return;
  }
  switch (s.state) {
    case State::Idle: return ready(c, s);
    case State::Starting: return starting(c, s, now);
    case State::Rec: return s.hold ? holdStill(c, s, link.ageMs) : recording(c, s, link.ageMs);
    case State::Stopping: return saving(c, s, now);
    case State::Error: return error(c, s, now);
    case State::Off:
      ring(c, FAINT);
      return message(c, "Rig off", "Safe to unplug", TEAL);
    case State::Unknown: return;
  }
}
