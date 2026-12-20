// What the rig reports: one JSON line a second from feedback/rig.py, whose docstring is the
// reference for the fields.
#pragma once
#include <stdint.h>

enum class State : uint8_t { Unknown, Idle, Starting, Rec, Stopping, Error, Off };

struct Status {
  State state = State::Unknown;
  bool slam = false;       // the old live-map mode; rig.py now only records
  uint32_t t = 0;          // s recorded (in idle and error: the last recording's)
  uint32_t hold = 0;       // s the rig should still be held still
  uint32_t sizeMb = 0;     // the recording's size
  uint32_t rateKb = 0;     // kB/s being written
  uint32_t freeMb = 0;     // SSD free
  uint32_t totalMb = 0;    // SSD size
  uint32_t leftMin = 0;    // minutes of recording the SSD has room for
  int8_t lidar = -1;       // lidar port: 1 link up, 0 down, -1 no such port
  bool hasTemp = false;
  float temp = 0;          // deg C, the SBC's hottest sensor
  uint32_t count = 0;      // recordings since the rig started
  char msg[40] = "";       // why it stopped (error)
  char warn[40] = "";      // a problem that hasn't stopped it
};

// Fills `out` from one line; false (and `out` untouched) if it isn't a status line.
bool parseStatus(const char* line, Status& out);
