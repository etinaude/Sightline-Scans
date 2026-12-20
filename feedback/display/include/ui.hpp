// The round screen: one 240x240 frame drawn from the rig's latest status.
#pragma once
#include <LovyanGFX.hpp>

#include "status.hpp"

struct Link {
  bool heard = false;   // a status has arrived since power-on
  bool live = false;    // one arrived in the last few seconds
  uint32_t ageMs = 0;   // since the latest arrived
};

void drawScreen(LGFX_Sprite& c, const Status& s, const Link& link, uint32_t nowMs);
